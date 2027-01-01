import { HarvestError, EXIT } from './errors.mjs'
import { proxyFetch } from './proxy.mjs'

const SHORT_HOSTS = /^(v\.douyin\.com|b23\.tv|bili2233\.cn|xhslink\.com|xhslink\.cn|www\.xhslink\.com|t\.co)$/i

export function extractUrl(text) {
  if (!text) return null
  const m = String(text).match(/https?:\/\/[^\s"'<>]+/i)
  if (!m) return null
  return m[0].replace(/[),.;，。]+$/u, '')
}

/** 把任何能认出来的链接/分享文本解析成 { platform, id, ... }；认不出返回 null */
export function parseLink(input) {
  const urlStr = /^https?:\/\//i.test(input) ? input : extractUrl(input)
  if (!urlStr) {
    // 裸 BV 号也算
    const bv = String(input).match(/\bBV[0-9A-Za-z]{10}\b/)
    if (bv) return { platform: 'bilibili', id: bv[0], bvid: bv[0] }
    return null
  }
  let u
  try {
    u = new URL(urlStr)
  } catch {
    return null
  }
  const host = u.hostname.toLowerCase()
  const path = u.pathname

  if (/(^|\.)douyin(text)?\.com$|(^|\.)iesdouyin\.com$/.test(host)) {
    const m = path.match(/\/(?:video|note|slides|share\/video|share\/note|share\/slides)\/(\d+)/)
    let id = m?.[1] ?? null
    const modalId = u.searchParams.get('modal_id')
    if (!id && modalId && /^\d+$/.test(modalId)) id = modalId
    if (!id) return { platform: 'douyin', shortUrl: u.href, id: null }
    return { platform: 'douyin', id, kind: path.includes('note') ? 'note' : path.includes('slides') ? 'slides' : 'video' }
  }

  if (/bilibili\.com$|(^|\.)bilibili\.com$/.test(host)) {
    const bv = path.match(/BV[0-9A-Za-z]{10}/) || u.searchParams.get('bvid')?.match(/BV[0-9A-Za-z]{10}/)
    if (bv) {
      const bvid = Array.isArray(bv) ? bv[0] : bv
      const page = Number(u.searchParams.get('p') || 1)
      return { platform: 'bilibili', id: bvid, bvid, page: Number.isFinite(page) && page > 0 ? page : 1 }
    }
    const av = path.match(/\/av(\d+)/) || u.searchParams.get('aid')?.match(/^(\d+)$/)
    if (av) {
      const aid = Array.isArray(av) ? av[1] : av
      const page = Number(u.searchParams.get('p') || 1)
      return { platform: 'bilibili', id: aid, aid: Number(aid), page: Number.isFinite(page) && page > 0 ? page : 1 }
    }
    // 图文动态：https://www.bilibili.com/opus/<opus_id>
    const opus = path.match(/\/opus\/(\d+)/)
    if (opus) return { platform: 'bilibili', id: opus[1], opusId: opus[1], kind: 'opus' }
    return null
  }

  if (/xiaohongshu\.com$|(^|\.)xiaohongshu\.com$/.test(host)) {
    const m = path.match(/\/(?:explore|discovery\/item|note)\/([0-9a-fA-F]{24})/)
    const id = m?.[1] ?? u.searchParams.get('noteId')
    if (!id) return { platform: 'xiaohongshu', shortUrl: u.href, id: null }
    const xsecToken = u.searchParams.get('xsec_token') || undefined
    return { platform: 'xiaohongshu', id, xsecToken }
  }

  if (/(^|\.)(x|twitter)\.com$/.test(host)) {
    // x.com/<user>/status/<id>、x.com/i/status/<id>、x.com/i/web/status/<id>，带 /video/1 /photo/1 也行
    const m = path.match(/\/status(?:es)?\/(\d+)/)
    if (!m) return null
    return { platform: 'x', id: m[1] }
  }

  return null
}

export function isShortLink(urlStr) {
  try {
    return SHORT_HOSTS.test(new URL(urlStr).hostname)
  } catch {
    return false
  }
}

/** 跟随短链重定向，返回最终 URL（不抛错，失败就返回当时 URL） */
export async function expandShortLink(urlStr, maxHops = 6) {
  let current = urlStr
  for (let i = 0; i < maxHops; i++) {
    let res
    try {
      res = await proxyFetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(20000),
        // 不带完整浏览器 UA：t.co 对桌面 Chrome UA 会返回 200 过渡页而不是 301
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
    } catch {
      return current
    }
    const loc = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).href
      continue
    }
    // 有些短链把跳转写在 HTML 里
    let body = ''
    try {
      body = await res.text()
    } catch {}
    const m = body.match(/https?:\/\/[^\s"'<>]+/)
    if (m && /douyin|xiaohongshu|bilibili|bili2233|xhslink/i.test(m[0])) {
      current = m[0]
      continue
    }
    break
  }
  return current
}

/** 对外入口：文本/URL → 目标；短链自动展开；认不出抛 EXIT.UNSUPPORTED */
export async function identify(input) {
  const first = parseLink(input)
  if (first && first.id) return first
  const shortUrl = first?.shortUrl ?? extractUrl(input)
  if (!shortUrl) throw new HarvestError(EXIT.UNSUPPORTED, '没找到能识别的链接（支持抖音 / B站 / 小红书 / X）')
  if (!isShortLink(shortUrl)) throw new HarvestError(EXIT.UNSUPPORTED, `不支持的链接: ${shortUrl}`)
  const finalUrl = await expandShortLink(shortUrl)
  const target = parseLink(finalUrl)
  if (!target || !target.id) throw new HarvestError(EXIT.UNSUPPORTED, `短链展开后仍无法识别: ${finalUrl}`)
  return target
}
