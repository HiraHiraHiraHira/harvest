#!/usr/bin/env node
import fs from 'node:fs'
import readline from 'node:readline/promises'
import { EXIT, HarvestError } from './errors.mjs'
import { configFileInfo, detectKkkConfig, loadCookies, nextActionFor, PLATFORMS, requestConfig } from './config.mjs'
import { checkCookieLive } from './client.mjs'
import { fetch as runFetch, probe as runProbe } from './core.mjs'
import { answerLogin, cookieSet, PLATFORM_LABEL, pollLogin, startLogin, watchLogin } from './login.mjs'
import { humanFetch, humanProbe, log, printJson } from './out.mjs'

const VERSION = '0.3.0'

const HELP = `harvest ${VERSION} — 抖音 / B站 / 小红书 解析与下载

用法:
  harvest probe <链接或分享文本> [选项]
  harvest fetch <链接或分享文本> --out <目录> [选项]
  harvest doctor [--live] [--json]
  harvest login <platform>                阻塞式扫码向导（人在终端直接跑，最省事）
  harvest login start <platform> --json   两阶段扫码（agent 用）：取二维码，输出 pngPath + terminalQr
  harvest login poll <platform> --json    查询扫码状态；成功后自动写入 cookies.json 并 live 自检
  harvest login answer <platform> [--code <6位验证码>] [--resend] --json
                                          抖音短信 2FA / 小红书安全验证；--resend 重发短信验证码
  harvest cookie set <platform> --stdin | --from-file <路径> [--no-live] [--json]
                                          粘贴整条 Cookie 导入：自动建文件/校验字段/写权限/live 自检

  platform: douyin | bilibili | xiaohongshu

probe 选项:
  --json                 输出 JSON（agent 默认用这个）
  --comments <N>         同时抓 N 条评论
  --replies <N>          每条评论抓 N 条二级评论（配合 --comments）
  --page <N>             B站第 N P（默认 1）
  --quality <q>          B站清晰度 360p|480p|720p|1080p|1080p+|4k（默认 720p）
  --kkk-config <路径>    从 kkk 插件的 config.json 读取 cookie

fetch 选项:
  --out <目录>           输出目录（必填）
  --images-only          只下正文图片
  --video-only           只下视频
  --image-index <i,i>    只下指定序号的正文图（对应 probe 里的 index）
  --comment-images       下载评论区图片（需 --comments 或自动抓 20 条）
  --comment-index <i>    只取第 i 条评论的图
  --comment-image-index <j>  只取该评论的第 j 张图
  --live-photo           实况图同时下动态视频
  --no-gif               X 的 GIF 不转真 gif，保留原始 mp4（默认会转）
  --dry-run              只探测大小，不落盘

login / cookie 选项:
  --no-live              成功后跳过 live 校验（离线环境/测试用）
  --open                 取码后自动打开二维码 PNG
  --no-open              阻塞向导不自动打开图片
  --stdin                从标准输入读取 cookie（推荐，避免进 shell 历史/聊天记录）
  --from-file <路径>      从文件读取 cookie
  --resend               抖音短信 2FA 重发验证码（配合 login answer）

环境变量:
  HARVEST_DOUYIN_COOKIE / HARVEST_BILIBILI_COOKIE / HARVEST_XIAOHONGSHU_COOKIE
  HARVEST_CONFIG         指定 cookies.json 路径（默认 ~/.config/harvest/cookies.json）
  HARVEST_PROXY          代理，如 http://127.0.0.1:7890

退出码: 0 成功 / 1 通用错误 / 2 cookie 失效或缺失 / 3 触发风控 / 4 不支持或作品不存在 / 5 下载失败
`

const BOOL_FLAGS = new Set([
  'json',
  'imagesOnly',
  'videoOnly',
  'commentImages',
  'livePhoto',
  'dryRun',
  'live',
  'help',
  'version',
  'noLive',
  'noOpen',
  'open',
  'stdin',
  'resend',
])
const NUM_FLAGS = new Set(['comments', 'replies', 'page', 'commentIndex', 'commentImageIndex'])

function parseArgs(argv) {
  const flags = {}
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      // --images-only → imagesOnly，与内部选项名保持一致
      const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      if (BOOL_FLAGS.has(key)) {
        flags[key] = true
      } else {
        const val = argv[++i]
        if (val === undefined) throw new HarvestError(EXIT.ERROR, `选项 --${a.slice(2)} 需要一个值`)
        if (NUM_FLAGS.has(key)) {
          const n = Number(val)
          if (!Number.isFinite(n)) throw new HarvestError(EXIT.ERROR, `选项 --${a.slice(2)} 需要数字`)
          flags[key] = n
        } else {
          flags[key] = val
        }
      }
    } else positional.push(a)
  }
  return { flags, positional }
}

