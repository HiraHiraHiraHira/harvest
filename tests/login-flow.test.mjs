import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.resolve(HERE, '..', 'src', 'cli.mjs')
const MOCK_IMPORT = pathToFileURL(path.resolve(HERE, 'helpers', 'axios-mock.mjs')).href

function setupMock(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `harvest-${name}-`))
  const env = {
    HARVEST_CONFIG: path.join(dir, 'cookies.json'),
    MOCK_STATE: path.join(dir, 'mock-state.json'),
    MOCK_LOG: path.join(dir, 'mock-requests.jsonl'),
  }
  fs.writeFileSync(env.MOCK_STATE, '{}')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return {
    dir,
    env,
    state() {
      return JSON.parse(fs.readFileSync(env.MOCK_STATE, 'utf8'))
    },
    patch(fn) {
      const s = this.state()
      fn(s)
      fs.writeFileSync(env.MOCK_STATE, JSON.stringify(s, null, 2))
    },
    requests() {
      if (!fs.existsSync(env.MOCK_LOG)) return []
      return fs
        .readFileSync(env.MOCK_LOG, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    },
    clearLog() {
      fs.rmSync(env.MOCK_LOG, { force: true })
    },
  }
}

function runCli(args, { env = {}, input } = {}) {
  const clean = { ...process.env }
  for (const k of Object.keys(clean)) if (k.startsWith('HARVEST_') || k.startsWith('MOCK_')) delete clean[k]
  Object.assign(clean, env)
  return spawnSync(process.execPath, ['--import', MOCK_IMPORT, CLI, ...args], {
    env: clean,
    encoding: 'utf8',
    input,
  })
}

test('两阶段扫码：start → poll(scanned) → poll(success) 轮询同一个 qrcode_key，成功后写 cookie', (t) => {
  const ctx = setupMock(t, 'poll-flow')
  const started = runCli(['login', 'start', 'bilibili', '--json'], { env: ctx.env })
  assert.equal(started.status, 0, started.stderr)
  const startOut = JSON.parse(started.stdout)
  assert.equal(startOut.phase, 'pending')
  assert.match(startOut.qr.content, /\/T1$/)
  const pngPath = startOut.pngPath
  t.after(() => fs.rmSync(pngPath, { force: true }))
  assert.equal(ctx.requests().filter((r) => r.url.includes('/qrcode/generate')).length, 1)

  // 用户在手机上扫了 start 展示的二维码，等待确认
  ctx.patch((s) => {
    s.scan = { T1: 'scanned' }
  })
  const scanned = runCli(['login', 'poll', 'bilibili', '--json', '--no-live'], { env: ctx.env })
  assert.equal(scanned.status, 0, scanned.stderr)
  const scannedOut = JSON.parse(scanned.stdout)
  assert.equal(scannedOut.phase, 'scanned')
  const afterScanned = ctx.requests().filter((r) => r.url.includes('/qrcode/'))
  assert.deepEqual(
    afterScanned.map((r) => new URL(r.url).pathname + new URL(r.url).search),
    [
      '/x/passport-login/web/qrcode/generate',
      '/x/passport-login/web/qrcode/poll?qrcode_key=T1',
    ],
  )

  ctx.patch((s) => {
    s.scan.T1 = 'success'
  })
  const done = runCli(['login', 'poll', 'bilibili', '--json', '--no-live'], { env: ctx.env })
  assert.equal(done.status, 0, done.stderr)
  const doneOut = JSON.parse(done.stdout)
  assert.equal(doneOut.ok, true)
  assert.equal(doneOut.phase, 'success')
  assert.equal(doneOut.saved, true)
  assert.equal(doneOut.live, null)
  // 扫码凭证里缺 buvid3 也只体现在 fields，不再报推荐字段警告（只有 cookie set 才提示）
  assert.equal(doneOut.fields.missingRecommended.includes('buvid3'), true)
  assert.deepEqual(doneOut.warnings, [])
  const { bilibili } = JSON.parse(fs.readFileSync(ctx.env.HARVEST_CONFIG, 'utf8'))
  assert.match(bilibili, /SESSDATA=mock_sess/)
  assert.match(bilibili, /bili_jct=mock_jct/)
  // 全程只取过一次二维码；两次 poll 都是同一个 token
  const relevant = ctx.requests().filter((r) => r.url.includes('/qrcode/'))
  assert.equal(relevant.filter((r) => r.url.includes('/generate')).length, 1)
  assert.equal(relevant.filter((r) => r.url.includes('qrcode_key=T1')).length, 2)
  assert.equal(fs.existsSync(path.join(ctx.dir, '.login-bilibili.json')), false)
  assert.equal(fs.existsSync(pngPath), false)
})

