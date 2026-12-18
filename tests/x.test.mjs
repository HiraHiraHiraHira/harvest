import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseLink, isShortLink } from '../src/url.mjs'
import { normalizeSyndication, normalizeFx, needsCookie } from '../src/platforms/x.mjs'
import { fetch as harvestFetch } from '../src/core.mjs'

const fx = (name) => JSON.parse(fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'))

test('X: URL 识别', () => {
  const a = parseLink('https://x.com/Pence0629/status/2127343887744487543?s=20')
  assert.equal(a.platform, 'x')
  assert.equal(a.id, '2127343887744487543')
  assert.equal(parseLink('https://twitter.com/i/status/123456').id, '123456')
  assert.equal(parseLink('https://x.com/steelers/status/1849605932281425978/photo/1').id, '1849605932281425978')
  assert.equal(parseLink('https://x.com/user/status/123/video/1').id, '123')
  assert.equal(parseLink('https://x.com/user'), null)
  assert.equal(parseLink('https://t.co/abc'), null)
  assert.equal(isShortLink('https://t.co/abc'), true)
})

test('X: syndication 视频', () => {
  const d = normalizeSyndication(fx('x_syn_video.json'))
  assert.equal(d.platform, 'x')
  assert.equal(d.type, 'video')
  assert.equal(d.video.gif, false)
  assert.equal(d.video.width, 1920)
  assert.equal(d.video.height, 1080)
  assert.equal(d.video.duration, 96.2)
  assert.match(d.video.url, /1920x1080/)
  assert.ok(d.video.backupUrls.length > 0)
  assert.equal(d.images.length, 0)
})

test('X: syndication GIF 标记', () => {
  const d = normalizeSyndication(fx('x_syn_gif.json'))
  assert.equal(d.type, 'video')
  assert.equal(d.video.gif, true)
  assert.match(d.video.url, /tweet_video/)
  assert.equal(d.video.duration, null)
  assert.equal(d.videos.length, 1)
  assert.deepEqual(d.videos[0], d.video)
})

test('X: syndication 多图', () => {
  const d = normalizeSyndication(fx('x_syn_photo.json'))
  assert.equal(d.type, 'gallery')
  assert.equal(d.video, null)
  assert.equal(d.images.length, 4)
  assert.match(d.images[0].url, /\?name=orig$/)
  assert.equal(d.images[0].width, 1151)
})

test('X: fxtwitter 兜底（视频 / 多图）', () => {
  const v = normalizeFx(fx('x_fx_video.json'))
  assert.equal(v.type, 'video')
  assert.equal(v.video.gif, false)
  assert.equal(v.video.duration, 96.2)
  assert.match(v.video.url, /1920x1080/)
  const p = normalizeFx(fx('x_fx_photo.json'))
  assert.equal(p.type, 'gallery')
  assert.equal(p.images.length, 4)
  assert.match(p.images[0].url, /\?name=orig/)
})

test('X: syndication mediaDetails 中的多 GIF 全部保留', () => {
  const d = normalizeSyndication(fx('x_syn_multi_gif.json'))
  assert.equal(d.type, 'video')
  assert.equal(d.videos.length, 6)
  assert.equal(d.video, d.videos[0])
  assert.ok(d.videos.every((v) => v.gif))
  assert.equal(new Set(d.videos.map((v) => v.url)).size, 6)
  assert.deepEqual(d.videos.map((v) => [v.width, v.height]), [[330, 330], [240, 240], [300, 300], [480, 480], [240, 240], [264, 260]])
  assert.equal(d.videos[0].duration, null)
  assert.match(d.videos[5].url, /HZwX3kzbAAAR-Fm\.mp4$/)
  assert.equal(d.images.length, 0)
})

test('X: syndication mediaDetails 中的多图也可归一化', () => {
  const raw = fx('x_syn_photo.json')
  raw.mediaDetails = raw.photos.map((p) => ({
    type: 'photo',
    media_url_https: p.url,
    original_info: { width: p.width, height: p.height },
  }))
  const d = normalizeSyndication(raw)
  assert.equal(d.type, 'gallery')
  assert.equal(d.video, null)
  assert.equal(d.videos.length, 0)
  assert.equal(d.images.length, 4)
  assert.deepEqual(d.images.map((p) => p.index), [0, 1, 2, 3])
  assert.match(d.images[0].url, /\?name=orig$/)
  assert.equal(d.images[2].width, 1640)
})

test('X: fxtwitter media.all 中的多 GIF 全部保留', () => {
  const d = normalizeFx(fx('x_fx_multi_gif.json'))
  assert.equal(d.type, 'video')
  assert.equal(d.videos.length, 6)
  assert.equal(d.video, d.videos[0])
  assert.ok(d.videos.every((v) => v.gif))
  assert.equal(new Set(d.videos.map((v) => v.url)).size, 6)
  assert.match(d.videos[5].url, /HZwX3kzbAAAR-Fm\.mp4$/)
  assert.equal(d.videos[3].width, 480)
})

test('X: fetch 下载多 GIF 推文的全部附件（--no-gif 路径）', async () => {
  const raw = fx('x_syn_multi_gif.json')
  const realFetch = globalThis.fetch
  const requested = []
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url
    requested.push(url)
    if (url.startsWith('https://cdn.syndication.twimg.com/tweet-result')) {
      return new Response(JSON.stringify(raw), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.startsWith('https://video.twimg.com/tweet_video/')) {
      return new Response(`fake-video:${url}`, { status: 200, headers: { 'content-type': 'video/mp4' } })
    }
    throw new Error(`unexpected request: ${url}`)
  }
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-x-multi-gif-'))
  try {
    // 用 --no-gif 跳过 ffmpeg，只验证多附件都被解析并各自落盘。
    const result = await harvestFetch('https://x.com/i/status/2133606675089436843', { out, gif: false }, {})
    assert.equal(result.files.length, 6)
    assert.deepEqual(result.files.map((f) => f.index), [0, 1, 2, 3, 4, 5])
    assert.deepEqual(result.files.map((f) => path.basename(f.path)), ['gif_01.mp4', 'gif_02.mp4', 'gif_03.mp4', 'gif_04.mp4', 'gif_05.mp4', 'gif_06.mp4'])
    assert.equal(new Set(result.files.map((f) => fs.readFileSync(f.path, 'utf8'))).size, 6)
    assert.equal(requested.filter((u) => u.startsWith('https://video.twimg.com/')).length, 6)
  } finally {
    globalThis.fetch = realFetch
    fs.rmSync(out, { recursive: true, force: true })
  }
})

test('X: 不需要 cookie', () => {
  assert.equal(needsCookie, false)
})
