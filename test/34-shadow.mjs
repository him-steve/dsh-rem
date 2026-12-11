// 影子约束：guard 覆盖全部记忆资产；ops 体积骤降熔断且 L2 原封不动。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isL1Write } from '../src/api.mjs'
import * as triage from '../src/triage.mjs'

let pass = 0, failn = 0
const ok = (n, c, e) => { if (c) { pass += 1; console.log('  PASS ' + n) } else { failn += 1; console.log('  FAIL ' + n + (e ? ' :: ' + e : '')) } }
const NL = String.fromCharCode(10)

console.log('[1] guard 覆盖 L1/GLOBAL/L2/L3/buffer/AGENTS')
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-guard-'))
  fs.mkdirSync(path.join(root, 'memory'), { recursive: true })
  const hit = (name, rel) => isL1Write(name, { file_path: path.join(root, rel) }, root)
  ok('edit 改 L2 被识别', hit('edit', 'memory/L2_KNOWLEDGE.md') !== null)
  ok('write 改 L3 被识别', hit('write', 'memory/L3_ARCHIVE_MEMORY.md') !== null)
  ok('apply_patch 改 L1 被识别', hit('apply_patch', 'memory/L1_CORE_MEMORY.md') !== null)
  ok('改 GLOBAL_L1 被识别', hit('edit', 'memory/GLOBAL_L1_CORE.md') !== null)
  ok('改 buffer 文件被识别', hit('write', 'memory/buffer/sess.jsonl') !== null)
  ok('改工作区 AGENTS.md 被识别', hit('edit', 'AGENTS.md') !== null)
  ok('普通 memory 文件不拦', hit('edit', 'memory/L0_RECENT.md') === null)
  ok('源码文件不拦', hit('write', 'src/x.mjs') === null)
  ok('bash 不拦（非文件工具）', hit('bash', 'memory/L2_KNOWLEDGE.md') === null)
}

console.log('[2] 单次减少 L2 >20% 触发熔断，L2 原封不动')
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-fuse-'))
  const P = path.join(root, 'memory')
  for (const d of ['buffer', 'memo', 'applied', 'backups', 'proposals']) fs.mkdirSync(path.join(P, d), { recursive: true })
  fs.writeFileSync(path.join(P, 'L1_CORE_MEMORY.md'), '# L1' + NL + '- 规矩' + NL)
  fs.writeFileSync(path.join(P, 'GLOBAL_L1_CORE.md'), '# G' + NL)
  fs.writeFileSync(path.join(P, 'L0_RECENT.md'), '')
  const big = '这是一条很长很长的历史结论，用来占住体积。'.repeat(30)
  fs.writeFileSync(path.join(P, 'L2_KNOWLEDGE.md'),
    '# L2' + NL + NL + '## 保留区' + NL + '- 小而重要' + NL + NL + '## 淘汰区' + NL + '- ' + big + NL)
  fs.writeFileSync(path.join(P, 'L3_ARCHIVE_MEMORY.md'), '# L3' + NL)
  fs.writeFileSync(path.join(P, 'buffer', 'm.jsonl'), JSON.stringify({ seq: 1, origin: 'manual', dedupeKey: 'm:1', user: '待整理' }) + NL)
  const origL2 = fs.readFileSync(path.join(P, 'L2_KNOWLEDGE.md'), 'utf8')
  const origL3 = fs.readFileSync(path.join(P, 'L3_ARCHIVE_MEMORY.md'), 'utf8')
  const p = triage.prep(root)
  const ops = [{ kind: 'archive', section: '淘汰区', oldAnchor: '这是一条很长很长' }]
  let err = ''
  try { triage.commit({ root, digest: p.digest, ops }) } catch (e) { err = String(e.message || e) }
  ok('熔断抛错', /熔断/.test(err), err)
  ok('L2 原封不动（字节级）', fs.readFileSync(path.join(P, 'L2_KNOWLEDGE.md'), 'utf8') === origL2)
  ok('L3 未被写入', fs.readFileSync(path.join(P, 'L3_ARCHIVE_MEMORY.md'), 'utf8') === origL3)
  ok('熔断不留废快照（ops 与体积校验通过后才备份）', !fs.existsSync(path.join(P, 'backups')) || fs.readdirSync(path.join(P, 'backups')).length === 0)

  const r = triage.commit({ root, digest: p.digest, ops, force: true })
  ok('force:true 放行', r.ok === true)
  const nowL2 = fs.readFileSync(path.join(P, 'L2_KNOWLEDGE.md'), 'utf8')
  ok('L2 确实变小', nowL2.length < origL2.length)
  ok('淘汰条目进 L3', fs.readFileSync(path.join(P, 'L3_ARCHIVE_MEMORY.md'), 'utf8').includes('很长很长'))
  ok('保留区未动', nowL2.includes('小而重要'))

  // 小幅变更不应熔断
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-fuse2-'))
  const P2 = path.join(root2, 'memory')
  for (const d of ['buffer', 'memo', 'applied', 'backups', 'proposals']) fs.mkdirSync(path.join(P2, d), { recursive: true })
  fs.writeFileSync(path.join(P2, 'L1_CORE_MEMORY.md'), '# L1' + NL)
  fs.writeFileSync(path.join(P2, 'L0_RECENT.md'), '')
  fs.writeFileSync(path.join(P2, 'L2_KNOWLEDGE.md'), '# L2' + NL + '## A' + NL + '- a' + NL)
  fs.writeFileSync(path.join(P2, 'L3_ARCHIVE_MEMORY.md'), '# L3' + NL)
  fs.writeFileSync(path.join(P2, 'buffer', 'm.jsonl'), JSON.stringify({ seq: 1, origin: 'manual', dedupeKey: 'm:1', user: '补一条' }) + NL)
  const p2 = triage.prep(root2)
  const r2 = triage.commit({ root: root2, digest: p2.digest, l2Append: ['新增一条结论'] })
  ok('正常追加不熔断', r2.ok === true)
}

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
