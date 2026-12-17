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

export function getFfmpeg() {
  const r = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' })
  return r.status === 0
}

export function mergeVideoAudio(videoPath, audioPath, outPath) {
  if (!getFfmpeg()) return false
  const r = spawnSync(
    'ffmpeg',
    ['-y', '-loglevel', 'error', '-i', videoPath, '-i', audioPath, '-c', 'copy', '-shortest', outPath],
    { stdio: 'ignore' },
  )
  return r.status === 0 && fs.existsSync(outPath)
}

export function convertToGif(videoPath, outPath) {
  if (!getFfmpeg()) return false
  const vf = "fps=15,scale='min(480,iw)':-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse"
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', videoPath, '-vf', vf, '-loop', '0', outPath], {
    stdio: 'ignore',
  })
  return r.status === 0 && fs.existsSync(outPath)
}

/** 解析链接 → 归一化结构。opts: { comments, replies, page, quality } */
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

/**
 * 下载。opts:
 *   out, imagesOnly, videoOnly, imageIndex(逗号分隔), commentImages, commentIndex,
 *   commentImageIndex, dryRun, headers...
 */
export async function fetch(input, opts = {}, cookies = {}) {
  const probeOpts = {
    comments: opts.commentImages || opts.commentIndex != null ? Math.max(opts.comments ?? 20, 20) : 0,
    replies: opts.replies ?? 0,
    page: opts.page,
    quality: opts.quality,
  }
  const { data } = await probe(input, probeOpts, cookies)
  const platform = data.platform
  const headers = platformHeaders(platform)
  // B站 CDN 的 WAF 只放行带 Range 的请求（不带 Range 的整段 GET 会 567/403）
  const mediaHeaders = platform === 'bilibili' ? { ...headers, Range: 'bytes=0-' } : headers
  const dir = path.resolve(opts.out || 'out', `${platform}_${data.id}`)
  const files = []
  const want = { video: true, images: true, comments: Boolean(opts.commentImages || opts.commentIndex != null) }
  if (opts.imagesOnly) want.video = false
  if (opts.videoOnly) {
    want.images = false
  }

  const indexFilter = (list, spec) => {
    if (spec == null || spec === '') return list
    const set = new Set(String(spec).split(',').map((s) => Number(s.trim())).filter(Number.isFinite))
    return list.filter((x) => set.has(x.index))
  }

  if (!opts.dryRun) fs.mkdirSync(dir, { recursive: true })

  // 视频
  if (want.video && data.video?.url) {
    const base = path.join(dir, 'video')
    const isGif = Boolean(data.video.gif)
    if (opts.dryRun) {
      const s = await probeSize(data.video.url, { headers })
      files.push({ kind: isGif ? 'gif' : 'video', index: 0, path: null, bytes: s.bytes, url: data.video.url })
    } else {
      const v = await downloadFirst(base, [data.video.url, ...(data.video.backupUrls ?? [])], { headers: mediaHeaders })
      const res = { kind: 'video', index: 0, path: v.path, bytes: v.bytes }
      let videoPath = v.path
      // X 的 GIF 实际是无音轨 mp4：默认转成真 GIF（--no-gif 可关掉）
      if (isGif && opts.gif !== false) {
        const gifPath = path.join(dir, 'video.gif')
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
      if (data.video.audio?.url) {
        const a = await downloadFirst(path.join(dir, 'audio'), [data.video.audio.url, ...(data.video.audio.backupUrls ?? [])], { headers: mediaHeaders })
        const merged = path.join(dir, 'video.mp4')
        if (mergeVideoAudio(videoPath, a.path, merged)) {
          fs.rmSync(videoPath, { force: true })
          fs.rmSync(a.path, { force: true })
          res.path = merged
          res.bytes = fs.statSync(merged).size
          res.merged = true
          videoPath = merged
        } else {
          res.merged = false
          res.audioPath = a.path
          files.push({ kind: 'audio', index: 0, path: a.path, bytes: a.bytes })
        }
      }
      files.push(res)
    }
  }

  // 正文图片
  if (want.images && data.images.length) {
    for (const img of indexFilter(data.images, opts.imageIndex)) {
      if (!img.url) continue
      const base = path.join(dir, `image_${pad(img.index)}`)
      if (opts.dryRun) {
        const s = await probeSize(img.url, { headers })
        files.push({ kind: img.kind, index: img.index, path: null, bytes: s.bytes, url: img.url })
        continue
      }
      const d = await downloadFirst(base, [img.url], { headers })
      files.push({ kind: img.kind, index: img.index, path: d.path, bytes: d.bytes })
      if (img.liveVideo && opts.livePhoto) {
        const lv = await downloadFirst(path.join(dir, `live_${pad(img.index)}`), [img.liveVideo], { headers })
        files.push({ kind: 'liveVideo', index: img.index, path: lv.path, bytes: lv.bytes })
      }
    }
  }

  // 评论图片
  if (want.comments && Array.isArray(data.comments)) {
    let comments = data.comments
    if (opts.commentIndex != null) comments = comments.filter((c) => c.index === Number(opts.commentIndex))
    for (const c of comments) {
      let imgs = c.images.map((u, i) => ({ i, u }))
      if (opts.commentImageIndex != null) imgs = imgs.filter((x) => x.i === Number(opts.commentImageIndex))
      for (const { i, u } of imgs) {
        const base = path.join(dir, `comment_${pad(c.index)}_${pad(i)}`)
        if (opts.dryRun) {
          const s = await probeSize(u, { headers })
          files.push({ kind: 'comment', comment: c.index, index: i, path: null, bytes: s.bytes, url: u })
          continue
        }
        const d = await downloadTo(base, u, { headers })
        files.push({ kind: 'comment', comment: c.index, index: i, path: d.path, bytes: d.bytes })
      }
    }
  }

  if (!files.length) {
    throw new HarvestError(EXIT.ERROR, '没有匹配到可下载的内容（检查 --images-only / --video-only / --comment-index）')
  }
  return { probe: data, dir, files }
}
