import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { axiosProxyConfig, proxyFromEnv } from './proxy.mjs'
import { EXIT, HarvestError } from './errors.mjs'

export const PLATFORMS = ['douyin', 'bilibili', 'xiaohongshu']

export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

export function expandHome(p) {
  if (!p) return p
  if (p === '~') return os.homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2))
  return p
}

/** 配置文件路径：$HARVEST_CONFIG > $XDG_CONFIG_HOME/harvest/cookies.json > ~/.config/harvest/cookies.json */
export function configPath() {
  if (process.env.HARVEST_CONFIG) return expandHome(process.env.HARVEST_CONFIG)
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(base, 'harvest', 'cookies.json')
}

/**
 * cookie 解析顺序（后者覆盖前者）：
 *   1) kkk 配置里的 amagi.cookies（仅在 --kkk-config / HARVEST_KKK_CONFIG 显式给出时）
 *   2) cookies.json（{ "douyin": "...", "bilibili": "...", "xiaohongshu": "..." }）
 *   3) 环境变量 HARVEST_DOUYIN_COOKIE / HARVEST_BILIBILI_COOKIE / HARVEST_XIAOHONGSHU_COOKIE
 */
export function loadCookies({ kkkConfig } = {}) {
  const cookies = {}
  const kkk = kkkConfig || process.env.HARVEST_KKK_CONFIG
  if (kkk) {
    try {
      const raw = JSON.parse(fs.readFileSync(expandHome(kkk), 'utf8'))
      const src = raw?.amagi?.cookies ?? {}
      for (const p of PLATFORMS) if (typeof src[p] === 'string' && src[p]) cookies[p] = src[p]
    } catch (err) {
      throw new Error(`读取 kkk 配置失败: ${err.message}`)
    }
  }
  const file = configPath()
  if (fs.existsSync(file)) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      for (const p of PLATFORMS) if (typeof raw[p] === 'string' && raw[p]) cookies[p] = raw[p]
    } catch (err) {
      throw new Error(`解析 ${file} 失败: ${err.message}`)
    }
  }
  for (const p of PLATFORMS) {
    const env = process.env[`HARVEST_${p.toUpperCase()}_COOKIE`]
    if (env) cookies[p] = env
  }
  return cookies
}

export function requestTimeoutMs() {
  const raw = process.env.HARVEST_TIMEOUT
  if (raw == null || raw === '') return 30000
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) {
    throw new HarvestError(EXIT.ERROR, `HARVEST_TIMEOUT 必须是正数毫秒，收到: ${raw}`)
  }
  return n
}

export function requestConfig() {
  return {
    timeout: requestTimeoutMs(),
    headers: { 'User-Agent': process.env.HARVEST_UA || DEFAULT_UA },
    ...axiosProxyConfig(proxyFromEnv()),
  }
}

export function configDir() {
  return path.dirname(configPath())
}

export function ensureConfigDir() {
  const dir = configDir()
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700) } catch { /* 权限设置失败不阻断 */ }
  }
  return dir
}

/** 缺 cookie 时给用户 / agent 的下一步（doctor、报错、login 共用同一句） */
export function nextActionFor(platform) {
  return `扫码登录: harvest login ${platform}，或粘贴导入: harvest cookie set ${platform}（详见 references/cookies.md）`
}

/** 各平台登录态关键字段：required 缺了基本是游客态，recommended 缺了容易触发风控 */
export const KEY_FIELD_RULES = {
  douyin: { required: ['ttwid'], anyOf: [['sessionid', 'sessionid_ss']], recommended: ['msToken', 's_v_web_id', '__ac_nonce'] },
  bilibili: { required: ['SESSDATA'], anyOf: [], recommended: ['bili_jct', 'buvid3'] },
  xiaohongshu: { required: ['web_session', 'a1'], anyOf: [], recommended: ['webId', 'id_token', 'xsecappid'] },
}

