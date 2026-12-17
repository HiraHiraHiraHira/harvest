import { EXIT, HarvestError, failFrom } from '../errors.mjs'

export const QUALITY_LABELS = {
  16: '360p',
  32: '480p',
  64: '720p',
  80: '1080p',
  112: '1080p+',
  116: '1080p60',
  120: '4k',
}

const QUALITY_IDS = { '360p': 16, '480p': 32, '720p': 64, '1080p': 80, '1080p+': 112, '1080p60': 116, '4k': 120 }

/** 从 DASH / durl 里挑一个可播放的流（先按清晰度上限，再优先 avc 编码） */
export function pickStream(sd, quality = '720p') {
  const cap = QUALITY_IDS[quality] ?? 64
  const videos = [...(sd?.dash?.video ?? [])]
  let picked = null
  if (videos.length) {
    const allowed = videos.filter((v) => v.id <= cap)
    const pool = allowed.length ? allowed : videos
    const byQuality = Math.max(...pool.map((v) => v.id))
    const sameQ = pool.filter((v) => v.id === byQuality)
    const prefer = [7, 12, 13] // avc / hevc / av1
    picked = prefer.map((c) => sameQ.find((v) => v.codecid === c)).find(Boolean) ?? sameQ[0]
  }
  const audios = [...(sd?.dash?.audio ?? [])].sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0))
  const audio = audios[0] ?? null
  if (picked) {
    return {
      url: picked.baseUrl ?? picked.base_url ?? picked.baseURL,
      backupUrls: picked.backupUrl ?? picked.backup_url ?? [],
      width: picked.width ?? null,
      height: picked.height ?? null,
      bandwidth: picked.bandwidth ?? null,
      codec: picked.codecid ?? null,
      quality: { id: picked.id, label: QUALITY_LABELS[picked.id] ?? String(picked.id) },
      audio: audio
        ? {
            url: audio.baseUrl ?? audio.base_url,
            backupUrls: audio.backupUrl ?? audio.backup_url ?? [],
            bandwidth: audio.bandwidth ?? null,
          }
        : null,
      merge: Boolean(audio),
    }
  }
  const durl = sd?.durl?.[0]
  if (durl?.url) {
    return {
      url: durl.url,
      backupUrls: (sd.durl ?? []).slice(1).map((d) => d.url),
      width: null,
      height: null,
      bandwidth: null,
      codec: null,
      quality: { id: sd.quality ?? null, label: QUALITY_LABELS[sd.quality] ?? sd.format ?? null },
      audio: null,
      merge: false,
    }
  }
  throw new HarvestError(EXIT.ERROR, 'B站没有返回可用的视频流')
}

export function normalizeVideo(vd, page, stream) {
  return {
    platform: 'bilibili',
    type: 'video',
    id: vd.bvid,
    title: vd.title ?? '',
    author: { name: vd.owner?.name ?? '', id: vd.owner?.mid != null ? String(vd.owner.mid) : null },
    stats: {
      like: vd.stat?.like ?? 0,
      comment: vd.stat?.reply ?? 0,
      share: vd.stat?.share ?? 0,
      collect: vd.stat?.favorite ?? 0,
    },
    video: {
      url: stream.url,
      backupUrls: stream.backupUrls,
      width: stream.width,
      height: stream.height,
      duration: page?.duration ?? vd.duration ?? null,
      quality: stream.quality,
      codec: stream.codec,
      audio: stream.audio,
      merge: stream.merge,
    },
    pages: (vd.pages ?? []).map((p) => ({
      page: p.page,
      cid: p.cid,
      title: p.part ?? '',
      duration: p.duration ?? null,
    })),
    page: page?.page ?? 1,
    images: [],
    comments: null,
  }
}

export async function probe(fetcher, target, opts = {}) {
  let bvid = target.bvid
  if (!bvid && target.aid) {
    const conv = await fetcher.convertAvToBv({ aid: target.aid })
    if (!conv.success) throw failFrom(conv, 'bilibili')
    bvid = conv.data?.bvid ?? conv.data?.data?.bvid ?? String(conv.data)
  }
  const info = await fetcher.fetchVideoInfo({ bvid })
  if (!info.success) throw failFrom(info, 'bilibili')
  const vd = info.data?.data ?? info.data
  if (!vd?.bvid) throw new HarvestError(EXIT.UNSUPPORTED, 'B站作品不存在')
  const wanted = opts.page ?? target.page ?? 1
  const page = (vd.pages ?? []).find((p) => p.page === wanted) ?? vd.pages?.[0]
  if (!page) throw new HarvestError(EXIT.ERROR, 'B站没有分P信息')
  const sr = await fetcher.fetchVideoStreamUrl({ avid: vd.aid, cid: page.cid })
  if (!sr.success) throw failFrom(sr, 'bilibili')
  const sd = sr.data?.data ?? sr.data
  const stream = pickStream(sd, opts.quality ?? '720p')
  const data = normalizeVideo(vd, page, stream)
  if (opts.comments > 0) {
    data.comments = await fetchComments(fetcher, String(vd.aid), opts)
  }
  return data
}

export async function fetchComments(fetcher, oid, opts = {}) {
  const r = await fetcher.fetchComments({ oid, type: 1, number: opts.comments ?? 20 })
  if (!r.success) throw failFrom(r, 'bilibili')
  const raw = r.data?.data?.replies ?? r.data?.replies ?? []
  return raw.map((c, i) => ({
    index: i,
    cid: String(c.rpid ?? c.rpid_str ?? ''),
    author: c.member?.uname ?? '',
    text: c.content?.message ?? '',
    likes: c.like ?? 0,
    images: (c.content?.pictures ?? []).map((p) => p.img_src).filter(Boolean),
  }))
}
