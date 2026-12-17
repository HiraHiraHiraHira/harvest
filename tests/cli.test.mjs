import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.resolve(HERE, '..', 'src', 'cli.mjs')
const cleanEnv = { ...process.env }
for (const k of Object.keys(cleanEnv)) if (k.startsWith('HARVEST_')) delete cleanEnv[k]
cleanEnv.HARVEST_CONFIG = '/nonexistent/harvest-cookies.json'

const run = (args, env = cleanEnv) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' })

test('cli: --help 打印用法', () => {
  const r = run(['--help'])
  assert.equal(r.status, 0)
  assert.match(r.stderr, /probe <链接或分享文本>/)
})

test('cli: --version', () => {
  const r = run(['--version'])
  assert.equal(r.status, 0)
  assert.match(r.stderr.trim(), /^\d+\.\d+\.\d+$/)
})

test('cli: 没有 cookie 时 doctor 退出码 2', () => {
  const r = run(['doctor', '--json'])
  assert.equal(r.status, 2)
  const report = JSON.parse(r.stdout)
  assert.equal(report.ok, false)
  assert.equal(report.cookies.douyin.present, false)
})

test('cli: 不支持的链接退出码 4', () => {
  const r = run(['probe', 'https://example.com/foo'])
  assert.equal(r.status, 4)
  assert.match(r.stderr, /不支持的链接/)
})

test('cli: 没有 cookie 时 probe 退出码 2', () => {
  const r = run(['probe', 'https://www.douyin.com/video/7614130620948815744'])
  assert.equal(r.status, 2)
  assert.match(r.stderr, /缺少 douyin cookie/)
})

test('cli: fetch 缺少 --out 退出码 1', () => {
  const r = run(['fetch', 'https://www.douyin.com/video/7614130620948815744'])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /--out/)
})
