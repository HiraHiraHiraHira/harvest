import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { DEFAULT_UA } from './config.mjs'
import { EXIT, HarvestError } from './errors.mjs'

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
  'image/heic': '.heic',
  'video/mp4': '.mp4',
  'audio/mp4': '.m4a',
  'audio/mpeg': '.mp3',
}

export function extFromUrl(url) {
  try {
    const p = new URL(url).pathname.toLowerCase()
    const m = p.match(/\.(jpe?g|png|webp|heic|mp4|m4s|m4a|mp3|flv)$/)
    if (m) return m[1] === 'jpeg' ? '.jpg' : `.${m[1]}`
  } catch {}
  return ''
}

function extFromMime(mime) {
  return EXT_BY_MIME[(mime || '').split(';')[0].trim().toLowerCase()] ?? ''
}

async function requestWithRetry(url, { headers, timeoutMs = 60000, retries = 3, method = 'GET' }) {
  let lastErr
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await fetch(url, { headers, method, redirect: 'follow', signal: ctrl.signal })
      clearTimeout(timer)
      if (res.ok) return res
      const err = new HarvestError(EXIT.DOWNLOAD, `HTTP ${res.status} ${res.statusText}`)
      if (res.status < 500 && res.status !== 429) throw err
      lastErr = err
    } catch (err) {
      clearTimeout(timer)
      lastErr = err instanceof HarvestError ? err : new HarvestError(EXIT.DOWNLOAD, `请求失败: ${err.message}`)
      if (err instanceof HarvestError && err.exitCode === EXIT.DOWNLOAD && /HTTP 4\d\d/.test(err.message) && !/429/.test(err.message)) {
        throw err
      }
    }
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)))
  }
  throw lastErr ?? new HarvestError(EXIT.DOWNLOAD, '下载失败')
}

/** 下载到 destBase（不带扩展名也行），返回 { path, bytes, contentType } */
export async function downloadTo(destBaseOrPath, url, { headers, timeoutMs, retries = 3, forceExt } = {}) {
  const res = await requestWithRetry(url, { headers, timeoutMs, retries })
  const contentType = res.headers.get('content-type') || ''
  let dest = destBaseOrPath
  if (forceExt !== false) {
    const known = path.extname(dest)
    if (!known) dest += extFromUrl(url) || extFromMime(contentType) || '.bin'
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const tmp = `${dest}.part`
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp))
  fs.renameSync(tmp, dest)
  const bytes = fs.statSync(dest).size
  return { path: dest, bytes, contentType }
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
export async function probeSize(url, { headers } = {}) {
  const tries = [
    { method: 'HEAD', headers },
    { method: 'GET', headers: { ...headers, Range: 'bytes=0-0' } },
  ]
  for (const t of tries) {
    try {
      const res = await requestWithRetry(url, { ...t, retries: 1, timeoutMs: 20000 })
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
