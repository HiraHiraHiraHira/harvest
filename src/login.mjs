import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import readline from 'node:readline/promises'
import QRCode from 'qrcode'
import { checkCookieLive, makeAmagiClient } from './client.mjs'
import {
  clearLoginPending,
  configPath,
  loadCookies,
  loadLoginPending,
  normalizeCookieInput,
  PLATFORMS,
  saveLoginPending,
  validateCookieFields,
  writeCookies,
} from './config.mjs'
import { EXIT, HarvestError } from './errors.mjs'
import { log } from './out.mjs'

export const PLATFORM_LABEL = { douyin: '抖音', bilibili: 'B站', xiaohongshu: '小红书' }

function assertPlatform(platform, cmd) {
  if (!PLATFORMS.includes(platform)) {
    throw new HarvestError(EXIT.ERROR, `不支持的平台: ${platform ?? '(缺失)'}（可选 ${PLATFORMS.join(' / ')}，用法: harvest ${cmd} <platform>）`)
  }
}

/** 把二维码内容渲染成终端字符画 + PNG 文件 */
async function renderQr(platform, content) {
  const terminalQr = await QRCode.toString(content, { type: 'terminal', small: true })
  const pngPath = path.join(os.tmpdir(), `harvest-qr-${platform}-${process.pid}.png`)
  const png = await QRCode.toBuffer(content, { type: 'png', width: 480, margin: 2 })
  fs.writeFileSync(pngPath, png)
  return { terminalQr, pngPath }
}

function openFile(file) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', file], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    } else if (process.platform === 'darwin') {
      spawn('open', [file], { detached: true, stdio: 'ignore' }).unref()
    } else {
      spawn('xdg-open', [file], { detached: true, stdio: 'ignore' }).unref()
    }
  } catch { /* 打开失败不影响扫码 */ }
}

/** challenge 里带 sendCode 函数，不能直接进 JSON；只保留可展示字段 */
function sanitizeChallenge(challenge, platform) {
  if (!challenge || typeof challenge !== 'object') return null
  if (challenge.kind === 'sms') {
    return {
      kind: 'sms',
      maskedMobile: challenge.maskedMobile || '',
      availableWays: challenge.availableWays || [],
      instructions: `抖音需要短信二次验证：验证码会发送到手机 ${challenge.maskedMobile || '（绑定手机号）'}，请用户把 6 位验证码发回来，然后运行: harvest login answer ${platform} --code <6位验证码> --json`,
    }
  }
  if (challenge.kind === 'captcha') {
    return {
      kind: 'captcha',
      imageUrl: challenge.imageUrl || null,
      instructions: `小红书触发安全验证：请用户在浏览器/App 完成验证（可把 imageUrl 发给用户），完成后运行: harvest login answer ${platform} --json`,
    }
  }
  return { kind: challenge.kind || 'unknown', instructions: `需要在官方 App/页面完成二次验证后运行: harvest login answer ${platform} --json` }
}

function extractCredentialCookie(state) {
  const cookie = state?.credential?.cookie
  return typeof cookie === 'string' && cookie ? cookie : ''
}

/** 调 amagi SmsChallenge.sendCode()（真正触发 /passport/web/send_code/），归一化返回值 */
export async function sendSmsCode(challenge) {
  let r
  try {
    r = await challenge.sendCode()
  } catch (err) {
    return { ok: false, error: { kind: 'unknown', code: 'SMS_SEND_FAILED', message: err?.message ?? String(err) } }
  }
  if (r?.ok) return { ok: true, retryAfterSec: Number.isFinite(r.retryAfterSec) ? r.retryAfterSec : null }
  const err = r?.error ?? {}
  return {
    ok: false,
    error: { kind: err.kind ?? 'unknown', code: err.code ?? 'SMS_SEND_FAILED', message: err.message || '发送短信验证码失败' },
  }
}