test('两阶段扫码：二维码过期 poll 自动重新取码；扫码后不再按 QR TTL 过期', (t) => {
  const ctx = setupMock(t, 'poll-expired')
  const started = runCli(['login', 'start', 'bilibili', '--json'], { env: ctx.env })
  assert.equal(started.status, 0, started.stderr)
  const startOut = JSON.parse(started.stdout)
  const oldPng = startOut.pngPath
  t.after(() => fs.rmSync(oldPng, { force: true }))
  const pendingFile = path.join(ctx.dir, '.login-bilibili.json')
  const meta = JSON.parse(fs.readFileSync(pendingFile, 'utf8'))
  meta.expiresAt = Date.now() - 10_000
  fs.writeFileSync(pendingFile, JSON.stringify(meta))
  ctx.clearLog()

  const polled = runCli(['login', 'poll', 'bilibili', '--json', '--no-live'], { env: ctx.env })
  assert.equal(polled.status, 0, polled.stderr)
  const pollOut = JSON.parse(polled.stdout)
  assert.equal(pollOut.ok, true)
  assert.equal(pollOut.phase, 'pending')
  assert.equal(pollOut.refreshed, true)
  assert.match(pollOut.qr.content, /\/T2$/)
  assert.ok(pollOut.terminalQr)
  assert.notEqual(pollOut.pngPath, oldPng)
  t.after(() => fs.rmSync(pollOut.pngPath, { force: true }))
  assert.equal(fs.existsSync(oldPng), false)
  assert.equal(fs.existsSync(pollOut.pngPath), true)
  assert.equal(JSON.parse(JSON.parse(fs.readFileSync(pendingFile, 'utf8')).blob).token, 'T2')
  assert.equal(ctx.requests().filter((r) => r.url.includes('/generate')).length, 1)

  // 已扫码（engaged）：即使 QR TTL 过期也不再判 expired，继续轮询原 token 直到 success
  ctx.patch((s) => {
    s.scan = { T2: 'scanned' }
  })
  const scanned = runCli(['login', 'poll', 'bilibili', '--json', '--no-live'], { env: ctx.env })
  assert.equal(scanned.status, 0, scanned.stderr)
  assert.equal(JSON.parse(scanned.stdout).phase, 'scanned')
  const scannedMeta = JSON.parse(fs.readFileSync(pendingFile, 'utf8'))
  assert.equal(scannedMeta.engaged, true)
  scannedMeta.expiresAt = Date.now() - 60_000
  fs.writeFileSync(pendingFile, JSON.stringify(scannedMeta))
  ctx.patch((s) => {
    s.scan.T2 = 'success'
  })
  const done = runCli(['login', 'poll', 'bilibili', '--json', '--no-live'], { env: ctx.env })
  assert.equal(done.status, 0, done.stderr)
  assert.equal(JSON.parse(done.stdout).phase, 'success')
})

test('两阶段扫码：服务端先报 expired（未扫码）时 poll 也自动换新码', (t) => {
  const ctx = setupMock(t, 'poll-server-expired')
  const started = runCli(['login', 'start', 'bilibili', '--json'], { env: ctx.env })
  assert.equal(started.status, 0, started.stderr)
  const startOut = JSON.parse(started.stdout)
  t.after(() => fs.rmSync(startOut.pngPath, { force: true }))
  ctx.patch((s) => {
    s.scan = { T1: 'expired' }
  })
  const polled = runCli(['login', 'poll', 'bilibili', '--json', '--no-live'], { env: ctx.env })
  assert.equal(polled.status, 0, polled.stderr)
  const out = JSON.parse(polled.stdout)
  assert.equal(out.ok, true)
  assert.equal(out.phase, 'pending')
  assert.equal(out.refreshed, true)
  assert.match(out.qr.content, /\/T2$/)
  t.after(() => fs.rmSync(out.pngPath, { force: true }))
})

test('cookie set：真实登录态校验通过才写入；失败不覆盖原有 cookie', (t) => {
  const ctx = setupMock(t, 'cookie-live')
  const cookie = 'web_session=mock_sess; a1=fakeA1; webId=fakewebid; id_token=fake; xsecappid=xhs-pc-web'
  ctx.patch((s) => {
    s.live = { xiaohongshu: true }
  })
  const good = runCli(['cookie', 'set', 'xiaohongshu', '--stdin', '--json'], { env: ctx.env, input: cookie })
  assert.equal(good.status, 0, good.stderr)
  const goodOut = JSON.parse(good.stdout)
  assert.equal(goodOut.ok, true)
  assert.equal(goodOut.saved, true)
  assert.equal(goodOut.live.ok, true)
  const savedRaw = fs.readFileSync(ctx.env.HARVEST_CONFIG, 'utf8')
  assert.match(savedRaw, /web_session=mock_sess/)

  ctx.patch((s) => {
    s.live.xiaohongshu = false
  })
  const bad = runCli(['cookie', 'set', 'xiaohongshu', '--stdin', '--json'], {
    env: ctx.env,
    input: 'web_session=other_session; a1=fakeA1; webId=x; id_token=y; xsecappid=xhs-pc-web',
  })
  assert.equal(bad.status, 2)
  const badOut = JSON.parse(bad.stdout)
  assert.equal(badOut.ok, false)
  assert.equal(badOut.saved, false)
  assert.equal(badOut.live.ok, false)
  // 原有可用 cookie 未被覆盖
  assert.equal(fs.readFileSync(ctx.env.HARVEST_CONFIG, 'utf8'), savedRaw)
})

