import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { parseLink } from '../src/url.mjs'
import { normalizeWork, normalizeComments } from '../src/platforms/douyin.mjs'
import { pickStream, normalizeVideo, normalizeOpus, opusArticlePics } from '../src/platforms/bilibili.mjs'
import { normalizeCard } from '../src/platforms/xiaohongshu.mjs'
import { downloadTo } from '../src/download.mjs'

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'))

test('parseLink: 抖音各种形态', () => {
  assert.deepEqual(parseLink('https://www.douyin.com/video/7614130620948815744'), {
    platform: 'douyin', id: '7614130620948815744', kind: 'video',
  })
  assert.equal(parseLink('https://www.douyin.com/note/7718094549549763813').kind, 'note')
  assert.equal(parseLink('https://www.douyin.com/discover?modal_id=1234567890').id, '1234567890')
  assert.equal(parseLink('看这个 https://v.douyin.com/abc123/ 哈哈').platform, 'douyin')
})

test('parseLink: B站 BV / av / 分P', () => {
  const bv = parseLink('https://www.bilibili.com/video/BV16EmUz3EH1?p=2')
  assert.equal(bv.bvid, 'BV16EmUz3EH1')
  assert.equal(bv.page, 2)
  const av = parseLink('https://www.bilibili.com/video/av170001')
  assert.equal(av.aid, 170001)
  assert.equal(parseLink('BV16EmUz3EH1').bvid, 'BV16EmUz3EH1')
})

test('parseLink: B站 opus 图文动态', () => {
  const o = parseLink('https://www.bilibili.com/opus/1255585039910961157?from=share')
  assert.equal(o.platform, 'bilibili')
  assert.equal(o.id, '1255585039910961157')
  assert.equal(o.opusId, '1255585039910961157')
  assert.equal(o.kind, 'opus')
  assert.equal(parseLink('https://m.bilibili.com/opus/1234567890123456789').opusId, '1234567890123456789')
})

test('parseLink: 小红书带 xsec_token', () => {
  const t = parseLink('https://www.xiaohongshu.com/explore/6b16a8af000000002501f204?xsec_token=ABACezLt')
  assert.equal(t.platform, 'xiaohongshu')
  assert.equal(t.id, '6b16a8af000000002501f204')
  assert.equal(t.xsecToken, 'ABACezLt')
})

test('parseLink: 不认识的链接返回 null', () => {
  assert.equal(parseLink('https://example.com/foo'), null)
})

test('douyin: 图文归一化（静态图取 url_list[1]，live 带动态视频）', () => {
  const d = normalizeWork(fixture('douyin_gallery.json'))
  assert.equal(d.type, 'gallery')
  assert.equal(d.images.length, 2)
  assert.equal(d.images[0].kind, 'image')
  assert.equal(d.images[0].url, 'https://example.com/a.jpeg')
  assert.equal(d.images[1].kind, 'live')
  assert.equal(d.images[1].liveVideo, 'https://example.com/b.mp4')
  assert.equal(d.video, null)
  assert.equal(d.music, 'https://example.com/bgm.mp3')
})

test('douyin: 视频归一化', () => {
  const d = normalizeWork(fixture('douyin_video.json'))
  assert.equal(d.type, 'video')
  assert.equal(d.video.url, 'https://example.com/v1.mp4')
  assert.equal(d.video.backupUrls.length, 1)
  assert.equal(d.video.size, 12345)
  assert.equal(d.video.duration, 5) // 抖音接口是毫秒，归一化统一为秒
  assert.equal(d.title, '视频测试')
})

test('douyin: 评论按点赞降序 + 作者置顶 + 收集图/表情包', () => {
  const list = normalizeComments(fixture('douyin_comments.json').comments)
  assert.deepEqual(list.map((c) => c.cid), ['c3', 'c2', 'c1'])
  assert.deepEqual(list.map((c) => c.index), [0, 1, 2])
  assert.deepEqual(list[1].images, ['https://example.com/c2.jpg', 'https://example.com/c2.gif'])
  assert.equal(list[0].images.length, 0)
})

