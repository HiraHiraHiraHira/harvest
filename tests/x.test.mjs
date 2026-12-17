import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { parseLink, isShortLink } from '../src/url.mjs'
import { normalizeSyndication, normalizeFx, needsCookie } from '../src/platforms/x.mjs'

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

test('X: 不需要 cookie', () => {
  assert.equal(needsCookie, false)
})
