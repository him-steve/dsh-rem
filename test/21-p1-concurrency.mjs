// T8：Windows 多进程并发写缓冲 + 跨进程锁
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { acquireLock } from '../src/store.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const cli = path.join(here, '..', 'src', 'cli.mjs')
let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-conc-'))
fs.mkdirSync(path.join(tmp, 'memory', 'buffer'), { recursive: true })

console.log('[1] 6 进程 × 150 行并发追加同一 jsonl')
const results = []
for (let i = 0; i < 6; i += 1) {
  results.push(run(['test-append', '--root', tmp, '--file', 'manual.jsonl', '--n', '150']))
}
ok('全部子进程退出 0', results.every((r) => r.status === 0), results.map((r) => r.status).join(','))
const buf = fs.readFileSync(path.join(tmp, 'memory', 'buffer', 'manual.jsonl'), 'utf8')
const lines = buf.split('\n').filter(Boolean)
ok('900 行一行不少', lines.length === 900, String(lines.length))
let parsed = 0
for (const line of lines) { try { JSON.parse(line); parsed += 1 } catch { /* torn */ } }
ok('每行都是完整 JSON（无交错写坏）', parsed === 900, `${parsed}/900`)
ok('dedupeKey 覆盖 900 个不同键', new Set(lines.map((l) => JSON.parse(l).dedupeKey)).size === 900)

console.log('[2] 2 进程 × 40 次读改写，锁必须串行')
const counters = [run(['test-lock', '--root', tmp, '--n', '40']), run(['test-lock', '--root', tmp, '--n', '40'])]
ok('锁测试子进程退出 0', counters.every((r) => r.status === 0), counters.map((r) => (r.stderr || '').slice(-80)).join(' | '))
const counter = Number(fs.readFileSync(path.join(tmp, 'memory', 'buffer', '.counter'), 'utf8'))
ok('计数 80（无丢失更新）', counter === 80, String(counter))

console.log('[3] 过期锁可接管')
const lockPath = path.join(tmp, 'memory', 'buffer', '.triage.lock')
fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, at: 0 }))
const old = new Date(Date.now() - 60_000)
fs.utimesSync(lockPath, old, old)
let got = false
try { const release = acquireLock(lockPath, { timeoutMs: 800, staleMs: 1000 }); got = true; release() } catch { got = false }
ok('stale 锁被接管', got)
ok('接管后锁文件消失', !fs.existsSync(lockPath))

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