async function cmdDoctor(flags) {
  const info = configFileInfo()
  const cookies = loadCookies({ kkkConfig: flags.kkkConfig })
  const nodeMajor = Number(process.versions.node.split('.')[0])
  const kkk = flags.kkkConfig ? null : detectKkkConfig()
  const report = {
    ok: true,
    version: VERSION,
    node: process.versions.node,
    nodeOk: nodeMajor >= 18,
    config: info,
    proxy: requestConfig().proxy ?? null,
    kkk,
    cookies: {},
    nextActions: {},
  }
  for (const p of PLATFORMS) {
    const cookie = cookies[p]
    report.cookies[p] = cookie
      ? { present: true, length: cookie.length, preview: `${cookie.slice(0, 12)}...` }
      : { present: false, next: nextActionFor(p) }
    if (!cookie) report.nextActions[p] = nextActionFor(p)
  }
  if (!report.nodeOk) {
    report.ok = false
    report.warning = `Node.js ${process.versions.node} 太旧，需要 >=18`
  } else if (!PLATFORMS.some((p) => report.cookies[p].present)) {
    report.ok = false
    report.warning = '一个平台的 cookie 都没有配置'
  }
  if (flags.live) {
    for (const p of PLATFORMS) {
      if (!cookies[p]) continue
      try {
        const live = await checkCookieLive(p, cookies[p])
        if (live.ok) {
          report.cookies[p].live = 'ok'
        } else {
          report.cookies[p].live = `fail: ${live.kind ?? ''} ${live.message ?? ''}`.trim()
          report.cookies[p].next = nextActionFor(p)
          report.nextActions[p] = nextActionFor(p)
          report.ok = false
        }
      } catch (err) {
        report.cookies[p].live = `fail: ${err.message}`
        report.cookies[p].next = nextActionFor(p)
        report.nextActions[p] = nextActionFor(p)
        report.ok = false
      }
    }
  }
  if (flags.json) {
    printJson(report)
  } else {
    log(`harvest ${report.version}  node ${report.node}`)
    if (!report.nodeOk) log(`警告: Node.js ${report.node} 太旧，需要 >=18`)
    log(`配置文件: ${info.exists ? info.path : `${info.path} (不存在)`}${info.exists ? ` 权限 ${info.mode}` : ''}`)
    for (const p of PLATFORMS) {
      const c = report.cookies[p]
      if (c.present) {
        log(`  ${p.padEnd(12)} 已配置 (长度 ${c.length})${c.live ? ` live=${c.live}` : ''}`)
        if (c.next) log(`               下一步: ${c.next}`)
      } else {
        log(`  ${p.padEnd(12)} 未配置 → ${c.next}`)
      }
    }
    if (kkk) log(`提示: 检测到本机 kkk 配置（含 ${kkk.platforms.join(' / ')}），可加 --kkk-config "${kkk.path}" 临时借用，无需另配 cookie`)
    if (report.warning) log(`警告: ${report.warning}`)
  }
  if (!report.ok) process.exitCode = EXIT.AUTH
}

function printLoginResult(result) {
  const label = PLATFORM_LABEL[result.platform] ?? result.platform
  if (result.phase === 'pending' || result.phase === 'scanned') {
    if (result.terminalQr) log(result.terminalQr)
    log(`[${label}] ${result.phase === 'scanned' ? '已扫码，请在手机上确认授权' : '等待扫码'}（约 ${result.qr?.expiresInSec ?? '?'} 秒内有效）`)
    if (result.pngPath) log(`二维码图片: ${result.pngPath}`)
    if (result.next) log(`下一步: ${result.next.command ? `${result.next.command} — ` : ''}${result.next.note ?? ''}`.trim())
    return
  }
  if (result.phase === 'challenge') {
    log(`[${label}] 需要二次验证: ${result.challenge?.instructions ?? result.next?.note ?? ''}`)
    if (result.challenge?.imageUrl) log(`验证地址: ${result.challenge.imageUrl}`)
    if (result.sms?.sent) log(`短信验证码已发送${result.sms.retryAfterSec ? `（${result.sms.retryAfterSec} 秒内可重发）` : ''}`)
    if (result.error?.message) log(`错误: ${result.error.message}`)
    if (result.next?.command) log(`下一步: ${result.next.command}`)
    return
  }
  if (result.phase === 'success') {
    log(
      result.ok === false
        ? `[${label}] cookie 已保存到 ${result.configPath}，但登录态校验未通过`
        : `[${label}] 登录成功，cookie 已保存到 ${result.configPath}`,
    )
    if (result.live) log(`  live 校验: ${result.live.ok ? 'ok' : `失败 ${result.live.kind ?? ''} ${result.live.message ?? ''}`}`.trim())
    for (const w of result.warnings ?? []) log(`  警告: ${w}`)
    if (result.next?.note) log(`下一步: ${result.next.note}`)
    return
  }
  log(`[${label}] ${result.phase}: ${result.error?.message ?? result.error?.kind ?? '失败'}`)
  if (result.next?.note) log(`下一步: ${result.next.command ? `${result.next.command} — ` : ''}${result.next.note}`)
}

