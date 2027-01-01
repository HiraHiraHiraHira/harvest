import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { downloadTo, retryDelayMs } from '../src/download.mjs'
import { mapPool, fetch as harvestFetch } from '../src/core.mjs'
import { parseProxy, publicProxy, axiosProxyConfig } from '../src/proxy.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.resolve(HERE, '..', 'src', 'cli.mjs')
const cleanEnv = { ...process.env }
for (const k of Object.keys(cleanEnv)) if (k.startsWith('HARVEST_')) delete cleanEnv[k]
cleanEnv.HARVEST_CONFIG = '/nonexistent/harvest-cookies.json'
const run = (args, env = cleanEnv) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' })

test('cli: --no-gif 是开关，不再报需要一个值', () => {
  const r = run(['fetch', 'https://example.com/foo', '--out', '/tmp/x', '--no-gif'])
  assert.equal(r.status, 4)
  assert.doesNotMatch(r.stderr, /需要一个值/)
})

test('cli: 未知选项报错而不是吞掉下一个参数', () => {
  const r = run(['probe', '--bogus', 'https://x.com/a/status/1'])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /未知选项 --bogus/)
})

test('cli: --flag=value 写法', () => {
  const r = run(['fetch', 'https://example.com/foo', '--out=/tmp/x', '--json=true'])
  assert.equal(r.status, 4)
})

test('cli: 数值与 quality 校验', () => {
  assert.equal(run(['probe', 'x', '--comments', '-1']).status, 1)
  assert.equal(run(['probe', 'x', '--page', '1.5']).status, 1)
  assert.equal(run(['fetch', 'x', '--out', '/tmp/x', '--concurrency', '99']).status, 1)
  const r = run(['probe', 'x', '--quality', '999p'])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /--quality 不支持/)
})

test('cli: doctor 不输出 cookie 预览，代理不带密码', () => {
  const env = {
    ...cleanEnv,
    HARVEST_BILIBILI_COOKIE: ['SESS', 'DATA=supersecretvalue123456'].join(''),
    HARVEST_PROXY: 'http://user:p%40ss@127.0.0.1:7890',
  }
  const r = run(['doctor', '--json'], env)
  const report = JSON.parse(r.stdout)
  assert.equal(report.cookies.bilibili.present, true)
  assert.equal('preview' in report.cookies.bilibili, false)
  assert.doesNotMatch(r.stdout, /supersecret|p@ss/)
  assert.deepEqual(report.proxy, { protocol: 'http', host: '127.0.0.1', port: 7890, auth: true })
})