/** 只在会话尚未发过短信时调用 sendCode；成功后把标记写进 meta，随 pending 落盘 */
async function ensureSmsSent(meta, state) {
  const challenge = state?.challenge
  if (state?.phase !== 'challenge' || challenge?.kind !== 'sms') return null
  if (meta.smsSent) return { attempted: false, sent: true, alreadySent: true, retryAfterSec: meta.smsRetryAfterSec ?? null }
  const r = await sendSmsCode(challenge)
  if (!r.ok) return { attempted: true, sent: false, error: r.error }
  meta.smsSent = true
  meta.smsRetryAfterSec = r.retryAfterSec
  meta.smsSentAt = Date.now()
  return { attempted: true, sent: true, retryAfterSec: r.retryAfterSec }
}

function smsPayload(platform, r) {
  if (!r?.sent) return null
  const out = { sent: true, resendCommand: `harvest login answer ${platform} --resend --json` }
  if (r.alreadySent) out.alreadySent = true
  if (r.resent) out.resent = true
  if (r.retryAfterSec != null) out.retryAfterSec = r.retryAfterSec
  return out
}

/** 成功后：写 cookies.json + 清理会话 + 默认真实登录态 live 校验 */
export async function finalizeLogin(platform, cookie, { noLive = false } = {}) {
  if (!cookie) throw new HarvestError(EXIT.AUTH, `${platform} 登录成功但未拿到 cookie`)
  const file = writeCookies({ [platform]: cookie })
  clearLoginPending(platform)
  const fields = validateCookieFields(platform, cookie)
  let live = null
  if (!noLive) live = await checkCookieLive(platform, cookie)
  // 字段告警只在人工粘贴的 cookie set 里提示：扫码凭证来自平台本身，live 校验通过即为登录态。
  const warnings = []
  const ok = noLive || Boolean(live?.ok)
  return {
    ok,
    platform,
    phase: 'success',
    saved: true,
    exitCode: ok ? EXIT.OK : EXIT.AUTH,
    configPath: file,
    fields,
    live,
    warnings,
    next: ok
      ? { note: noLive ? 'cookie 已保存（未做 live 校验），可以重试之前的 probe / fetch 命令' : 'cookie 已保存并通过登录态校验，可以重试之前的 probe / fetch 命令' }
      : {
          note: `cookie 已保存但登录态校验未通过: ${[live?.kind, live?.message].filter(Boolean).join(' ') || '未知原因'}；建议重新扫码或改用 harvest cookie set ${platform}`,
          command: `harvest login ${platform}`,
        },
  }
}

/** 第一步：取二维码，落盘会话（amagi session blob 含会话 cookie/token，按 0600 暂存，结束清理） */
export async function startLogin(platform, flags = {}) {
  assertPlatform(platform, 'login')
  const existing = loadCookies({ kkkConfig: flags.kkkConfig })
  const client = makeAmagiClient(existing)
  const session = client[platform].login.qrcode()
  let started
  try {
    started = await session.start()
  } catch (err) {
    throw new HarvestError(EXIT.AUTH, `${platform} 获取登录二维码失败: ${err?.message ?? err}（检查网络/HARVEST_PROXY，或改用 harvest cookie set ${platform}）`)
  }
  if (!started?.ok) {
    const err = started?.error ?? {}
    const kind = err.kind ?? 'unknown'
    const msg = err.message || '获取二维码失败'
    const code = kind === 'risk' || kind === 'captcha' ? EXIT.RISK : EXIT.AUTH
    throw new HarvestError(code, `${platform} 获取登录二维码失败: ${msg}（检查网络/HARVEST_PROXY，或改用 harvest cookie set ${platform}）`)
  }
  const qr = started.state.qrcode
  const { terminalQr, pngPath } = await renderQr(platform, qr.content)
  const expiresAt = qr.expiresAt ?? Date.now() + (qr.expiresInSec || 120) * 1000
  const blob = session.serialize()
  saveLoginPending(platform, {
    platform,
    blob,
    pngPath,
    qrContent: qr.content,
    expiresAt,
    createdAt: Date.now(),
  })
  if (flags.open) openFile(pngPath)
  const expiresInSec = Math.max(0, Math.round((expiresAt - Date.now()) / 1000))
  return {
    ok: true,
    platform,
    phase: 'pending',
    qr: { content: qr.content, expiresInSec, expiresAt: new Date(expiresAt).toISOString() },
    pngPath,
    terminalQr,
    next: {
      command: `harvest login poll ${platform} --json`,
      note: `把二维码展示给用户（${PLATFORM_LABEL[platform]} App 扫码并确认；有效期约 ${expiresInSec} 秒），之后运行 poll 查看状态`,
    },
  }
}

