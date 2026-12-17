import { DEFAULT_UA } from '../config.mjs'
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
  const mp4s = variants.filter((v) => /mp4/i.test(v.type ?? v.container ?? '') && (v.src ?? v.url))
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

export function normalizeSyndication(d) {
  if (!d || !d.id_str) throw new HarvestError(EXIT.UNSUPPORTED, '推文不存在或已删除')
  const variants = d.video?.variants ?? []
  const ranked = pickMp4(variants)
  let video = null
  if (ranked.length) {
    const best = ranked[0]
    const aspect = d.video?.aspectRatio ?? []
    video = {
      url: best.url,
      backupUrls: ranked.slice(1).map((x) => x.url),
      width: best.res?.width ?? null,
      height: best.res?.height ?? null,
      duration: d.video?.durationMs ? Math.round(d.video.durationMs / 100) / 10 : null,
      gif: d.video?.contentType === 'gif',
      poster: d.video?.poster ?? null,
    }
  }
  const images = (d.photos ?? []).map((p, index) => ({
    index,
    kind: 'image',
    url: p.url ? (p.url.includes('?') ? p.url : `${p.url}?name=orig`) : null,
    liveVideo: null,
    width: p.width ?? null,
    height: p.height ?? null,
  }))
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
    images,
    comments: null,
  }
}

export function normalizeFx(f) {
  const t = f?.tweet
  if (!t || !t.id) throw new HarvestError(EXIT.UNSUPPORTED, '推文不存在或已删除')
  const media = t.media?.all ?? []
  const vids = media.filter((m) => m.type === 'video' || m.type === 'gif')
  let video = null
  if (vids.length) {
    const v = vids[0]
    const ranked = pickMp4((v.formats ?? []).map((x) => ({ url: x.url, container: x.container, bitrate: x.bitrate })))
    const url = ranked[0]?.url ?? v.url
    video = {
      url,
      backupUrls: ranked.slice(1).map((x) => x.url),
      width: v.width ?? null,
      height: v.height ?? null,
      duration: v.duration ? Math.round(v.duration * 10) / 10 : null,
      gif: v.type === 'gif',
      poster: v.thumbnail_url ?? null,
    }
  }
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
    images,
    comments: null,
  }
}

async function fetchSyndication(id) {
  const url = `${SYNDICATION}?id=${id}&lang=en&token=${tokenFor(id)}`
  const res = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' } })
  if (!res.ok) {
    const err = new HarvestError(res.status === 401 || res.status === 403 ? EXIT.AUTH : EXIT.UNSUPPORTED, `syndication HTTP ${res.status}`)
    throw err
  }
  const text = await res.text()
  if (!text || text === '{}' || text === 'null') throw new HarvestError(EXIT.UNSUPPORTED, 'syndication 返回空')
  return JSON.parse(text)
}

async function fetchFx(id) {
  const res = await fetch(`${FXTWITTER}/${id}`, { headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' } })
  if (!res.ok) {
    throw new HarvestError([401, 403].includes(res.status) ? EXIT.AUTH : EXIT.UNSUPPORTED, `fxtwitter HTTP ${res.status}`)
  }
  const data = await res.json()
  if (data?.code && data.code !== 200) throw new HarvestError(EXIT.UNSUPPORTED, `fxtwitter: ${data.message ?? data.code}`)
  return data
}

export async function probe(_fetcher, target, _opts = {}) {
  let firstErr = null
  try {
    return normalizeSyndication(await fetchSyndication(target.id))
  } catch (err) {
    firstErr = err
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
