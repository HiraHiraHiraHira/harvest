#!/usr/bin/env node
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const entry = path.join(root, 'src/cli.mjs')
const outfile = path.join(root, 'dist/harvest.mjs')

// 扫码登录依赖 patches/ 里的 amagi 补丁（resume 的会话 started=true）；postinstall 会自动应用。
// 若用 --ignore-scripts 装依赖或手工改回原版，别把带 bug 的 amagi 打进 dist。
const amagiSessionFile = path.join(root, 'node_modules/@ikenxuan/amagi/dist/src-DCh9hKdn.mjs')
const amagiPatched = fs.existsSync(amagiSessionFile) && fs.readFileSync(amagiSessionFile, 'utf8').includes('let started = options.started === true;')
if (!amagiPatched) {
  console.error('未检测到 amagi 的扫码会话补丁（patches/@ikenxuan+amagi+*.patch）；请先运行 npm install 让 postinstall 应用补丁')
  process.exit(1)
}

fs.mkdirSync(path.join(root, 'dist'), { recursive: true })

const result = await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  banner: { js: "import { createRequire as __cr } from 'node:module';\nconst require = __cr(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'info',
})

fs.chmodSync(outfile, 0o755)
const size = fs.statSync(outfile).size
console.log(`dist/harvest.mjs  ${(size / 1024 / 1024).toFixed(2)} MB`)
if (result.errors.length) process.exit(1)
