export function printJson(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`)
}

export function log(msg) {
  process.stderr.write(`${msg}\n`)
}

export function humanProbe(data) {
  const lines = []
  lines.push(`[${data.platform}] ${data.type} ${data.id}`)
  lines.push(`标题: ${data.title || '(无)'}`)
  lines.push(`作者: ${data.author?.name || '(未知)'}`)
  if (data.stats) {
    lines.push(`数据: 赞 ${data.stats.like} 评 ${data.stats.comment} 转 ${data.stats.share} 藏 ${data.stats.collect}`)
  }
  if (data.videos?.length > 1) {
    const kinds = data.videos.map((v, index) => `${index}:${v.gif ? 'gif' : 'video'}`).join(' ')
    lines.push(`视频(${data.videos.length}): ${kinds}`)
  } else if (data.video) {
    lines.push(`视频: ${data.video.width ?? '?'}x${data.video.height ?? '?'} ${data.video.duration ? `${data.video.duration}s` : ''} ${data.video.quality?.label ?? ''}`.trim())
  }
  if (data.images?.length) {
    const kinds = data.images.map((i) => `${i.index}:${i.kind}`).join(' ')
    lines.push(`图片(${data.images.length}): ${kinds}`)
  }
  if (data.pages?.length > 1) {
    lines.push(`分P: ${data.pages.length} 个（当前第 ${data.page} P）`)
  }
  if (data.comments) {
    lines.push(`评论: ${data.comments.length} 条`)
    for (const c of data.comments.slice(0, 10)) {
      const imgs = c.images?.length ? ` [图x${c.images.length}]` : ''
      lines.push(`  #${c.index} 赞${c.likes} ${c.author}: ${String(c.text).replace(/\s+/g, ' ').slice(0, 50)}${imgs}`)
    }
  }
  return lines.join('\n')
}

export function humanFetch(result) {
  const lines = [`[${result.probe.platform}] ${result.probe.title || result.probe.id}`]
  lines.push(`目录: ${result.dir}`)
  for (const f of result.files) {
    const label = f.kind === 'comment' ? `comment#${f.comment}.${f.index}` : `${f.kind}#${f.index}`
    lines.push(`  ${label}  ${f.bytes ?? '?'}B  ${f.path ?? '(dry-run)'}`)
  }
  for (const f of result.failures ?? []) {
    lines.push(`  失败 ${f.kind}#${f.index ?? ''}: ${f.error}`)
  }
  if (result.infoPath) lines.push(`清单: ${result.infoPath}`)
  return lines.join('\n')
}
