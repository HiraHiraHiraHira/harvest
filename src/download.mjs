import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_UA } from './config.mjs'
import { EXIT, HarvestError } from './errors.mjs'
import { proxyFetch } from './proxy.mjs'

const REFERERS = {
  douyin: 'https://www.douyin.com/',
  bilibili: 'https://www.bilibili.com/',
  xiaohongshu: 'https://www.xiaohongshu.com/',
  x: 'https://x.com/',
}

export function platformHeaders(platform) {
  return {
    'User-Agent': process.env.HARVEST_UA || DEFAULT_UA,
    Referer: REFERERS[platform] ?? '',
    Accept: '*/*',
  }
}

const EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'video/mp4': '.mp4',
  'audio/mp4': '.m4a',
  'audio/mpeg': '.mp3',
}

export function extFromUrl(url) {
  try {
    const p = new URL(url).pathname.toLowerCase()
    const m = p.match(/\.(jpe?g|png|webp|gif|heic|mp4|m4s|m4a|mp3|flv)$/)
    if (m) return m[1] === 'jpeg' ? '.jpg' : `.${m[1]}`
  } catch {}
  return ''
}

function extFromMime(mime) {
  return EXT_BY_MIME[(mime || '').split(';')[0].trim().toLowerCase()] ?? ''
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 退避：指数 + 抖动，服务端给了 Retry-After 就听它的（上限 60s） */
export function retryDelayMs(attempt, retryAfterHeader) {
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader)
    if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 60000)
    const at = Date.parse(retryAfterHeader)
    if (Number.isFinite(at)) return Math.min(Math.max(at - Date.now(), 0), 60000)
  }
  const base = Math.min(500 * 2 ** attempt, 15000)
  return base + Math.floor(Math.random() * 250)
}

function isRetryableStatus(status) {
  return status === 429 || status >= 500
}

async function requestOnce(url, { headers, timeoutMs = 60000, method = 'GET', fetchImpl = proxyFetch }) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { headers, method, redirect: 'follow', signal: ctrl.signal })
  } catch (err) {
    if (err?.name === 'AbortError') throw new HarvestError(EXIT.DOWNLOAD, `请求超时（${timeoutMs}ms）: ${url}`)
    throw new HarvestError(EXIT.DOWNLOAD, `请求失败: ${err.message}`)
  } finally {
    clearTimeout(timer)
  }
}

async function requestWithRetry(url, { headers, timeoutMs = 60000, retries = 3, method = 'GET', fetchImpl }) {
  let lastErr
  for (let attempt = 0; attempt <= retries; attempt++) {
    let retryAfter = null
    try {
      const res = await requestOnce(url, { headers, timeoutMs, method, fetchImpl })
      if (res.ok || res.status === 206) return res
      retryAfter = res.headers.get('retry-after')
      await res.body?.cancel?.().catch?.(() => {})
      const err = new HarvestError(EXIT.DOWNLOAD, `HTTP ${res.status} ${res.statusText}`)
      if (!isRetryableStatus(res.status)) throw err
      lastErr = err
    } catch (err) {
      if (err instanceof HarvestError && /HTTP 4\d\d/.test(err.message) && !/HTTP 429/.test(err.message)) throw err
      lastErr = err
    }
    if (attempt < retries) await sleep(retryDelayMs(attempt, retryAfter))
  }
  throw lastErr ?? new HarvestError(EXIT.DOWNLOAD, '下载失败')
}

/** 找上次没下完的 .part（dest 可能还没定扩展名） */
function findPartFile(dest) {
  const exact = `${dest}.part`
  if (fs.existsSync(exact)) return exact
  const dir = path.dirname(dest)
  const base = path.basename(dest)
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(`${base}.`) && name.endsWith('.part')) return path.join(dir, name)
    }
  } catch {}
  return null
}

function expectedTotal(res, alreadyHave) {
  const range = res.headers.get('content-range')
  if (range) {
    const total = Number(range.split('/').pop())
    if (Number.isFinite(total) && total > 0) return total
  }
  const len = Number(res.headers.get('content-length') || 0)
  if (len > 0) return res.status === 206 ? alreadyHave + len : len
  return null
}

/**
 * 下载到 destBase（不带扩展名也行），返回 { path, bytes, contentType, resumed }
 * - 传输中卡住超过 idleTimeoutMs 就断开重试（不再无限挂起）
 * - 重试/重跑时用 Range 从 .part 续传；服务端不支持续传就从头下
 * - 知道总大小时校验完整性，截断的文件不会被当成成功
 */
