import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { normalizeCookieInput, validateCookieFields, writeCookies } from '../src/config.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.resolve(HERE, '..', 'src', 'cli.mjs')

function tmpDir(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `harvest-${name}-`))
  return dir
}

function runCli(args, { env = {}, input } = {}) {
  const clean = { ...process.env }
  for (const k of Object.keys(clean)) if (k.startsWith('HARVEST_')) delete clean[k]
  Object.assign(clean, env)
  return spawnSync(process.execPath, [CLI, ...args], { env: clean, encoding: 'utf8', input })
}

test('normalizeCookieInput: 剥 Cookie: 前缀 / 引号 / 换行 / 尾分号', () => {
  assert.equal(normalizeCookieInput('Cookie: SESSDATA=abc;  bili_jct=xyz;\n'), 'SESSDATA=abc; bili_jct=xyz')
  assert.equal(normalizeCookieInput('"SESSDATA=abc; bili_jct=xyz"'), 'SESSDATA=abc; bili_jct=xyz')
  assert.equal(normalizeCookieInput(" 'a=1; b=2' "), 'a=1; b=2')
})

test('validateCookieFields: 关键字段规则', () => {
  const okBili = validateCookieFields('bilibili', 'SESSDATA=abc; bili_jct=1; buvid3=2')
  assert.equal(okBili.hasRequired, true)
  assert.deepEqual(okBili.missingRequired, [])
  assert.deepEqual(okBili.missingRecommended, [])

  const badBili = validateCookieFields('bilibili', 'foo=bar')
  assert.equal(badBili.hasRequired, false)
  assert.deepEqual(badBili.missingRequired, ['SESSDATA'])

  const dy = validateCookieFields('douyin', 'ttwid=x; sessionid_ss=y')
  assert.equal(dy.hasRequired, true)
  const dyBad = validateCookieFields('douyin', 'ttwid=x; foo=1')
  assert.equal(dyBad.hasRequired, false)
  assert.deepEqual(dyBad.missingRequired, ['sessionid/sessionid_ss'])

  const xhs = validateCookieFields('xiaohongshu', 'web_session=abc; a1=xyz; webId=1')
  assert.equal(xhs.hasRequired, true)
  const xhsBad = validateCookieFields('xiaohongshu', 'a1=xyz')
  assert.deepEqual(xhsBad.missingRequired, ['web_session'])
})

