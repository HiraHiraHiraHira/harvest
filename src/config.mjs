import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const PLATFORMS = ['douyin', 'bilibili', 'xiaohongshu']

export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'

export function expandHome(p) {
  if (!p) return p
  if (p.startsWith('~')) return path.join(os.homedir(), p.slice(1))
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

export function requestConfig() {
  const cfg = {
    timeout: Number(process.env.HARVEST_TIMEOUT || 30000),
    headers: { 'User-Agent': process.env.HARVEST_UA || DEFAULT_UA },
  }
  const proxy = process.env.HARVEST_PROXY
  if (proxy) {
    const u = new URL(proxy)
    cfg.proxy = {
      protocol: u.protocol.replace(':', ''),
      host: u.hostname,
      port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)),
    }
  }
  return cfg
}

export function configFileInfo() {
  const file = configPath()
  if (!fs.existsSync(file)) return { path: file, exists: false, mode: null }
  const mode = (fs.statSync(file).mode & 0o777).toString(8).padStart(3, '0')
  return { path: file, exists: true, mode }
}
