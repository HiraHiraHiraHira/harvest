import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { answerLogin } from '../src/login.mjs'
import { loadLoginPending, saveLoginPending } from '../src/config.mjs'

function makeFakeSession(harness) {
  let failedState = null
  return {
    async next() {
      if (failedState) return { ok: true, state: failedState }
      if (harness.solved) return { ok: true, state: { phase: 'success', credential: { cookie: harness.cookie } } }
      return {
        ok: true,
        state: {
          phase: 'challenge',
          challenge: {
            kind: 'sms',
            maskedMobile: '138****8000',
            availableWays: ['sms'],
            sendCode: async () => {
              harness.sendCalls++
              if (harness.sendCodeFails) return { ok: false, error: { kind: 'unknown', code: 'PLATFORM_ERROR', message: '发送太频繁' } }
              return { ok: true, retryAfterSec: 60 }
            },
          },
        },
      }
    },
    async answer(ans) {
      harness.answers.push(ans)
      if (String(ans?.code) === harness.correctCode) harness.solved = true
      else failedState = { phase: 'failed', error: { kind: 'validation', code: 'PARAM_INVALID', message: '验证码错误', retryable: true } }
    },
    serialize() {
      return JSON.stringify({ v: 1, fake: true })
    },
  }
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-answer-'))
  const saved = { HARVEST_CONFIG: process.env.HARVEST_CONFIG }
  const removed = {}
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('HARVEST_') && k !== 'HARVEST_CONFIG') {
      removed[k] = process.env[k]
      delete process.env[k]
    }
  }
  process.env.HARVEST_CONFIG = path.join(dir, 'cookies.json')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    if (saved.HARVEST_CONFIG === undefined) delete process.env.HARVEST_CONFIG
    else process.env.HARVEST_CONFIG = saved.HARVEST_CONFIG
    for (const [k, v] of Object.entries(removed)) process.env[k] = v
  })
  return { dir, env: process.env }
}

function makeClient(harness) {
  return () => ({ douyin: { login: { resume: () => makeFakeSession(harness) } } })
}

function seedPending() {
  saveLoginPending('douyin', {
    platform: 'douyin',
    blob: 'blob-v1',
    pngPath: null,
    qrContent: 'https://mock/qr',
    expiresAt: Date.now() + 60_000,
    createdAt: Date.now(),
  })
}

test('answerLogin：短信挑战自动发码且只发一次；错码保留会话可重试；--resend 重发；正确码后成功写入', async (t) => {
  const { dir } = setup(t)
  const harness = {
    sendCalls: 0,
    answers: [],
    solved: false,
    correctCode: '123456',
    cookie: 'ttwid=mock_twid; sessionid=mock_session',
  }
  const deps = { makeAmagiClient: makeClient(harness) }
  seedPending()

  const bad1 = await answerLogin('douyin', { code: '000000' }, { noLive: true }, deps)
  assert.equal(bad1.ok, false)
  assert.equal(bad1.phase, 'challenge')
  assert.equal(bad1.error.kind, 'validation')
  assert.equal(bad1.exitCode, 1)
  assert.equal(harness.sendCalls, 1)
  const savedPending = loadLoginPending('douyin')
  assert.ok(savedPending, '错码后 pending 必须保留供重试')
  assert.equal(savedPending.smsSent, true)

  const bad2 = await answerLogin('douyin', { code: '111111' }, { noLive: true }, deps)
  assert.equal(bad2.ok, false)
  assert.equal(bad2.phase, 'challenge')
  assert.equal(harness.sendCalls, 1, '同一会话再次输错不应重复发短信')

  const resent = await answerLogin('douyin', { resend: true }, { noLive: true }, deps)
  assert.equal(resent.ok, true)
  assert.equal(resent.phase, 'challenge')
  assert.equal(resent.sms.sent, true)
  assert.equal(resent.sms.resent, true)
  assert.equal(resent.sms.retryAfterSec, 60)
  assert.equal(harness.sendCalls, 2)

  const good = await answerLogin('douyin', { code: '123456' }, { noLive: true }, deps)
  assert.equal(good.ok, true)
  assert.equal(good.phase, 'success')
  assert.equal(good.saved, true)
  assert.equal(good.exitCode, 0)
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'cookies.json'), 'utf8'))
  assert.equal(raw.douyin, harness.cookie)
  assert.equal(loadLoginPending('douyin'), null)
})

test('answerLogin：自动发码失败返回 ok:false 并保留会话，恢复后可继续', async (t) => {
  setup(t)
  const harness = { sendCalls: 0, answers: [], solved: false, correctCode: '123456', cookie: 'ttwid=mock_twid; sessionid=mock_session' }
  harness.sendCodeFails = true
  const deps = { makeAmagiClient: makeClient(harness) }
  seedPending()

  const failed = await answerLogin('douyin', { code: '123456' }, { noLive: true }, deps)
  assert.equal(failed.ok, false)
  assert.equal(failed.phase, 'challenge')
  assert.match(failed.error.message, /发送太频繁/)
  assert.ok(loadLoginPending('douyin'))
  assert.equal(loadLoginPending('douyin').smsSent, undefined)

  harness.sendCodeFails = false
  const ok = await answerLogin('douyin', { code: '123456' }, { noLive: true }, deps)
  assert.equal(ok.ok, true)
  assert.equal(ok.phase, 'success')
  assert.equal(harness.sendCalls, 2)
})
