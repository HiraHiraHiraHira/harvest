import { EXIT, HarvestError, failFrom } from '../errors.mjs'

function imageUrl(img) {
  return (
    img?.url_default ??
    img?.info_list?.find((i) => i.image_scene === 'WB_DFT')?.url ??
    img?.info_list?.[0]?.url ??
    img?.url_pre ??
    null
  )
}

/** 从 note_card.video.media.stream（形如 { EF4: [...], EF5: [...] }）里挑体积最大的一路 */
export function pickXhsVideo(card) {
  const stream = card?.video?.media?.stream
  if (!stream) return null
  const all = Object.values(stream).flat().filter((s) => s && s.master_url)
  if (!all.length) return null
  all.sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
  const best = all[0]
  return {
    url: best.master_url,
    backupUrls: best.backup_urls ?? [],
    width: best.width ?? null,
    height: best.height ?? null,
    duration: Math.round((best.duration ?? 0) / 1000) || null,
    size: best.size ?? null,
    codec: best.video_codec ?? null,
  }
}

export function normalizeCard(card) {
  if (!card) throw new HarvestError(EXIT.UNSUPPORTED, '小红书笔记不存在或不可见')
  const video = pickXhsVideo(card)
  const images = (card.image_list ?? []).map((im, index) => ({
    index,
    kind: im.live_photo ? 'live' : 'image',
    url: imageUrl(im),
    liveVideo: im.live_photo
      ? im.stream?.h264?.[0]?.master_url ?? im.stream?.h265?.[0]?.master_url ?? null
      : null,
  }))
  return {
    platform: 'xiaohongshu',
    type: video ? 'video' : 'gallery',
    id: card.note_id,
    title: card.title || card.desc || '',
    author: { name: card.user?.nickname ?? '', id: card.user?.user_id ?? null },
    stats: {
      like: Number(card.interact_info?.liked_count ?? 0) || 0,
      comment: Number(card.interact_info?.comment_count ?? 0) || 0,
      share: Number(card.interact_info?.share_count ?? 0) || 0,
      collect: Number(card.interact_info?.collected_count ?? 0) || 0,
    },
    video,
    images,
    comments: null,
  }
}

export async function probe(fetcher, target, opts = {}) {
  if (!target.xsecToken) {
    throw new HarvestError(
      EXIT.UNSUPPORTED,
      '小红书链接缺少 xsec_token（从 App 分享出来的链接通常带；浏览器地址栏里 /explore/<id> 后面 ?xsec_token=... 这一段要保留）',
    )
  }
  const r = await fetcher.fetchNoteDetail({ note_id: target.id, xsec_token: target.xsecToken })
  if (!r.success) throw failFrom(r, 'xiaohongshu')
  const items = r.data?.data?.items ?? r.data?.items ?? []
  const card = items?.[0]?.note_card ?? r.data?.data
  const data = normalizeCard(card)
  if (opts.comments > 0) data.comments = await fetchComments(fetcher, target, opts)
  return data
}

export async function fetchComments(fetcher, target, opts = {}) {
  const r = await fetcher.fetchNoteComments({
    note_id: target.id,
    xsec_token: target.xsecToken,
    number: opts.comments ?? 20,
  })
  if (!r.success) throw failFrom(r, 'xiaohongshu')
  const raw = r.data?.data?.comments ?? r.data?.comments ?? []
  return raw.map((c, i) => ({
    index: i,
    cid: c.id ?? '',
    author: c.user_info?.nickname ?? '',
    text: c.content ?? '',
    likes: Number(c.like_count ?? 0) || 0,
    images: (c.pictures ?? []).map(imageUrl).filter(Boolean),
  }))
}
