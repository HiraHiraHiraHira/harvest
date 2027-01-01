import { DEFAULT_UA, requestTimeoutMs } from '../config.mjs'
import { proxyFetch } from '../proxy.mjs'
import { EXIT, HarvestError } from '../errors.mjs'

// X 无需 cookie：先走官方 syndication 接口，失败再退到 fxtwitter（第三方，只发公开链接）
const SYNDICATION = 'https://cdn.syndication.twimg.com/tweet-result'
const FXTWITTER = 'https://api.fxtwitter.com/status'

export const needsCookie = false

function tokenFor(id) {
  return (((Number(id) / 1e15) * Math.PI) ** 0.5 * 1e15).toFixed(0)
}

function resolutionFromUrl(url) {
  const m = String(url).match(/\/(\d{2,5})x(\d{2,5})\//)
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null
}

function pickMp4(variants) {
  const mp4s = (variants ?? []).filter((v) => /mp4/i.test(v.type ?? v.container ?? v.content_type ?? '') && (v.src ?? v.url))
  if (!mp4s.length) return []
  const scored = mp4s
    .map((v) => {
      const url = v.src ?? v.url
      const res = resolutionFromUrl(url)
      const area = res ? res.width * res.height : Number(v.bitrate ?? 0)
      return { url, area: area || Number(v.bitrate ?? 0), res }
    })
    .sort((a, b) => b.area - a.area)
  return scored
}

function normalizeSyndicationVideo(m) {
  if (!m) return null
  const ranked = pickMp4(m.variants ?? m.video_info?.variants)
  if (!ranked.length) return null
  const best = ranked[0]
  const res = best.res ?? resolutionFromUrl(best.url)
  const info = m.original_info ?? {}
  const durationMs = m.durationMs ?? m.video_info?.duration_millis
  return {
    url: best.url,
    backupUrls: ranked.slice(1).map((x) => x.url),
    width: m.width ?? info.width ?? res?.width ?? null,
    height: m.height ?? info.height ?? res?.height ?? null,
    duration: durationMs > 0 ? Math.round(durationMs / 100) / 10 : null,
    gif: m.type === 'animated_gif' || m.contentType === 'gif' || m.content_type === 'video/gif',
    poster: m.poster ?? m.media_url_https ?? null,
  }
}

function normalizeSyndicationPhoto(p, index) {
  const raw = p.media_url_https ?? p.url ?? null
  const info = p.original_info ?? {}
  return {
    index,
    kind: 'image',
    url: raw ? (raw.includes('?') ? raw : `${raw}?name=orig`) : null,
    liveVideo: null,
    width: p.width ?? info.width ?? null,
    height: p.height ?? info.height ?? null,
  }
}

export function normalizeSyndication(d) {
  if (!d || !d.id_str) throw new HarvestError(EXIT.UNSUPPORTED, '推文不存在或已删除')
  // mediaDetails 才包含全部附件；video 只反映第一段动画/视频，多 GIF 推文会因此丢图。
  const details = Array.isArray(d.mediaDetails) ? d.mediaDetails : []
  let videos = details
    .filter((m) => m.type === 'animated_gif' || m.type === 'video')
    .map(normalizeSyndicationVideo)
    .filter(Boolean)
  let images = details
    .filter((m) => m.type === 'photo')
    .map(normalizeSyndicationPhoto)
  // 兼容不含 mediaDetails 的旧接口响应 / 离线夹具。
  if (!videos.length && d.video) {
    const video = normalizeSyndicationVideo(d.video)
    if (video) videos = [video]
  }
  if (!images.length) images = (d.photos ?? []).map(normalizeSyndicationPhoto)
  images = images.map((p, index) => ({ ...p, index }))
  const video = videos[0] ?? null
  return {
    platform: 'x',
    type: video ? 'video' : images.length ? 'gallery' : 'unknown',
    id: d.id_str,
    title: String(d.text ?? '').replace(/\s*https:\/\/t\.co\/\S+\s*$/u, '').trim(),
    author: { name: d.user?.name ?? '', id: d.user?.screen_name ?? null },
    stats: {
      like: d.favorite_count ?? 0,
      comment: d.conversation_count ?? 0,
      share: 0,
      collect: 0,
    },
    video,
    videos,
    images,
    comments: null,
  }
}

export function normalizeFx(f) {
  const t = f?.tweet
  if (!t || !t.id) throw new HarvestError(EXIT.UNSUPPORTED, '推文不存在或已删除')
  const media = t.media?.all ?? []
  const vids = media.filter((m) => m.type === 'video' || m.type === 'gif')
  const videos = vids.map((v) => {
    const ranked = pickMp4(v.formats ?? v.variants)
    const url = ranked[0]?.url ?? v.url
    if (!url) return null
    const res = ranked[0]?.res
    return {
      url,
      backupUrls: ranked.slice(1).map((x) => x.url),
      width: v.width ?? res?.width ?? null,
      height: v.height ?? res?.height ?? null,
      duration: v.duration ? Math.round(v.duration * 10) / 10 : null,
      gif: v.type === 'gif',
      poster: v.thumbnail_url ?? null,
    }
  }).filter(Boolean)
  const video = videos[0] ?? null
  const images = media
    .filter((m) => m.type === 'photo')
    .map((m, index) => ({
      index,
      kind: 'image',
      url: m.url,
      liveVideo: null,
      width: m.width ?? null,
      height: m.height ?? null,
    }))
  return {
    platform: 'x',
    type: video ? 'video' : images.length ? 'gallery' : 'unknown',
    id: t.id,
    title: String(t.text ?? '').replace(/\s*https:\/\/t\.co\/\S+\s*$/u, '').trim(),
    author: { name: t.author?.name ?? '', id: t.author?.screen_name ?? null },
    stats: {
      like: t.likes ?? 0,
      comment: t.replies ?? 0,
      share: t.retweets ?? 0,
      collect: t.bookmarks ?? 0,
    },
    video,
    videos,
    images,
    comments: null,
  }
}

async function fetchJson(url, label) {
  const timeoutMs = requestTimeoutMs()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res
  try {
    res = await proxyFetch(url, {
      headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' },
      signal: ctrl.signal,
    })
  } catch (err) {
    if (err?.name === 'AbortError') throw new HarvestError(EXIT.DOWNLOAD, `${label} 请求超时（${timeoutMs}ms）`)
    throw new HarvestError(EXIT.DOWNLOAD, `${label} 请求失败: ${err.message}`)
  } finally {
    clearTimeout(timer)
  }
  return res
}

async function fetchSyndication(id) {
  const url = `${SYNDICATION}?id=${id}&lang=en&token=${tokenFor(id)}`
  const res = await fetchJson(url, 'syndication')
  if (!res.ok) {
    const err = new HarvestError(res.status === 401 || res.status === 403 ? EXIT.AUTH : EXIT.UNSUPPORTED, `syndication HTTP ${res.status}`)
    throw err
  }
  const text = await res.text()
  if (!text || text === '{}' || text === 'null') throw new HarvestError(EXIT.UNSUPPORTED, 'syndication 返回空')
  return JSON.parse(text)
}

async function fetchFx(id) {
  const res = await fetchJson(`${FXTWITTER}/${id}`, 'fxtwitter')
  if (!res.ok) {
    throw new HarvestError([401, 403].includes(res.status) ? EXIT.AUTH : EXIT.UNSUPPORTED, `fxtwitter HTTP ${res.status}`)
  }
  const data = await res.json()
  if (data?.code && data.code !== 200) throw new HarvestError(EXIT.UNSUPPORTED, `fxtwitter: ${data.message ?? data.code}`)
  return data
}

export async function probe(_fetcher, target, opts = {}) {
  let firstErr = null
  try {
    return normalizeSyndication(await fetchSyndication(target.id))
  } catch (err) {
    firstErr = err
  }
  if (opts.noFx || process.env.HARVEST_NO_FX) {
    const code = firstErr?.exitCode === EXIT.AUTH ? EXIT.AUTH : EXIT.UNSUPPORTED
    throw new HarvestError(code, `X 推文解析失败（已禁用 fxtwitter 兜底）: ${firstErr?.message ?? ''}`)
  }
  try {
    return normalizeFx(await fetchFx(target.id))
  } catch (err) {
    // 两个通道都说要登录才算 AUTH，否则按不支持/不存在处理
    const code = firstErr?.exitCode === EXIT.AUTH && err.exitCode === EXIT.AUTH ? EXIT.AUTH : EXIT.UNSUPPORTED
    throw new HarvestError(
      code,
      code === EXIT.AUTH
        ? `这条推文需要登录才能看（当前版本不支持 X cookie）: ${firstErr.message}`
        : `X 推文解析失败：${firstErr?.message ?? ''} / ${err.message}`,
    )
  }
}

export async function fetchComments() {
  return []
}