test('cookie set：bilibili live 校验失败时不创建 cookies.json，--no-live 才保存', (t) => {
  const ctx = setupMock(t, 'cookie-nosave')
  const cookie = 'SESSDATA=fakevalue; bili_jct=fake; buvid3=fake'
  const bad = runCli(['cookie', 'set', 'bilibili', '--stdin', '--json'], { env: ctx.env, input: cookie })
  assert.equal(bad.status, 2)
  assert.equal(JSON.parse(bad.stdout).saved, false)
  assert.equal(fs.existsSync(ctx.env.HARVEST_CONFIG), false)

  const forced = runCli(['cookie', 'set', 'bilibili', '--stdin', '--no-live', '--json'], { env: ctx.env, input: cookie })
  assert.equal(forced.status, 0)
  assert.equal(JSON.parse(forced.stdout).saved, true)
  assert.equal(fs.existsSync(ctx.env.HARVEST_CONFIG), true)
})

test('cookie set 人读输出不再出现 undefined: 失败', (t) => {
  const ctx = setupMock(t, 'cookie-human')
  const ok = runCli(['cookie', 'set', 'bilibili', '--stdin', '--no-live'], {
    env: ctx.env,
    input: 'SESSDATA=abc123; bili_jct=xyz',
  })
  assert.equal(ok.status, 0)
  assert.match(ok.stderr, /\[B站\] cookie 已保存到/)
  assert.doesNotMatch(ok.stderr, /undefined/)
  assert.match(ok.stderr, /未做 live 校验/)

  const failed = runCli(['cookie', 'set', 'bilibili', '--stdin'], {
    env: ctx.env,
    input: 'SESSDATA=abc123; bili_jct=xyz; buvid3=qwe',
  })
  assert.equal(failed.status, 2)
  assert.match(failed.stderr, /cookie 未保存/)
  assert.match(failed.stderr, /登录态校验未通过/)
  assert.doesNotMatch(failed.stderr, /undefined/)
})

test('doctor --live 使用真实登录态接口：假 cookie 判 fail，mock 登录态判 ok', (t) => {
  const ctx = setupMock(t, 'doctor-live')
  ctx.env.HARVEST_BILIBILI_COOKIE = 'SESSDATA=fake; bili_jct=fake; buvid3=fake'
  ctx.env.HARVEST_XIAOHONGSHU_COOKIE = 'web_session=fake; a1=fakeA1; webId=fake'
  ctx.env.HARVEST_DOUYIN_COOKIE = 'ttwid=fake; sessionid=fake'

  const off = runCli(['doctor', '--live', '--json'], { env: ctx.env })
  assert.equal(off.status, 2)
  const offReport = JSON.parse(off.stdout)
  for (const p of ['douyin', 'bilibili', 'xiaohongshu']) {
    assert.match(offReport.cookies[p].live, /^fail:/, `${p} should fail live check`)
    assert.ok(offReport.nextActions[p]?.includes('harvest login'))
  }
  assert.equal(offReport.ok, false)

  ctx.patch((s) => {
    s.live = { bilibili: true, douyin: true, xiaohongshu: true }
  })
  const on = runCli(['doctor', '--live', '--json'], { env: ctx.env })
  assert.equal(on.status, 0, on.stderr)
  const onReport = JSON.parse(on.stdout)
  for (const p of ['douyin', 'bilibili', 'xiaohongshu']) assert.equal(onReport.cookies[p].live, 'ok', `${p} should pass live check`)
  assert.equal(onReport.ok, true)
})

test('阻塞式 login：扫码成功但 live 校验失败时退出码 2（不再误报 0）', (t) => {
  const ctx = setupMock(t, 'watch-fail')
  ctx.patch((s) => {
    s.autoSuccess = true
    s.live = { bilibili: false }
  })
  const r = runCli(['login', 'bilibili', '--no-open'], { env: ctx.env, input: '' })
  assert.equal(r.status, 2, r.stderr)
  assert.match(r.stderr, /登录态校验未通过/)
  assert.equal(fs.existsSync(ctx.env.HARVEST_CONFIG), true)
})