function updatePending(meta, blob) {
  saveLoginPending(meta.platform, { ...meta, blob })
}

/** 处理一次会话状态（poll / answer 共用）；返回输出对象，并负责清理已结束会话 */
async function handleState(meta, session, state, flags) {
  const platform = meta.platform
  const phase = state?.phase ?? 'failed'
  if (phase === 'success') {
    const cookie = extractCredentialCookie(state)
    const out = await finalizeLogin(platform, cookie, { noLive: flags.noLive })
    return out
  }
  if (phase === 'pending' || phase === 'scanned') {
    if (phase === 'scanned') meta.engaged = true
    updatePending(meta, session.serialize())
    const expiresInSec = Math.max(0, Math.round((meta.expiresAt - Date.now()) / 1000))
    return {
      ok: true,
      platform,
      phase,
      qr: { content: meta.qrContent, expiresInSec, expiresAt: new Date(meta.expiresAt).toISOString() },
      pngPath: meta.pngPath,
      next: {
        command: `harvest login poll ${platform} --json`,
        note: phase === 'scanned' ? '已扫码，请在手机上确认授权后再次 poll' : '尚未扫码：展示二维码给用户，扫码确认后再次 poll',
      },
    }
  }
  if (phase === 'challenge') {
    meta.engaged = true
    const challenge = sanitizeChallenge(state.challenge, platform)
    const isSms = state.challenge?.kind === 'sms'
    let sms = null
    if (isSms) {
      const sent = await ensureSmsSent(meta, state)
      updatePending(meta, session.serialize())
      if (sent && sent.attempted && !sent.sent) {
        return {
          ok: false,
          platform,
          phase: 'challenge',
          challenge,
          error: sent.error,
          exitCode: sent.error?.kind === 'risk' ? EXIT.RISK : EXIT.ERROR,
          next: {
            command: `harvest login poll ${platform} --json`,
            note: `发送短信验证码失败: ${sent.error?.message ?? '未知原因'}；确认后可重新 poll 再试，或改用其他验证方式`,
          },
        }
      }
      sms = smsPayload(platform, sent)
      if (sms && challenge) {
        challenge.instructions = `6 位短信验证码已发送到手机 ${challenge.maskedMobile || '（绑定手机号）'}，请把验证码发回来，然后运行: harvest login answer ${platform} --code <6位验证码> --json`
      }
    } else {
      updatePending(meta, session.serialize())
    }
    return {
      ok: true,
      platform,
      phase: 'challenge',
      challenge,
      ...(sms ? { sms } : {}),
      next: {
        command: isSms ? `harvest login answer ${platform} --code <6位验证码> --json` : `harvest login answer ${platform} --json`,
        note: challenge?.instructions || '需要完成二次验证',
      },
    }
  }
  // expired / rejected / risk / failed
  clearLoginPending(platform)
  const err = state?.error ?? {}
  const message = phase === 'expired' ? (meta.engaged ? '登录会话已过期，请重新运行 harvest login start' : '二维码已过期，请重新运行 harvest login start') : phase === 'rejected' ? '用户在手机上拒绝了登录' : phase === 'risk' ? `平台风控: ${state?.reason || err.message || '需人工验证'}` : err.message || '登录失败'
  const ok = false
  const code = phase === 'risk' ? EXIT.RISK : EXIT.AUTH
  return {
    ok,
    platform,
    phase,
    error: { kind: err.kind ?? phase, code: err.code ?? '', message },
    exitCode: code,
    next: { command: `harvest login start ${platform} --json`, note: '重新取码；若持续风控，先在浏览器完成验证再试，或改用 harvest cookie set' },
  }
}

