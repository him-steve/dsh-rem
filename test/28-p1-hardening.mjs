// P1 加固：合并预算 B、L2 动态节追加、GLOBAL guard、空 L1 可用
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { layerStatus, layerAppend, isL1Write, triage } from '../src/api.mjs'

let pass = 0, failn = 0
const ok = (n, c, e) => { if (c) { pass += 1; console.log('  PASS ' + n) } else { failn += 1; console.log('  FAIL ' + n + (e ? ' :: ' + e : '')) } }

function fixture({ l1 = '# L1\n- 规则\n', gl = '# GLOBAL\n- 全局\n' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-hard-'))
  const P = path.join(root, 'memory')
  for (const d of ['buffer', 'memo', 'applied', 'backups', 'proposals', 'state']) fs.mkdirSync(path.join(P, d), { recursive: true })
  fs.writeFileSync(path.join(P, 'L1_CORE_MEMORY.md'), l1)
  fs.writeFileSync(path.join(P, 'GLOBAL_L1_CORE.md'), gl)
  fs.writeFileSync(path.join(P, 'L0_RECENT.md'), '')
  fs.writeFileSync(path.join(P, 'L2_KNOWLEDGE.md'), '# L2\n\n## 自动整理\n- 旧结论\n\n## 其他\n- 保留\n')
  fs.writeFileSync(path.join(P, 'L3_ARCHIVE_MEMORY.md'), '# L3\n')
  fs.writeFileSync(path.join(P, 'buffer', 's.jsonl'), JSON.stringify({ seq: 3, origin: 'manual', dedupeKey: 's:3', user: '一条结论', assistant: '' }) + '\n')
  return { root, P }
}

console.log('[1] 合并预算：L1 1000 + GLOBAL 900 = 1900 被拒')
{
  const { root, P } = fixture({ l1: '# L1\n' + 'x'.repeat(1000) + '\n', gl: '# GLOBAL\n' + 'y'.repeat(900) + '\n' })
  let err = ''
  try { triage.commit({ root, digest: triage.prep(root).digest, l2Append: ['不应写入'] }) } catch (e) { err = String(e.message || e) }
  ok('超预算报错', /1800/.test(err), err)
  ok('L2 未变', fs.readFileSync(path.join(P, 'L2_KNOWLEDGE.md'), 'utf8').includes('旧结论'))
}

console.log('[2] 预算内提交：并入已有「## 自动整理」节，不重复建节')
{
  const { root, P } = fixture()
  const r = triage.commit({ root, digest: triage.prep(root).digest, l2Append: ['新结论 A', '新结论 B'] })
  ok('提交成功', r.ok === true, JSON.stringify(r))
  const l2 = fs.readFileSync(path.join(P, 'L2_KNOWLEDGE.md'), 'utf8')
  const heads = (l2.match(/^##\s*自动整理/gm) || []).length
  ok('只有一个自动整理节', heads === 1, 'heads=' + heads + '\n' + l2)
  ok('新结论在旧结论之后', l2.indexOf('旧结论') < l2.indexOf('新结论 A'), l2)
  ok('其它节保留', l2.includes('## 其他') && l2.includes('- 保留'), l2)
}

console.log('[3] 用户重命名/清空 L2 标题也不报错（自动建节）')
{
  const { root, P } = fixture()
  fs.writeFileSync(path.join(P, 'L2_KNOWLEDGE.md'), '# L2\n\n## 用户改过的标题\n- x\n')
  const r = triage.commit({ root, digest: triage.prep(root).digest, l2Append: ['新结论'] })
  ok('提交成功', r.ok === true, JSON.stringify(r))
  const l2 = fs.readFileSync(path.join(P, 'L2_KNOWLEDGE.md'), 'utf8')
  ok('自动新建自动整理节', /##\s*自动整理/.test(l2), l2)
  ok('保留用户标题', l2.includes('## 用户改过的标题'), l2)
}

console.log('[4] guard 同时拦 GLOBAL_L1 与 L1')
{
  const { root, P } = fixture()
  ok('L1 命中', !!isL1Write('write', { file_path: path.join(P, 'L1_CORE_MEMORY.md') }, root))
  ok('GLOBAL 命中', !!isL1Write('write', { file_path: path.join(P, 'GLOBAL_L1_CORE.md') }, root))
  ok('L2 也属于核心资产（v0.3 起拦截）', !!isL1Write('write', { file_path: path.join(P, 'L2_KNOWLEDGE.md') }, root))
  ok('普通文件不命中', !isL1Write('write', { file_path: path.join(P, 'L0_RECENT.md') }, root))
  ok('pwsh 不算（非文件工具）', !isL1Write('pwsh', { command: 'Set-Content memory/L1_CORE_MEMORY.md x' }, root))
}

console.log('[5] L1 与 GLOBAL 清空成 0 字节仍可采集/整理/查询')
{
  const { root, P } = fixture({ l1: '', gl: '' })
  const st = layerStatus(root)
  ok('status ok', st.ok !== false, JSON.stringify(st.l1))
  ok('注入文本为空（无 section）', st.l1.budget === 0)
  ok('append 正常', layerAppend({ root, text: '空 L1 也能记', tags: ['t'] }).ok === true)
  const r = triage.commit({ root, digest: triage.prep(root).digest, l2Append: ['空 L1 提交'] })
  ok('commit 正常', r.ok === true, JSON.stringify(r))
}

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