test('cli: --batch 空文件与批量失败汇总', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-batch-'))
  try {
    const empty = path.join(dir, 'empty.txt')
    fs.writeFileSync(empty, '# only comments\n\n')
    assert.equal(run(['fetch', '--batch', empty, '--out', dir]).status, 1)
    const list = path.join(dir, 'list.txt')
    fs.writeFileSync(list, 'https://example.com/a\nhttps://example.com/b\n')
    const r = run(['fetch', '--batch', list, '--out', dir, '--json'])
    assert.equal(r.status, 5)
    const out = JSON.parse(r.stdout)
    assert.equal(out.ok, false)
    assert.equal(out.failures.length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('proxy: 解析 http 认证与 socks，拒绝坏配置', () => {
  const httpProxy = parseProxy('http://user:pass@127.0.0.1:7890')
  assert.equal(httpProxy.username, 'user')
  assert.deepEqual(axiosProxyConfig(httpProxy).proxy.auth, { username: 'user', password: 'pass' })
  assert.equal(publicProxy(httpProxy).auth, true)
  const socks = parseProxy('socks5://127.0.0.1:1080')
  assert.equal(socks.socksType, 5)
  const cfg = axiosProxyConfig(socks)
  assert.equal(cfg.proxy, false)
  assert.ok(cfg.httpsAgent)
  assert.throws(() => parseProxy('ftp://127.0.0.1:21'), /不支持的协议/)
  assert.throws(() => parseProxy('not a url'), /不是合法 URL/)
  assert.equal(parseProxy(''), null)
})

test('download: Retry-After 优先于指数退避', () => {
  assert.equal(retryDelayMs(0, '2'), 2000)
  assert.equal(retryDelayMs(0, '9999'), 60000)
  assert.ok(retryDelayMs(3, null) >= 4000)
})

async function withServer(handler, fn) {
  const srv = http.createServer(handler)
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  try {
    return await fn(srv.address().port)
  } finally {
    srv.closeAllConnections?.()
    await new Promise((r) => srv.close(r))
  }
}

test('download: 从 .part 用 Range 续传并校验完整性', async () => {
  const body = Buffer.from('0123456789abcdef')
  let seenRange = null
  await withServer((req, res) => {
    seenRange = req.headers.range
    const start = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
    res.writeHead(start > 0 ? 206 : 200, {
      'content-type': 'application/octet-stream',
      'content-length': body.length - start,
      ...(start > 0 ? { 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` } : {}),
    })
    res.end(body.subarray(start))
  }, async (port) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-resume-'))
    try {
      const dest = path.join(dir, 'file.bin')
      fs.writeFileSync(`${dest}.part`, body.subarray(0, 6))
      const r = await downloadTo(dest, `http://127.0.0.1:${port}/file.bin`, { retries: 0 })
      assert.equal(seenRange, 'bytes=6-')
      assert.equal(r.resumed, true)
      assert.equal(r.bytes, body.length)
      assert.deepEqual(fs.readFileSync(dest), body)
      assert.equal(fs.existsSync(`${dest}.part`), false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

test('download: 传输卡住超时断开，.part 保留可续传', async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 100 })
    res.write(Buffer.alloc(10))
    // 之后永远不发，模拟卡住
  }, async (port) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-stall-'))
    try {
      const dest = path.join(dir, 'file.bin')
      await assert.rejects(
        downloadTo(dest, `http://127.0.0.1:${port}/file.bin`, { retries: 0, idleTimeoutMs: 200 }),
        /传输卡住/,
      )
      assert.equal(fs.statSync(`${dest}.part`).size, 10)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

test('download: 内容截断不算成功', async () => {
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 100 })
    res.end(Buffer.alloc(10))
  }, async (port) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-trunc-'))
    try {
      const dest = path.join(dir, 'file.bin')
      await assert.rejects(
        downloadTo(dest, `http://127.0.0.1:${port}/file.bin`, { retries: 0 }),
        /文件不完整|下载中断/,
      )
      assert.equal(fs.existsSync(dest), false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

test('core: mapPool 并发且单个失败不影响其他', async () => {
  let active = 0
  let maxActive = 0
  const results = await mapPool([1, 2, 3, 4, 5], 2, async (n) => {
    active++
    maxActive = Math.max(maxActive, active)
    await new Promise((r) => setTimeout(r, 20))
    active--
    if (n === 3) throw new Error('boom')
    return n * 10
  })
  assert.equal(maxActive, 2)
  assert.deepEqual(results.map((r) => r.ok), [true, true, false, true, true])
  assert.equal(results[4].value, 50)
})

test('core: fetch 写 info.json，部分失败进 failures 不整批中断', async () => {
  const raw = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'fixtures', 'x_syn_photo.json'), 'utf8'))
  const realFetch = globalThis.fetch
  let imageCount = 0
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.startsWith('https://cdn.syndication.twimg.com/')) {
      return new Response(JSON.stringify(raw), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    imageCount++
    if (imageCount === 2) return new Response('gone', { status: 404 })
    return new Response(`img:${url}`, { status: 200, headers: { 'content-type': 'image/jpeg' } })
  }
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-info-'))
  try {
    const result = await harvestFetch('https://x.com/steelers/status/1849605932281425978', { out }, {})
    assert.equal(result.files.length, 3)
    assert.equal(result.failures.length, 1)
    assert.ok(result.infoPath && fs.existsSync(result.infoPath))
    const info = JSON.parse(fs.readFileSync(result.infoPath, 'utf8'))
    assert.equal(info.platform, 'x')
    assert.equal(info.author.name, 'Pittsburgh Steelers')
    assert.equal(info.files.length, 3)
    assert.equal(info.failures.length, 1)
  } finally {
    globalThis.fetch = realFetch
    fs.rmSync(out, { recursive: true, force: true })
  }
})