/** 扫码前二维码过期：清掉旧会话并自动重新取码，返回带 refreshed 的新 pending */
async function restartExpiredQr(platform, flags) {
  clearLoginPending(platform)
  const fresh = await startLogin(platform, flags)
  return {
    ...fresh,
    refreshed: true,
    next: { ...fresh.next, note: `原二维码已过期，已自动重新取码。${fresh.next.note}` },
  }
}

/** 第二步：查询一次状态（JSON 用，幂等可重复调用） */
export async function pollLogin(platform, flags = {}) {
  assertPlatform(platform, 'login')
  const meta = loadLoginPending(platform)
  if (!meta) throw new HarvestError(EXIT.ERROR, `没有进行中的 ${platform} 登录会话，先运行: harvest login start ${platform} --json`)
  // 还没扫过码（未 engaged）且二维码 TTL 已过：自动换一张新码返回
  if (!meta.engaged && Date.now() > meta.expiresAt + 5000) return restartExpiredQr(platform, flags)
  let client
  let session
  try {
    client = makeAmagiClient(loadCookies({ kkkConfig: flags.kkkConfig }))
    session = client[platform].login.resume(meta.blob)
  } catch (err) {
    clearLoginPending(platform)
    throw new HarvestError(EXIT.ERROR, `恢复 ${platform} 登录会话失败: ${err?.message ?? err}，请重新运行 harvest login start ${platform}`)
  }
  let result
  try {
    result = await session.next()
  } catch (err) {
    clearLoginPending(platform)
    throw new HarvestError(EXIT.DOWNLOAD, `${platform} 查询登录状态网络失败: ${err?.message ?? err}（检查网络/HARVEST_PROXY 后重试 poll，二维码过期需重新 start）`)
  }
  if (!result?.ok) {
    clearLoginPending(platform)
    const err = result?.error ?? {}
    const kind = err.kind ?? 'unknown'
    const code = kind === 'risk' ? EXIT.RISK : EXIT.AUTH
    return {
      ok: false,
      platform,
      phase: 'failed',
      error: { kind, code: err.code ?? '', message: err.message || '查询登录状态失败' },
      exitCode: code,
      next: { command: `harvest login start ${platform} --json`, note: '重新取码' },
    }
  }
  // 服务端先报 expired（本地时钟还没到）：未扫码时同样自动换码
  if (result.state?.phase === 'expired' && !meta.engaged) return restartExpiredQr(platform, flags)
  return handleState(meta, session, result.state, flags)
}

