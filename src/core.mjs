import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { identify } from './url.mjs'
import { makeFetchers, requireFetcher } from './client.mjs'
import { downloadFirst, downloadTo, platformHeaders, probeSize } from './download.mjs'
import { EXIT, HarvestError } from './errors.mjs'
import * as douyin from './platforms/douyin.mjs'
import * as bilibili from './platforms/bilibili.mjs'
import * as xiaohongshu from './platforms/xiaohongshu.mjs'
import * as x from './platforms/x.mjs'

const ADAPTERS = { douyin, bilibili, xiaohongshu, x }

const pad = (n) => String(n + 1).padStart(2, '0')

let ffmpegCache = null
export function getFfmpeg() {
  if (ffmpegCache != null) return ffmpegCache
  const r = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 10000 })
  ffmpegCache = r.status === 0
  return ffmpegCache
}

export function mergeVideoAudio(videoPath, audioPath, outPath) {
  if (!getFfmpeg()) return false
  const r = spawnSync(
    'ffmpeg',
    ['-y', '-loglevel', 'error', '-i', videoPath, '-i', audioPath, '-c', 'copy', '-shortest', outPath],
    { stdio: 'ignore', timeout: 10 * 60 * 1000 },
  )
  return r.status === 0 && fs.existsSync(outPath)
}

export function convertToGif(videoPath, outPath) {
  if (!getFfmpeg()) return false
  const vf = "fps=15,scale='min(480,iw)':-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse"
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', videoPath, '-vf', vf, '-loop', '0', outPath], {
    stdio: 'ignore',
    timeout: 2 * 60 * 1000,
  })
  return r.status === 0 && fs.existsSync(outPath)
}

/** 有限并发 map：保持结果顺序，单个失败不影响其他任务 */
export async function mapPool(items, concurrency, fn) {
  const limit = Math.max(1, Math.min(Number(concurrency) || 4, 16))
  const results = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      try {
        results[i] = { ok: true, value: await fn(items[i], i) }
      } catch (err) {
        results[i] = { ok: false, error: err }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length || 1) }, worker))
  return results
}

/** 解析链接 → 归一化结构。opts: { comments, replies, page, quality, noFx } */
export async function probe(input, opts = {}, cookies = {}) {
  const target = await identify(input)
  const adapter = ADAPTERS[target.platform]
  let data
  if (adapter?.needsCookie === false) {
    data = await adapter.probe(null, target, opts)
  } else {
    const fetchers = makeFetchers(cookies)
    const fetcher = requireFetcher(fetchers, target.platform)
    data = await adapter.probe(fetcher, target, opts)
  }
  return { target, data }
}

function parseIndexSpec(spec, label) {
  if (spec == null || spec === '') return null
  const parts = String(spec).split(',').map((s) => s.trim()).filter(Boolean)
  const set = new Set()
  for (const p of parts) {
    const n = Number(p)
    if (!Number.isInteger(n) || n < 0) {
      throw new HarvestError(EXIT.ERROR, `${label} 序号不合法: "${p}"（应为非负整数，逗号分隔，如 0,2）`)
    }
    set.add(n)
  }
  return set
}

function progressLogger(label) {
  let last = 0
  return ({ bytes, total }) => {
    const now = Date.now()
    if (now - last < 2000) return
    last = now
    const mb = (bytes / 1024 / 1024).toFixed(1)
    const pct = total ? ` (${Math.floor((bytes / total) * 100)}%)` : ''
    process.stderr.write(`  ${label}: ${mb} MB${pct}\n`)
  }
}

/**
 * 下载。opts:
 *   out, imagesOnly, videoOnly, imageIndex, commentImages, commentIndex,
 *   commentImageIndex, dryRun, concurrency, progress, noInfo, noFx, quality, page
 * 单个文件失败不再整批中断：成功的照常落盘，失败的进 result.failures；
 * 全部失败才抛错（保留第一个错误的退出码）。
 */