test('bilibili: 清晰度上限 + avc 优先 + 音轨取最高带宽', () => {
  const sd = fixture('bili_stream.json').data
  const s = pickStream(sd, '720p')
  assert.equal(s.quality.id, 64)
  assert.equal(s.codec, 7)
  assert.equal(s.url, 'https://example.com/720.m4s')
  assert.equal(s.audio.url, 'https://example.com/a2.m4a')
  assert.equal(s.merge, true)
  const s1080 = pickStream(sd, '1080p+')
  assert.equal(s1080.quality.id, 112)
  assert.equal(s1080.backupUrls[0], 'https://example.com/1080bk.m4s')
})

test('bilibili: 选分P + 归一化', () => {
  const vd = fixture('bili_info.json').data
  const page = vd.pages[1]
  const stream = pickStream(fixture('bili_stream.json').data, '720p')
  const d = normalizeVideo(vd, page, stream)
  assert.equal(d.page, 2)
  assert.equal(d.pages.length, 2)
  assert.equal(d.video.duration, 100)
  assert.equal(d.author.name, 'UP')
})

test('bilibili: opus 图文动态归一化（多图/ live 图/ 统计）', () => {
  const d = normalizeOpus(fixture('bili_opus.json').item)
  assert.equal(d.platform, 'bilibili')
  assert.equal(d.type, 'opus')
  assert.equal(d.id, '1255585039910961157')
  assert.equal(d.title, '[测试 opus]')
  assert.equal(d.author.name, 'UP')
  assert.equal(d.author.id, '3744990163373633')
  assert.equal(d.stats.like, 10)
  assert.equal(d.stats.comment, 20)
  assert.equal(d.video, null)
  assert.equal(d.images.length, 2)
  assert.equal(d.images[0].url, 'https://example.com/opus1.png')
  assert.equal(d.images[0].kind, 'image')
  assert.equal(d.images[1].kind, 'live')
  assert.equal(d.images[1].liveVideo, 'https://example.com/opus2-live.mp4')
  assert.equal(d.comments, null)
})

test('bilibili: opus 专栏正文内嵌图片（封面之外的正文图）', () => {
  const article = fixture('bili_opus_article.json')
  const pics = opusArticlePics(article)
  assert.deepEqual(pics.map((p) => p.url), ['https://example.com/inline1.png', 'https://example.com/inline2.png'])
  assert.equal(pics[0].width, 1080)
  assert.equal(pics[0].height, 2000)
})

test('xiaohongshu: 图文 + live 图', () => {
  const d = normalizeCard(fixture('xhs_card.json'))
  assert.equal(d.type, 'gallery')
  assert.equal(d.images[0].url, 'https://example.com/x1.webp')
  assert.equal(d.images[1].kind, 'live')
  assert.equal(d.images[1].url, 'https://example.com/x2.jpg')
  assert.equal(d.images[1].liveVideo, 'https://example.com/x2.mp4')
  assert.equal(d.stats.like, 12)
})

test('xiaohongshu: 视频取最大流', () => {
  const d = normalizeCard(fixture('xhs_video_card.json'))
  assert.equal(d.type, 'video')
  assert.equal(d.video.url, 'https://example.com/s2.mp4')
  assert.equal(d.video.duration, 31)
})

test('downloadTo: 本地服务 404 抛退出码 5', async () => {
  const http = await import('node:http')
  const srv = http.createServer((req, res) => {
    res.writeHead(404)
    res.end('nope')
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  await assert.rejects(
    () => downloadTo('/tmp/harvest-test-file', `http://127.0.0.1:${port}/x`, { retries: 0 }),
    (err) => err.exitCode === 5,
  )
  srv.close()
})
