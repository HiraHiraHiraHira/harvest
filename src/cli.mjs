#!/usr/bin/env node
import { EXIT, HarvestError } from './errors.mjs'
import { configFileInfo, loadCookies, PLATFORMS, requestConfig } from './config.mjs'
import { makeFetchers } from './client.mjs'
import { fetch as runFetch, probe as runProbe } from './core.mjs'
import { humanFetch, humanProbe, log, printJson } from './out.mjs'

const VERSION = '0.1.0'

const HELP = `harvest ${VERSION} — 抖音 / B站 / 小红书 解析与下载

用法:
  harvest probe <链接或分享文本> [选项]
  harvest fetch <链接或分享文本> --out <目录> [选项]
  harvest doctor [--live] [--json]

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
  --dry-run              只探测大小，不落盘

环境变量:
  HARVEST_DOUYIN_COOKIE / HARVEST_BILIBILI_COOKIE / HARVEST_XIAOHONGSHU_COOKIE
  HARVEST_CONFIG         指定 cookies.json 路径（默认 ~/.config/harvest/cookies.json）
  HARVEST_PROXY          代理，如 http://127.0.0.1:7890

退出码: 0 成功 / 1 通用错误 / 2 cookie 失效或缺失 / 3 触发风控 / 4 不支持或作品不存在 / 5 下载失败
`

const BOOL_FLAGS = new Set(['json', 'imagesOnly', 'videoOnly', 'commentImages', 'livePhoto', 'dryRun', 'live', 'help', 'version'])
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
  const report = {
    ok: true,
    version: VERSION,
    node: process.versions.node,
    config: info,
    proxy: requestConfig().proxy ?? null,
    cookies: {},
  }
  for (const p of PLATFORMS) {
    const cookie = cookies[p]
    report.cookies[p] = cookie
      ? { present: true, length: cookie.length, preview: `${cookie.slice(0, 12)}...` }
      : { present: false }
  }
  if (!PLATFORMS.some((p) => report.cookies[p].present)) {
    report.ok = false
    report.warning = '一个平台的 cookie 都没有配置'
  } else if (nodeMajor < 18) {
    report.ok = false
    report.warning = `Node.js ${process.versions.node} 太旧，需要 >=18`
  }
  if (flags.live) {
    const fetchers = makeFetchers(cookies)
    for (const p of PLATFORMS) {
      if (!fetchers[p]) continue
      try {
        const r = await fetchers[p].fetchEmojiList()
        report.cookies[p].live = r.success ? 'ok' : `fail: ${r.error?.kind ?? ''} ${r.error?.message ?? r.message ?? ''}`.trim()
        if (!r.success) report.ok = false
      } catch (err) {
        report.cookies[p].live = `fail: ${err.message}`
        report.ok = false
      }
    }
  }
  if (flags.json) {
    printJson(report)
  } else {
    log(`harvest ${report.version}  node ${report.node}`)
    log(`配置文件: ${info.exists ? info.path : `${info.path} (不存在)`}${info.exists ? ` 权限 ${info.mode}` : ''}`)
    for (const p of PLATFORMS) {
      const c = report.cookies[p]
      log(`  ${p.padEnd(12)} ${c.present ? `已配置 (长度 ${c.length})${c.live ? ` live=${c.live}` : ''}` : '未配置（可设 HARVEST_' + p.toUpperCase() + '_COOKIE）'}`)
    }
    if (report.warning) log(`警告: ${report.warning}`)
  }
  if (!report.ok) process.exitCode = EXIT.AUTH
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
    const result = await runFetch(input, { ...opts, ...flags, out: outDir, livePhoto: flags.livePhoto ?? false }, cookies)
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
