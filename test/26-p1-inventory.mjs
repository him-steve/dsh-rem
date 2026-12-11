// P1 模块盘点 + L1 1800B 硬拒绝 + 备份 MANIFEST + memo 接入 + export-agents
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as triage from '../src/triage.mjs'
import { exportAgents } from '../src/cli.mjs'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-mod-'))
const cfg = { dir: 'memory' }
const P = path.join(tmp, 'memory')
fs.mkdirSync(path.join(P, 'buffer'), { recursive: true })
fs.mkdirSync(path.join(P, 'memo'), { recursive: true })
fs.writeFileSync(path.join(P, 'L1_CORE_MEMORY.md'), '# L1\n- 规则一\n')
fs.writeFileSync(path.join(P, 'L2_KNOWLEDGE.md'), '# L2\n')
fs.writeFileSync(path.join(P, 'L3_ARCHIVE_MEMORY.md'), '# L3\n')
fs.writeFileSync(path.join(P, 'buffer', 'sess-x.jsonl'), JSON.stringify({ seq: 3, turn: 1, origin: 'manual', dedupeKey: 'sess-x:3', user: '手动结论一条', assistant: '' }) + '\n')
fs.writeFileSync(path.join(P, 'memo', 'inbox.log'), '手机随手记一条\n')
fs.writeFileSync(path.join(P, 'config.json'), JSON.stringify({ extraInputs: ['memo/inbox.log'] }))

console.log('[1] prep 接入 extraInputs 与手动缓冲')
const p = triage.prep(tmp, cfg)
ok('extra 计数 1', p.counts.extra === 1, JSON.stringify(p.counts))
ok('manual 计数 1', p.counts.manual === 1, JSON.stringify(p.counts))
ok('digest 为 sha256', /^[0-9a-f]{64}$/.test(p.digest))

console.log('[2] commit：digest 防篡改')
let err = ''
try { triage.commit({ root: tmp, cfg, digest: 'deadbeef', l2Append: ['x'] }) } catch (e) { err = String(e.message || e) }
ok('错误 digest 被拒', err.includes('digest 不匹配'), err)

console.log('[3] commit 成功：快照 MANIFEST + 归档 + L2')
const r = triage.commit({ root: tmp, cfg, digest: p.digest, l2Append: ['整理结论A'] })
ok('commit ok', r.ok === true, JSON.stringify(r))
ok('L2 写入', fs.readFileSync(path.join(P, 'L2_KNOWLEDGE.md'), 'utf8').includes('整理结论A'))
ok('缓冲已归档', fs.existsSync(path.join(P, 'applied', r.stamp, 'sess-x.jsonl')) || fs.readdirSync(path.join(P, 'applied', r.stamp)).some((f) => f.includes('sess-x')), String(r.archived))
const man = path.join(P, 'backups', r.stamp, 'MANIFEST.sha256')
ok('MANIFEST 存在', fs.existsSync(man), man)
const manLines = fs.readFileSync(man, 'utf8').trim().split('\n')
ok('MANIFEST 是 sha256 行', manLines.length > 0 && /^[0-9a-f]{64}  \S+$/.test(manLines[0]), manLines[0])

console.log('[4] L1 超 1800B 时 commit 硬拒绝')
fs.writeFileSync(path.join(P, 'L1_CORE_MEMORY.md'), '# L1\n' + '- 长规则 '.repeat(400) + '\n')
const p2 = triage.prep(tmp, cfg)
let err2 = ''
try { triage.commit({ root: tmp, cfg, digest: p2.digest, l2Append: ['不该落盘'] }) } catch (e) { err2 = String(e.message || e) }
ok('拒绝并提示下沉 L2', err2.includes('1800') && err2.includes('下沉到 L2'), err2)
ok('拒绝时不写 L2', !fs.readFileSync(path.join(P, 'L2_KNOWLEDGE.md'), 'utf8').includes('不该落盘'))

console.log('[5] export-agents 单向导出且幂等')
const out = path.join(tmp, 'AGENTS.md')
exportAgents(tmp, cfg, 'AGENTS.md')
const a1 = fs.readFileSync(out, 'utf8')
ok('包含 L1 块', a1.includes('memory-l1:start') && a1.includes('长规则'))
exportAgents(tmp, cfg, 'AGENTS.md')
const a2 = fs.readFileSync(out, 'utf8')
ok('重复导出不叠加', (a2.match(/memory-l1:start/g) || []).length === 1, String((a2.match(/memory-l1:start/g) || []).length))

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