/** 第三步（仅抖音短信 2FA / 小红书安全验证）：应答挑战后立刻再查一次；--resend 重发短信 */
export async function answerLogin(platform, { code, resend = false } = {}, flags = {}, deps = {}) {
  assertPlatform(platform, 'login')
  const meta = loadLoginPending(platform)
  if (!meta) throw new HarvestError(EXIT.ERROR, `没有进行中的 ${platform} 登录会话，先运行: harvest login start ${platform} --json`)
  const makeClient = deps.makeAmagiClient ?? makeAmagiClient
  const client = makeClient(loadCookies({ kkkConfig: flags.kkkConfig }))
  const session = client[platform].login.resume(meta.blob)
  // amagi 补丁：resume 出来的会话 started=true，首次 next() 直接 poll 原 token（不再重新取码）
  const pre = await session.next()
  if (!pre?.ok) {
    clearLoginPending(platform)
    const err = pre?.error ?? {}
    return {
      ok: false,
      platform,
      phase: 'failed',
      error: { kind: err.kind ?? 'unknown', code: err.code ?? '', message: err.message || '恢复挑战失败' },
      exitCode: err.kind === 'risk' ? EXIT.RISK : EXIT.AUTH,
      next: { command: `harvest login start ${platform} --json`, note: '重新取码' },
    }
  }
  if (pre.state?.phase === 'success') return handleState(meta, session, pre.state, flags)
  if (pre.state?.phase !== 'challenge') {
    return handleState(meta, session, pre.state, flags)
  }
  meta.engaged = true
  const kind = pre.state.challenge?.kind
  if (resend) {
    if (kind !== 'sms') {
      updatePending(meta, session.serialize())
      return {
        ok: false,
        platform,
        phase: 'challenge',
        error: { kind: 'validation', code: 'PARAM_INVALID', message: `当前 ${platform} 登录会话不需要短信验证码，--resend 仅用于抖音短信验证` },
        exitCode: EXIT.ERROR,
        next: { note: '按当前 challenge 的下一步操作' },
      }
    }
    const sent = await sendSmsCode(pre.state.challenge)
    if (!sent.ok) {
      updatePending(meta, session.serialize())
      return {
        ok: false,
        platform,
        phase: 'challenge',
        error: sent.error,
        exitCode: sent.error?.kind === 'risk' ? EXIT.RISK : EXIT.ERROR,
        next: { command: `harvest login answer ${platform} --resend --json`, note: `重发短信验证码失败: ${sent.error?.message ?? '未知原因'}` },
      }
    }
    meta.smsSent = true
    meta.smsRetryAfterSec = sent.retryAfterSec
    meta.smsSentAt = Date.now()
    updatePending(meta, session.serialize())
    return {
      ok: true,
      platform,
      phase: 'challenge',
      challenge: sanitizeChallenge(pre.state.challenge, platform),
      sms: smsPayload(platform, { sent: true, retryAfterSec: sent.retryAfterSec, resent: true }),
      next: {
        command: `harvest login answer ${platform} --code <6位验证码> --json`,
        note: '短信验证码已重新发送，请用户把手机收到的 6 位验证码发回来',
      },
    }
  }
  if (kind === 'sms') {
    // 兼容 0.2.0 生成的旧 pending（没发过码）：首次 answer 时也确保发码；已发过则不重复发
    const sent = await ensureSmsSent(meta, pre.state)
    updatePending(meta, session.serialize())
    if (sent && sent.attempted && !sent.sent) {
      return {
        ok: false,
        platform,
        phase: 'challenge',
        error: sent.error,
        exitCode: sent.error?.kind === 'risk' ? EXIT.RISK : EXIT.ERROR,
        next: { command: `harvest login answer ${platform} --resend --json`, note: `发送短信验证码失败: ${sent.error?.message ?? '未知原因'}` },
      }
    }
    if (!/^\d{4,8}$/.test(String(code ?? '').trim())) {
      return {
        ok: false,
        platform,
        phase: 'challenge',
        error: { kind: 'validation', code: 'PARAM_INVALID', message: '需要 --code <短信验证码>' },
        exitCode: EXIT.ERROR,
        next: { command: `harvest login answer ${platform} --code <6位验证码> --json`, note: '让用户提供手机收到的验证码' },
      }
    }
  }
  try {
    const answered = await session.answer(kind === 'sms' ? { code: String(code).trim() } : {})
    // 引擎 answer 失败时返回 undefined（内部已置 failed），随后 next() 会拿到 failed 状态
    void answered
  } catch (err) {
    clearLoginPending(platform)
    throw new HarvestError(EXIT.AUTH, `${platform} 提交验证失败: ${err?.message ?? err}，请重新运行 harvest login start ${platform}`)
  }
  const after = await session.next()
  if (!after?.ok) {
    clearLoginPending(platform)
    const err = after?.error ?? {}
    return {
      ok: false,
      platform,
      phase: 'failed',
      error: { kind: err.kind ?? 'unknown', code: err.code ?? '', message: err.message || '验证失败' },
      exitCode: err.kind === 'risk' ? EXIT.RISK : EXIT.AUTH,
      next: { command: `harvest login start ${platform} --json`, note: '验证码错误或验证失败，重新取码再试' },
    }
  }
  if (after.state?.phase === 'failed' && after.state.error?.kind === 'validation' && after.state.error?.retryable) {
    // 验证码错误：引擎把会话标 failed，但 verify 上下文仍在 blob 里；保留 pending 让用户重试
    updatePending(meta, session.serialize())
    return {
      ok: false,
      platform,
      phase: 'challenge',
      challenge: sanitizeChallenge(pre.state.challenge, platform),
      error: { kind: 'validation', code: after.state.error.code ?? 'PARAM_INVALID', message: after.state.error.message || '验证码错误，请重新输入' },
      exitCode: EXIT.ERROR,
      next: {
        command: `harvest login answer ${platform} --code <6位验证码> --json`,
        note: '验证码错误，保留会话：请重新输入手机收到的验证码；没收到可用 --resend 重发',
      },
    }
  }
  return handleState(meta, session, after.state, flags)
}

