import { EXIT, HarvestError, failFrom } from '../errors.mjs'

const VIDEO_TYPES = new Set([0, 4, 55, 61])

/** 评论里的一条图（含表情包） */
export function commentImages(comment) {
  const urls = []
  for (const img of comment?.image_list ?? []) {
    const u = img?.origin_url?.url_list?.[0] ?? img?.url_list?.[0]
    if (u) urls.push(u)
  }
  const sticker = comment?.sticker?.animate_url?.url_list?.[0] ?? comment?.sticker?.static_url?.url_list?.[0]
  if (sticker) urls.push(sticker)
  return urls
}

/** 纯函数：把 amagi 的 comments 数组归一化成 { index, ... }（按点赞降序，作者评论置顶，和 kkk 一致） */
export function normalizeComments(rawComments) {
  const raw = [...(rawComments ?? [])]
  raw.sort((a, b) => (b.digg_count ?? 0) - (a.digg_count ?? 0))
  const ai = raw.findIndex((c) => c.label_type === 1)
  if (ai > 0) raw.unshift(...raw.splice(ai, 1))
  return raw.map((c, i) => ({
    index: i,
    cid: c.cid,
    author: c.user?.nickname ?? '',
    text: c.text ?? '',
    likes: c.digg_count ?? 0,
    ip: c.ip_label ?? null,
    images: commentImages(c),
  }))
}

export function normalizeWork(a) {
  if (!a) throw new HarvestError(EXIT.UNSUPPORTED, '抖音作品不存在或已删除')
  const awemeType = a.aweme_type
  const isArticle = awemeType === 163
  const isVideo = VIDEO_TYPES.has(awemeType)
  const hasImages = Array.isArray(a.images) && a.images.length > 0
  const type = isArticle ? 'article' : isVideo ? 'video' : hasImages ? (a.is_slides ? 'slides' : 'gallery') : 'unknown'

  const images = hasImages
    ? a.images.map((im, index) => {
        const url = im.url_list?.[2] ?? im.url_list?.[1] ?? im.url_list?.[0] ?? null
        if (im.clip_type === 4 || im.clip_type === 5) {
          return {
            index,
            kind: 'live',
            url: im.url_list?.[0] ?? url,
            liveVideo: im.video?.play_addr_h264?.url_list?.[0] ?? im.video?.play_addr?.url_list?.[0] ?? null,
          }
        }
        return { index, kind: 'image', url, liveVideo: null }
      })
    : []

  const videoUrlList = a.video?.play_addr?.url_list ?? []
  const video = isVideo && videoUrlList.length
    ? {
        url: videoUrlList[0],
        backupUrls: videoUrlList.slice(1),
        size: a.video.play_addr.data_size ?? null,
        width: a.video.width ?? null,
        height: a.video.height ?? null,
        // 抖音接口给的是毫秒；统一成秒（文档/schema 的 duration 单位是秒）
        duration: a.video.duration != null ? Math.round(a.video.duration) / 1000 : null,
      }
    : null

  const music = a.music?.play_url?.url_list?.[0] ?? null

  return {
    platform: 'douyin',
    type,
    id: a.aweme_id,
    title: a.desc ?? '',
    author: { name: a.author?.nickname ?? '', id: a.author?.uid ?? a.author?.sec_uid ?? null },
    stats: {
      like: a.statistics?.digg_count ?? 0,
      comment: a.statistics?.comment_count ?? 0,
      share: a.statistics?.share_count ?? 0,
      collect: a.statistics?.collect_count ?? 0,
    },
    video,
    images,
    music,
    comments: null,
  }
}

export async function probe(fetcher, target, opts = {}) {
  const r = await fetcher.parseWork({ aweme_id: target.id })
  if (!r.success) throw failFrom(r, 'douyin')
  const data = normalizeWork(r.data?.aweme_detail)
  if (opts.comments > 0) {
    data.comments = await fetchComments(fetcher, target.id, opts)
  }
  return data
}

export async function fetchComments(fetcher, awemeId, opts = {}) {
  const cr = await fetcher.fetchWorkComments({ aweme_id: awemeId, number: opts.comments ?? 20 })
  if (!cr.success) throw failFrom(cr, 'douyin')
  const list = normalizeComments(cr.data?.comments ?? [])
  if (opts.replies > 0) {
    for (const c of list) {
      try {
        const rr = await fetcher.fetchCommentReplies({
          aweme_id: awemeId,
          comment_id: c.cid,
          number: opts.replies,
        })
        if (rr.success) {
          c.replies = (rr.data?.comments ?? []).map((rc) => ({
            cid: rc.cid,
            author: rc.user?.nickname ?? '',
            text: rc.text ?? '',
            likes: rc.digg_count ?? 0,
            images: commentImages(rc),
          }))
        }
      } catch {
        // 二级评论失败不影响主评论
      }
    }
  }
  return list
}
