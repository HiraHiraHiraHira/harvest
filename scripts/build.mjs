#!/usr/bin/env node
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const entry = path.join(root, 'src/cli.mjs')
const outfile = path.join(root, 'dist/harvest.mjs')

fs.mkdirSync(path.join(root, 'dist'), { recursive: true })

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

const result = await build({
  define: { __HARVEST_VERSION__: JSON.stringify(pkg.version) },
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
