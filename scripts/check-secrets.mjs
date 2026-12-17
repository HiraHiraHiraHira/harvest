#!/usr/bin/env node
// 扫一遍仓库里会入库的文件：不能有 cookie 样式串，不能有本机绝对路径
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', 'fixtures'])
const SKIP_FILES = new Set(['package-lock.json'])
const patterns = [
  { name: 'cookie', re: /(SESSDATA|sessionid|sessionid_ss|ttwid|msToken|bili_jct|web_session|a1|xsec_token)\s*=\s*[A-Za-z0-9%_\-.~+/=]{16,}/ },
  { name: 'cookie-json', re: /"cookie"\s*:\s*"[^"]{40,}"/i },
  { name: 'local-path', re: /\/root\/|\/home\/[A-Za-z0-9_-]+\// },
]

const hits = []
function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue
      walk(path.join(dir, ent.name))
      continue
    }
    if (SKIP_FILES.has(ent.name)) continue
    if (!/\.(mjs|js|json|md|txt|yml|yaml|toml)$/.test(ent.name)) continue
    const file = path.join(dir, ent.name)
    const text = fs.readFileSync(file, 'utf8')
    for (const p of patterns) {
      for (const line of text.split('\n')) {
        if (p.re.test(line)) hits.push({ file: path.relative(root, file), type: p.name, line: line.slice(0, 120) })
      }
    }
  }
}
walk(root)

if (hits.length) {
  console.error('发现敏感内容 / 本机路径：')
  for (const h of hits) console.error(`  [${h.type}] ${h.file}: ${h.line}`)
  process.exit(1)
}
console.log('check-secrets: 干净')
