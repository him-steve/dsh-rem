// 跑全部破坏性测试：node test/chaos/run-all.mjs
// 每轮独立进程；有的轮次会写系统临时目录下的隔离目录（需要可写）。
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
let warn = 0
for (const f of files) {
  const started = Date.now()
  const r = spawnSync(process.execPath, [path.join(here, f)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
  })
  const out = (r.stdout || '') + (r.stderr || '')
  const lines = out.split(/\r?\n/)
  // 只认每轮自己打印的汇总行，避免把用例说明里的字样算进去
  const summary = [...out.matchAll(/===\s*(\d+)\s*项：FAIL\s*(\d+)\s*\/\s*WARN\s*(\d+)\s*\/\s*ok\s*(\d+)\s*===/g)].pop()
  const total = summary ? summary[1] : '?'
  const warns = summary ? Number(summary[3]) : lines.filter((l) => /^WARN/.test(l)).length
  const skips = lines.filter((l) => /^SKIP/.test(l)).length
  warn += warns
  const ok = r.status === 0
  if (!ok) bad++
  console.log(
    `${ok ? '  ' : '✗ '}${f}  ${total} 项${skips ? '  SKIP×' + skips : ''}${warns ? '  WARN×' + warns : ''}  ${Date.now() - started}ms`,
  )
  if (!ok) console.log(lines.slice(-12).join('\n'))
}

console.log(`\n${files.length} 轮，失败 ${bad} 轮，WARN ${warn} 条`)
process.exit(bad ? 1 : 0)