test('writeCookies: 自动建目录、合并已有平台、不破坏其他字段', () => {
  const dir = tmpDir('write')
  const file = path.join(dir, 'nested', 'cookies.json')
  const prev = process.env.HARVEST_CONFIG
  process.env.HARVEST_CONFIG = file
  try {
    writeCookies({ bilibili: 'SESSDATA=a' })
    writeCookies({ douyin: 'ttwid=b' })
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(raw.bilibili, 'SESSDATA=a')
    assert.equal(raw.douyin, 'ttwid=b')
    assert.equal(raw.xiaohongshu, undefined)
  } finally {
    if (prev === undefined) delete process.env.HARVEST_CONFIG
    else process.env.HARVEST_CONFIG = prev
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('cli: doctor --json 带 nextActions / nodeOk，缺 cookie 退出码 2', () => {
  const dir = tmpDir('doctor')
  const env = { HARVEST_CONFIG: path.join(dir, 'cookies.json') }
  const r = runCli(['doctor', '--json'], { env })
  assert.equal(r.status, 2)
  const report = JSON.parse(r.stdout)
  assert.equal(report.ok, false)
  assert.equal(report.nodeOk, true)
  assert.ok(report.nextActions.douyin.includes('harvest login douyin'))
  assert.ok(report.nextActions.bilibili.includes('harvest cookie set bilibili'))
  assert.ok(report.cookies.xiaohongshu.next.includes('harvest login xiaohongshu'))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cli: doctor 人读模式打印每平台下一步', () => {
  const dir = tmpDir('doctor-human')
  const env = { HARVEST_CONFIG: path.join(dir, 'cookies.json') }
  const r = runCli(['doctor'], { env })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /douyin\s+未配置 → 扫码登录: harvest login douyin/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cli: cookie set --stdin 清理前缀并保存，缺推荐字段给出警告', () => {
  const dir = tmpDir('cookie-set')
  const file = path.join(dir, 'cookies.json')
  const env = { HARVEST_CONFIG: file }
  const r = runCli(['cookie', 'set', 'bilibili', '--stdin', '--no-live', '--json'], {
    env,
    input: 'Cookie: SESSDATA=abc123; bili_jct=xyz;\n',
  })
  assert.equal(r.status, 0)
  const out = JSON.parse(r.stdout)
  assert.equal(out.ok, true)
  assert.equal(out.saved, true)
  assert.equal(out.live, null)
  assert.ok(out.warnings.some((w) => w.includes('buvid3')))
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(raw.bilibili, 'SESSDATA=abc123; bili_jct=xyz')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cli: cookie set 缺关键字段仍保存但明确警告，且不覆盖其他平台', () => {
  const dir = tmpDir('cookie-merge')
  const file = path.join(dir, 'cookies.json')
  const env = { HARVEST_CONFIG: file }
  const r1 = runCli(['cookie', 'set', 'bilibili', '--stdin', '--no-live', '--json'], {
    env,
    input: 'SESSDATA=abc; bili_jct=1; buvid3=2',
  })
  assert.equal(r1.status, 0)
  const r2 = runCli(['cookie', 'set', 'douyin', '--stdin', '--no-live', '--json'], {
    env,
    input: 'foo=bar',
  })
  assert.equal(r2.status, 0)
  const out = JSON.parse(r2.stdout)
  assert.equal(out.fields.hasRequired, false)
  assert.ok(out.warnings.some((w) => w.includes('sessionid/sessionid_ss')))
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(raw.bilibili, 'SESSDATA=abc; bili_jct=1; buvid3=2')
  assert.equal(raw.douyin, 'foo=bar')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cli: cookie set 空输入 / 非 Key=Value 退出码 1', () => {
  const dir = tmpDir('cookie-bad')
  const env = { HARVEST_CONFIG: path.join(dir, 'cookies.json') }
  const r1 = runCli(['cookie', 'set', 'bilibili', '--stdin', '--no-live'], { env, input: '   \n' })
  assert.equal(r1.status, 1)
  const r2 = runCli(['cookie', 'set', 'bilibili', '--stdin', '--no-live'], { env, input: 'not-a-cookie' })
  assert.equal(r2.status, 1)
  assert.match(r2.stderr, /Key=Value/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cli: cookie set --from-file 读取文件', () => {
  const dir = tmpDir('cookie-file')
  const file = path.join(dir, 'cookies.json')
  const src = path.join(dir, 'ck.txt')
  fs.writeFileSync(src, 'SESSDATA=abc123; bili_jct=xyz; buvid3=qwe\n')
  const r = runCli(['cookie', 'set', 'bilibili', '--from-file', src, '--no-live', '--json'], {
    env: { HARVEST_CONFIG: file },
  })
  assert.equal(r.status, 0)
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(raw.bilibili, 'SESSDATA=abc123; bili_jct=xyz; buvid3=qwe')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cli: login poll / answer 没有会话时退出码 1 并提示先 start', () => {
  const dir = tmpDir('login-none')
  const env = { HARVEST_CONFIG: path.join(dir, 'cookies.json') }
  const r1 = runCli(['login', 'poll', 'bilibili', '--json'], { env })
  assert.equal(r1.status, 1)
  assert.match(r1.stderr, /先运行: harvest login start bilibili/)
  const r2 = runCli(['login', 'answer', 'douyin', '--code', '123456', '--json'], { env })
  assert.equal(r2.status, 1)
  assert.match(r2.stderr, /先运行: harvest login start douyin/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cli: login 不支持的平台退出码 1', () => {
  const dir = tmpDir('login-bad')
  const env = { HARVEST_CONFIG: path.join(dir, 'cookies.json') }
  const r = runCli(['login', 'start', 'weibo', '--json'], { env })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /不支持的平台: weibo/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cli: 缺 cookie 的 probe 报错带下一步引导', () => {
  const dir = tmpDir('probe-auth')
  const env = { HARVEST_CONFIG: path.join(dir, 'cookies.json') }
  const r = runCli(['probe', 'https://www.douyin.com/video/7614130620948815744'], { env })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /缺少 douyin cookie/)
  assert.match(r.stderr, /harvest login douyin/)
  fs.rmSync(dir, { recursive: true, force: true })
})