export function parseCookiePairs(cookie) {
  const pairs = new Map()
  for (const part of String(cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i <= 0) continue
    const key = part.slice(0, i).trim()
    if (key) pairs.set(key, part.slice(i + 1).trim())
  }
  return pairs
}

/** 清理用户粘贴：剥掉误带的 Cookie: 前缀与包裹引号，折叠换行/多余空白 */
export function normalizeCookieInput(raw) {
  let s = String(raw ?? '').trim()
  s = s.replace(/^cookie\s*:\s*/i, '')
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    s = s.slice(1, -1).trim()
  }
  return s
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/\s*;\s*/g, '; ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/[;\s]+$/, '')
}

export function validateCookieFields(platform, cookie) {
  const rules = KEY_FIELD_RULES[platform]
  if (!rules) return { hasRequired: true, missingRequired: [], missingRecommended: [], fieldCount: 0 }
  const pairs = parseCookiePairs(cookie)
  const has = (k) => (k.endsWith('*') ? [...pairs.keys()].some((x) => x.startsWith(k.slice(0, -1))) : pairs.has(k))
  const missingRequired = rules.required.filter((k) => !has(k))
  for (const group of rules.anyOf) if (!group.some(has)) missingRequired.push(group.join('/'))
  const missingRecommended = rules.recommended.filter((k) => !has(k))
  return { hasRequired: missingRequired.length === 0, missingRequired, missingRecommended, fieldCount: pairs.size }
}

function readCookiesFileRaw() {
  const file = configPath()
  if (!fs.existsSync(file)) return {}
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch (err) {
    throw new Error(`解析 ${file} 失败，拒绝覆盖: ${err.message}（先修复或删除该文件）`)
  }
}

/** 合并写入 cookies.json：自动建目录（0700）、临时文件改名（0600），不冲掉其他平台 */
export function writeCookies(partial) {
  ensureConfigDir()
  const merged = { ...readCookiesFileRaw() }
  for (const p of PLATFORMS) if (typeof partial?.[p] === 'string' && partial[p]) merged[p] = partial[p]
  const file = configPath()
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, file)
  if (process.platform !== 'win32') {
    try { fs.chmodSync(file, 0o600) } catch { /* 同上 */ }
  }
  return file
}

/** 扫码登录两阶段会话的本地落盘（只存 amagi session blob，不存明文凭证） */
export function loginPendingPath(platform) {
  return path.join(configDir(), `.login-${platform}.json`)
}

export function saveLoginPending(platform, data) {
  ensureConfigDir()
  const file = loginPendingPath(platform)
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  return file
}

export function loadLoginPending(platform) {
  const file = loginPendingPath(platform)
  if (!fs.existsSync(file)) return null
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    return raw?.blob ? raw : null
  } catch {
    return null
  }
}

export function clearLoginPending(platform) {
  const meta = loadLoginPending(platform)
  fs.rmSync(loginPendingPath(platform), { force: true })
  if (meta?.pngPath) fs.rmSync(meta.pngPath, { force: true })
}

/** 本机是否装了 kkk 插件且其配置里已有 cookie（doctor 只提示，不自动借用） */
export function detectKkkConfig() {
  const home = os.homedir()
  const candidates = [
    path.join(home, 'karin', '@karinjs', 'karin-plugin-kkk', 'config', 'config.json'),
    path.join(home, 'karin', 'karin-plugin-kkk', 'config', 'config.json'),
    path.join(home, '.config', 'karin', 'karin-plugin-kkk', 'config.json'),
  ]
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      const src = raw?.amagi?.cookies ?? {}
      const platforms = PLATFORMS.filter((p) => typeof src[p] === 'string' && src[p])
      if (platforms.length) return { path: file, platforms }
    } catch { /* 读不了就当没装 */ }
  }
  return null
}

export function configFileInfo() {
  const file = configPath()
  if (!fs.existsSync(file)) return { path: file, exists: false, mode: null }
  const mode = (fs.statSync(file).mode & 0o777).toString(8).padStart(3, '0')
  return { path: file, exists: true, mode }
}