export async function downloadTo(destBaseOrPath, url, opts = {}) {
  const {
    headers,
    timeoutMs = 60000,
    idleTimeoutMs = timeoutMs,
    retries = 3,
    forceExt,
    fetchImpl,
    onProgress,
  } = opts
  let dest = destBaseOrPath
  fs.mkdirSync(path.dirname(dest), { recursive: true })

  let part = findPartFile(dest)
  if (part && forceExt !== false && !path.extname(dest)) {
    dest = part.slice(0, -'.part'.length)
  }
  if (!part) part = `${dest}.part`

  let lastErr
  for (let attempt = 0; attempt <= retries; attempt++) {
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0
    const reqHeaders = { ...headers }
    if (have > 0) reqHeaders.Range = `bytes=${have}-`
    let retryAfter = null
    try {
      const res = await requestOnce(url, { headers: reqHeaders, timeoutMs, fetchImpl })
      if (res.status === 416 && have > 0) {
        await res.body?.cancel?.().catch?.(() => {})
        if (forceExt !== false && !path.extname(dest)) dest += extFromUrl(url) || '.bin'
        fs.renameSync(part, dest)
        return { path: dest, bytes: have, contentType: res.headers.get('content-type') || '', resumed: true }
      }
      if (!res.ok && res.status !== 206) {
        retryAfter = res.headers.get('retry-after')
        await res.body?.cancel?.().catch?.(() => {})
        const err = new HarvestError(EXIT.DOWNLOAD, `HTTP ${res.status} ${res.statusText}`)
        if (!isRetryableStatus(res.status)) throw err
        throw err
      }
      const contentType = res.headers.get('content-type') || ''
      if (forceExt !== false && !path.extname(dest)) {
        dest += extFromUrl(url) || extFromMime(contentType) || '.bin'
        const wantedPart = `${dest}.part`
        if (part !== wantedPart) {
          if (fs.existsSync(part)) fs.renameSync(part, wantedPart)
          part = wantedPart
        }
      }
      const appending = res.status === 206 && have > 0
      const total = expectedTotal(res, appending ? have : 0)
      let written = appending ? have : 0
      const out = fs.createWriteStream(part, { flags: appending ? 'a' : 'w' })
      try {
        const reader = res.body.getReader()
        for (;;) {
          let timer
          const idle = new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new HarvestError(EXIT.DOWNLOAD, `传输卡住超过 ${idleTimeoutMs}ms，已断开重试`)),
              idleTimeoutMs,
            )
          })
          let chunk
          try {
            chunk = await Promise.race([reader.read(), idle])
          } finally {
            clearTimeout(timer)
          }
          if (chunk.done) break
          written += chunk.value.byteLength
          if (!out.write(chunk.value)) await new Promise((r) => out.once('drain', r))
          onProgress?.({ bytes: written, total })
        }
      } catch (err) {
        out.destroy()
        // 等文件句柄释放再重试，避免续传时读到未刷盘的大小
        await new Promise((r) => out.once('close', r))
        throw err instanceof HarvestError ? err : new HarvestError(EXIT.DOWNLOAD, `下载中断: ${err.message}`)
      }
      await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())))
      const bytes = fs.statSync(part).size
      if (total != null && bytes !== total) {
        throw new HarvestError(EXIT.DOWNLOAD, `文件不完整: 收到 ${bytes} 字节，应为 ${total} 字节`)
      }
      fs.renameSync(part, dest)
      return { path: dest, bytes, contentType, resumed: appending }
    } catch (err) {
      lastErr = err
      const fatal4xx =
        err instanceof HarvestError && /HTTP 4\d\d/.test(err.message) && !/HTTP 429/.test(err.message)
      if (fatal4xx) throw err
      if (attempt < retries) await sleep(retryDelayMs(attempt, retryAfter))
    }
  }
  throw lastErr ?? new HarvestError(EXIT.DOWNLOAD, '下载失败')
}

/** 依次尝试主链和备用链，全部失败抛最后一个错误（B站 cosov 线路会 567，靠 backup_url 绕过） */
export async function downloadFirst(dest, urls, opts = {}) {
  let lastErr
  for (const u of urls.filter(Boolean)) {
    try {
      return await downloadTo(dest, u, opts)
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr ?? new HarvestError(EXIT.DOWNLOAD, '没有可用的下载地址')
}

/** 只探测大小，不落盘 */
export async function probeSize(url, { headers, fetchImpl } = {}) {
  const tries = [
    { method: 'HEAD', headers },
    { method: 'GET', headers: { ...headers, Range: 'bytes=0-0' } },
  ]
  for (const t of tries) {
    try {
      const res = await requestWithRetry(url, { ...t, retries: 1, timeoutMs: 20000, fetchImpl })
      let len = Number(res.headers.get('content-length') || 0)
      const range = res.headers.get('content-range')
      if (range) {
        const total = Number(range.split('/').pop())
        if (Number.isFinite(total) && total > 0) len = total
      }
      if (!res.bodyUsed) await res.body?.cancel?.().catch?.(() => {})
      if (len > 0) return { bytes: len, contentType: res.headers.get('content-type') || null }
    } catch {
      // 试下一种方式
    }
  }
  return { bytes: null, contentType: null }
}