/** 阻塞式向导（人在终端直接跑 harvest login <platform>）：自动轮询 + 交互输入验证码 */
export async function watchLogin(platform, flags = {}, deps = {}) {
  assertPlatform(platform, 'login')
  const existing = loadCookies({ kkkConfig: flags.kkkConfig })
  const makeClient = deps.makeAmagiClient ?? makeAmagiClient
  const client = makeClient(existing)
  const session = client[platform].login.qrcode()
  const ac = new AbortController()
  const onSigint = () => ac.abort()
  process.once('SIGINT', onSigint)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  let pngPath = null
  let saved = null
  let smsSent = false
  try {
    const result = await session.watch({
      signal: ac.signal,
      onQrcode: async (qr) => {
        const rendered = await renderQr(platform, qr.content)
        pngPath = rendered.pngPath
        log(rendered.terminalQr)
        log(`请用${PLATFORM_LABEL[platform]} App 扫码并确认（有效期约 ${qr.expiresInSec ?? Math.round((qr.expiresAt - Date.now()) / 1000)} 秒）`)
        log(`二维码图片: ${rendered.pngPath}`)
        if (!flags.noOpen) openFile(rendered.pngPath)
      },
      onScanned: async () => log('已扫码，请在手机上确认授权...'),
      onState: async (state) => {
        if (state?.phase === 'pending') return
        if (state?.phase === 'challenge') return
      },
      onChallenge: async (challenge) => {
        if (challenge?.kind === 'sms') {
          if (!smsSent) {
            const sent = await sendSmsCode(challenge)
            if (!sent.ok) {
              throw new HarvestError(
                EXIT.AUTH,
                `抖音短信验证码发送失败: ${sent.error?.message ?? '未知原因'}；请稍后重新运行 harvest login ${platform}，或改用 harvest cookie set ${platform}`,
              )
            }
            smsSent = true
            log(`6 位短信验证码已发送到手机 ${challenge.maskedMobile || ''}${sent.retryAfterSec ? `（${sent.retryAfterSec} 秒后可重发）` : ''}`)
          } else {
            log('验证码未通过，请重新输入手机收到的验证码')
          }
          for (;;) {
            const ans = (await rl.question('请输入验证码（没收到输入 r 重发）: ')).trim()
            if (ans.toLowerCase() === 'r') {
              const resent = await sendSmsCode(challenge)
              if (!resent.ok) {
                log(`重发短信失败: ${resent.error?.message ?? '未知原因'}`)
                continue
              }
              log(`已重新发送短信验证码${resent.retryAfterSec ? `（${resent.retryAfterSec} 秒后可重发）` : ''}`)
              continue
            }
            if (!/^\d{4,8}$/.test(ans)) {
              log('请输入手机收到的数字验证码（没收到输入 r 重发）')
              continue
            }
            return { code: ans }
          }
        }
        if (challenge?.kind === 'captcha') {
          if (challenge.imageUrl) log(`安全验证链接/图片: ${challenge.imageUrl}`)
          await rl.question('请在浏览器/App 完成安全验证，完成后按回车继续...')
          return {}
        }
        await rl.question('请在官方 App/页面完成二次验证，完成后按回车继续...')
        return {}
      },
      onSuccess: async (credential) => {
        saved = await finalizeLogin(platform, credential?.cookie ?? '', { noLive: flags.noLive })
        for (const w of saved.warnings) log(`  警告: ${w}`)
        if (saved.ok) log(`登录成功！cookie 已保存到 ${saved.configPath}`)
        else {
          log(`cookie 已保存到 ${saved.configPath}，但登录态校验未通过`)
          if (saved.live && !saved.live.ok) log(`  live 校验失败: ${saved.live.kind} ${saved.live.message}`)
        }
      },
      onError: async (err, state) => {
        if (state?.phase === 'expired') log('二维码已过期，请重新运行 harvest login ' + platform)
        else if (state?.phase === 'rejected') log('你在手机上拒绝了登录')
        else if (state?.phase === 'risk') log(`平台风控: ${state.reason || err?.message || ''}`)
        else log(`登录失败: ${err?.message || state?.phase || '未知错误'}`)
      },
    })
    if (!result?.ok && !saved) {
      if (!saved) {
        const code = result?.error?.kind === 'risk' ? EXIT.RISK : EXIT.AUTH
        throw new HarvestError(code, `${platform} 登录未完成: ${result?.error?.message ?? '会话已结束'}`)
      }
    }
    return saved ?? { ok: true, platform, phase: 'success', saved: true }
  } finally {
    rl.close()
    process.removeListener('SIGINT', onSigint)
    if (pngPath) fs.rmSync(pngPath, { force: true })
    clearLoginPending(platform)
  }
}