function printCookieSetResult(result) {
  const label = PLATFORM_LABEL[result.platform] ?? result.platform
  if (result.ok) log(`[${label}] cookie 已保存到 ${result.configPath}${result.live ? '（登录态校验通过）' : '（未做 live 校验）'}`)
  else log(`[${label}] cookie 未保存：登录态校验未通过${result.live?.message ? `（${result.live.message}）` : ''}`)
  for (const w of result.warnings ?? []) log(`  警告: ${w}`)
  if (result.next?.note) log(`下一步: ${result.next.note}`)
}

async function readStdinAll() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}

async function cmdCookie(flags, positional) {
  const sub = positional[1]
  const platform = positional[2]
  if (sub !== 'set') throw new HarvestError(EXIT.ERROR, `未知 cookie 子命令: ${sub ?? '(缺失)'}（用法: harvest cookie set <platform> --stdin | --from-file <路径>）`)
  let raw = ''
  if (flags.fromFile) {
    raw = fs.readFileSync(flags.fromFile, 'utf8')
  } else if (flags.stdin || !process.stdin.isTTY) {
    raw = await readStdinAll()
  } else {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
    raw = await rl.question('粘贴整条 Cookie（输入不可隐藏，建议改用 --stdin 管道传入）> ')
    rl.close()
  }
  const result = await cookieSet(platform, raw, flags)
  if (flags.json) printJson(result)
  else printCookieSetResult(result)
  if (!result.ok) process.exitCode = result.exitCode ?? EXIT.AUTH
}

async function cmdLogin(flags, positional) {
  const rawArgs = positional.slice(1)
  let sub = rawArgs[0]
  let platform
  if (sub === 'start' || sub === 'poll' || sub === 'answer' || sub === 'watch') {
    platform = rawArgs[1]
    if (sub === 'watch') sub = 'interactive'
  } else if (PLATFORMS.includes(sub)) {
    // harvest login <platform> → 阻塞向导
    platform = sub
    sub = 'interactive'
  } else {
    throw new HarvestError(EXIT.ERROR, `未知 login 用法: ${rawArgs.join(' ') || '(缺失)'}（可选: harvest login <platform> | start <platform> | poll <platform> | answer <platform> --code <验证码>，platform: ${PLATFORMS.join(' / ')}）`)
  }
  if (sub === 'interactive') {
    // 阻塞向导给人直接看：stdout/stderr 都是终端文本
    const result = await watchLogin(platform, flags)
    if (flags.json) printJson(result)
    if (result?.ok === false) process.exitCode = result.exitCode ?? EXIT.AUTH
    return
  }
  const result =
    sub === 'start'
      ? await startLogin(platform, flags)
      : sub === 'poll'
        ? await pollLogin(platform, flags)
        : await answerLogin(platform, { code: flags.code, resend: flags.resend === true }, flags)
  if (flags.json) printJson(result)
  else printLoginResult(result)
  if (!result.ok) process.exitCode = result.exitCode ?? EXIT.AUTH
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2))
  if (flags.version) {
    log(VERSION)
    return
  }
  if (flags.help || positional.length === 0) {
    log(HELP)
    return
  }
  const cmd = positional[0]
  if (cmd === 'doctor') return cmdDoctor(flags)
  if (cmd === 'login') return cmdLogin(flags, positional)
  if (cmd === 'cookie') return cmdCookie(flags, positional)
  if (cmd === 'probe' || cmd === 'fetch') {
    const input = positional.slice(1).join(' ')
    if (!input) throw new HarvestError(EXIT.ERROR, `${cmd} 需要一个链接`)
    const cookies = loadCookies({ kkkConfig: flags.kkkConfig })
    const opts = {
      comments: flags.comments ?? 0,
      replies: flags.replies ?? 0,
      page: flags.page,
      quality: flags.quality,
    }
    if (cmd === 'probe') {
      const { data } = await runProbe(input, opts, cookies)
      if (flags.json) printJson({ ok: true, ...data })
      else log(humanProbe(data))
      return
    }
    const outDir = flags.out
    if (!outDir) throw new HarvestError(EXIT.ERROR, 'fetch 需要 --out <目录>')
    const result = await runFetch(input, { ...opts, ...flags, out: outDir, livePhoto: flags.livePhoto ?? false, gif: !flags.noGif }, cookies)
    if (flags.json) printJson({ ok: true, dir: result.dir, probe: result.probe, files: result.files })
    else log(humanFetch(result))
    return
  }
  throw new HarvestError(EXIT.ERROR, `未知命令: ${cmd}\n\n${HELP}`)
}

main().catch((err) => {
  if (err instanceof HarvestError) {
    log(`错误: ${err.message}`)
    process.exit(err.exitCode)
  }
  log(`错误: ${err?.stack ?? err}`)
  process.exit(EXIT.ERROR)
})
