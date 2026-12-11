// 跑全部回归：node test/run-all.mjs
// 每个套件是一个独立进程，读到自己的 summary 行（"39/39"）就记下来；退出码非 0 也算失败。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const files = fs
  .readdirSync(here)
  .filter((f) => /^\d\d-.*\.mjs$/.test(f))
  .sort()

let bad = 0
const rows = []
for (const f of files) {
  const started = Date.now()
  const r = spawnSync(process.execPath, [path.join(here, f)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
  })
  const out = (r.stdout || '') + (r.stderr || '')
  const m = out.match(/(\d+)\s*通过，\s*(\d+)\s*失败/)
  const verdict = m ? `${m[1]}/${Number(m[1]) + Number(m[2])}` : ''
  const code = r.status === 0 ? 'ok' : 'FAIL'
  if (r.status !== 0) bad++
  rows.push({ f, code, verdict, ms: Date.now() - started })
  console.log(`${code === 'ok' ? '  ' : '✗ '}${f}  ${verdict}  ${Date.now() - started}ms`)
  if (r.status !== 0) console.log(out.trim().split('\n').slice(-6).join('\n'))
}

const total = rows.reduce((n, r) => n + (Number(String(r.verdict).split('/')[1]) || 0), 0)
const pass = rows.reduce((n, r) => n + (Number(String(r.verdict).split('/')[0]) || 0), 0)
console.log(`\n合计 ${pass}/${total}，${files.length} 套，失败 ${bad} 套`)
process.exit(bad ? 1 : 0)