/** 粘贴回填（L2 兜底）：清理 → 校验关键字段 → 真实登录态 live 校验 → 通过才写 cookies.json */
export async function cookieSet(platform, rawCookie, flags = {}) {
  assertPlatform(platform, 'cookie')
  const cookie = normalizeCookieInput(rawCookie)
  if (!cookie) throw new HarvestError(EXIT.ERROR, `cookie 为空：用 --stdin 或 --from-file <路径> 传入整条 Cookie（不要带 Cookie: 前缀）`)
  if (!cookie.includes('=')) throw new HarvestError(EXIT.ERROR, 'cookie 格式不像 Key=Value; Key2=Value2，请复制浏览器请求头里的整条 Cookie')
  const fields = validateCookieFields(platform, cookie)
  const warnings = []
  if (!fields.hasRequired) warnings.push(`缺少关键字段 ${fields.missingRequired.join(', ')}：这条 cookie 可能不是登录态（或复制的是错误站点），很可能无法解析`)
  if (fields.missingRecommended.length) warnings.push(`缺少推荐字段 ${fields.missingRecommended.join(', ')}：更容易触发风控，建议整条复制最稳`)
  let live = null
  if (!flags.noLive) {
    live = await checkCookieLive(platform, cookie)
    if (!live.ok) {
      return {
        ok: false,
        platform,
        saved: false,
        configPath: configPath(),
        fields,
        warnings,
        live,
        exitCode: EXIT.AUTH,
        next: {
          note: `cookie 未保存：登录态校验未通过（${[live.kind, live.message].filter(Boolean).join(' ') || '未知原因'}）。请确认已在浏览器登录该平台且 cookie 未过期，或改用 harvest login ${platform} 扫码；确实要原样保存可加 --no-live`,
          command: `harvest login ${platform}`,
        },
      }
    }
  }
  const file = writeCookies({ [platform]: cookie })
  return {
    ok: true,
    platform,
    saved: true,
    configPath: file,
    fields,
    warnings,
    live,
    exitCode: EXIT.OK,
    next: {
      note: flags.noLive
        ? 'cookie 已保存（未做 live 校验），可以重试之前的 probe / fetch 命令'
        : 'cookie 已保存并通过登录态校验，可以重试之前的 probe / fetch 命令',
    },
  }
}