export async function fetch(input, opts = {}, cookies = {}) {
  const probeOpts = {
    comments: opts.commentImages || opts.commentIndex != null ? Math.max(opts.comments ?? 20, 20) : 0,
    replies: opts.replies ?? 0,
    page: opts.page,
    quality: opts.quality,
    noFx: opts.noFx,
  }
  const { data } = await probe(input, probeOpts, cookies)
  const platform = data.platform
  const headers = platformHeaders(platform)
  const mediaHeaders = platform === 'bilibili' ? { ...headers, Range: 'bytes=0-' } : headers
  const dir = path.resolve(opts.out || 'out', `${platform}_${data.id}`)
  const files = []
  const failures = []
  const want = { video: true, images: true, comments: Boolean(opts.commentImages || opts.commentIndex != null) }
  if (opts.imagesOnly) want.video = false
  if (opts.videoOnly) want.images = false
  const concurrency = opts.concurrency ?? 4
  const dlOpts = (label) => ({
    headers,
    ...(opts.progress ? { onProgress: progressLogger(label) } : {}),
  })

  if (!opts.dryRun) fs.mkdirSync(dir, { recursive: true })

  // 视频（串行：涉及音视频合并/GIF 转换）
  const videos = (Array.isArray(data.videos) && data.videos.length ? data.videos : data.video ? [data.video] : []).filter((v) => v?.url)
  const multiVideo = videos.length > 1
  for (let i = 0; want.video && i < videos.length; i++) {
    const item = videos[i]
    const index = multiVideo ? i : 0
    const isGif = Boolean(item.gif)
    const stem = multiVideo ? `${isGif ? 'gif' : 'video'}_${pad(i)}` : 'video'
    const base = path.join(dir, stem)
    try {
      if (opts.dryRun) {
        const s = await probeSize(item.url, { headers })
        files.push({ kind: isGif ? 'gif' : 'video', index, path: null, bytes: s.bytes, url: item.url })
        continue
      }
      const v = await downloadFirst(base, [item.url, ...(item.backupUrls ?? [])], {
        headers: mediaHeaders,
        ...(opts.progress ? { onProgress: progressLogger(stem) } : {}),
      })
      const res = { kind: 'video', index, path: v.path, bytes: v.bytes }
      let videoPath = v.path
      if (isGif && opts.gif !== false) {
        const gifPath = path.join(dir, `${stem}.gif`)
        if (convertToGif(videoPath, gifPath)) {
          fs.rmSync(videoPath, { force: true })
          res.kind = 'gif'
          res.path = gifPath
          res.bytes = fs.statSync(gifPath).size
          res.converted = true
          videoPath = gifPath
        } else {
          res.gif = false
          process.stderr.write('提示: 没有 ffmpeg，保留 mp4 原样（未转 GIF）\n')
        }
      }
      if (item.audio?.url) {
        const a = await downloadFirst(path.join(dir, multiVideo ? `audio_${pad(i)}` : 'audio'), [item.audio.url, ...(item.audio.backupUrls ?? [])], { headers: mediaHeaders })
        const merged = path.join(dir, multiVideo ? `${stem}.mp4` : 'video.mp4')
        if (mergeVideoAudio(videoPath, a.path, merged)) {
          if (path.resolve(videoPath) !== path.resolve(merged)) fs.rmSync(videoPath, { force: true })
          fs.rmSync(a.path, { force: true })
          res.kind = 'video'
          res.path = merged
          res.bytes = fs.statSync(merged).size
          res.merged = true
          delete res.converted
          videoPath = merged
        } else {
          res.merged = false
          res.audioPath = a.path
          files.push({ kind: 'audio', index, path: a.path, bytes: a.bytes })
        }
      }
      files.push(res)
    } catch (err) {
      failures.push({ kind: isGif ? 'gif' : 'video', index, url: item.url, error: err.message, exitCode: err.exitCode ?? EXIT.DOWNLOAD })
    }
  }

  // 正文图片（并发）
  const images = Array.isArray(data.images) ? data.images : []
  if (want.images && images.length) {
    const spec = parseIndexSpec(opts.imageIndex, '--image-index')
    const selected = spec ? images.filter((img) => spec.has(img.index)) : images
    if (spec) {
      const found = new Set(selected.map((img) => img.index))
      const missing = [...spec].filter((n) => !found.has(n))
      if (missing.length) {
        failures.push({
          kind: 'image',
          index: missing[0],
          error: `--image-index 序号不存在: ${missing.join(',')}（共 ${images.length} 张，序号 0-${images.length - 1}）`,
          exitCode: EXIT.ERROR,
        })
      }
    }
    const results = await mapPool(selected.filter((img) => img.url), concurrency, async (img) => {
      const base = path.join(dir, `image_${pad(img.index)}`)
      if (opts.dryRun) {
        const s = await probeSize(img.url, { headers })
        return [{ kind: img.kind, index: img.index, path: null, bytes: s.bytes, url: img.url }]
      }
      const out = []
      const d = await downloadFirst(base, [img.url], dlOpts(`image_${pad(img.index)}`))
      out.push({ kind: img.kind, index: img.index, path: d.path, bytes: d.bytes })
      if (img.liveVideo && opts.livePhoto) {
        const lv = await downloadFirst(path.join(dir, `live_${pad(img.index)}`), [img.liveVideo], dlOpts(`live_${pad(img.index)}`))
        out.push({ kind: 'liveVideo', index: img.index, path: lv.path, bytes: lv.bytes })
      }
      return out
    })
    results.forEach((r, i) => {
      if (r.ok) files.push(...r.value)
      else failures.push({ kind: 'image', index: selected[i]?.index, url: selected[i]?.url, error: r.error.message, exitCode: r.error.exitCode ?? EXIT.DOWNLOAD })
    })
  }

  // 评论图片（并发）
  if (want.comments && Array.isArray(data.comments)) {
    let comments = data.comments
    if (opts.commentIndex != null) {
      comments = comments.filter((c) => c.index === Number(opts.commentIndex))
      if (!comments.length) {
        failures.push({
          kind: 'comment',
          index: Number(opts.commentIndex),
          error: `--comment-index 序号不存在: ${opts.commentIndex}（抓到 ${data.comments.length} 条评论）`,
          exitCode: EXIT.ERROR,
        })
      }
    }
    const jobs = []
    for (const c of comments) {
      let imgs = (c.images ?? []).map((u, i) => ({ i, u }))
      if (opts.commentImageIndex != null) imgs = imgs.filter((x) => x.i === Number(opts.commentImageIndex))
      for (const { i, u } of imgs) jobs.push({ c, i, u })
    }
    const results = await mapPool(jobs, concurrency, async ({ c, i, u }) => {
      const base = path.join(dir, `comment_${pad(c.index)}_${pad(i)}`)
      if (opts.dryRun) {
        const s = await probeSize(u, { headers })
        return { kind: 'comment', comment: c.index, index: i, path: null, bytes: s.bytes, url: u }
      }
      const d = await downloadTo(base, u, dlOpts(`comment_${pad(c.index)}_${pad(i)}`))
      return { kind: 'comment', comment: c.index, index: i, path: d.path, bytes: d.bytes }
    })
    results.forEach((r, i) => {
      if (r.ok) files.push(r.value)
      else failures.push({ kind: 'comment', comment: jobs[i].c.index, index: jobs[i].i, url: jobs[i].u, error: r.error.message, exitCode: r.error.exitCode ?? EXIT.DOWNLOAD })
    })
  }

  if (!files.length) {
    if (failures.length) {
      const f = failures[0]
      throw new HarvestError(f.exitCode ?? EXIT.DOWNLOAD, failures.map((x) => x.error).join('；'))
    }
    throw new HarvestError(EXIT.ERROR, '没有匹配到可下载的内容（检查 --images-only / --video-only / --comment-index）')
  }

  const result = { probe: data, dir, files, failures }
  if (!opts.dryRun && !opts.noInfo) {
    const infoPath = path.join(dir, 'info.json')
    const info = {
      source: input,
      fetchedAt: new Date().toISOString(),
      platform: data.platform,
      type: data.type,
      id: data.id,
      title: data.title ?? '',
      author: data.author ?? null,
      stats: data.stats ?? null,
      files: files.map((f) => ({ ...f, path: f.path ? path.basename(f.path) : null })),
      failures,
    }
    fs.writeFileSync(infoPath, `${JSON.stringify(info, null, 2)}\n`)
    result.infoPath = infoPath
  }
  return result
}

/** 批量：多个链接依次处理，单条失败不影响其他条 */
export async function fetchMany(inputs, opts = {}, cookies = {}) {
  const results = []
  const failures = []
  for (const input of inputs) {
    try {
      results.push(await fetch(input, opts, cookies))
    } catch (err) {
      failures.push({ input, error: err.message, exitCode: err.exitCode ?? EXIT.ERROR })
    }
  }
  return { results, failures }
}
