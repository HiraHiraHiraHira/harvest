import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 版本号唯一来源是 package.json：
// - 直接跑 src 时读 ../package.json
// - 打包 dist 时由 esbuild define 注入 __HARVEST_VERSION__（单文件脱离仓库也能报版本）
function readVersion() {
  if (typeof __HARVEST_VERSION__ !== 'undefined') return __HARVEST_VERSION__
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json')
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export const VERSION = readVersion()
