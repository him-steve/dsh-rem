// P6 审计修复回归：手动字段兼容 / 纯 json 提案 / 空 ops 缓冲消费 / GLOBAL_L1 快照 / 无效 ops 不落废快照
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { memPaths, appendLine, readIf } from '../src/util.mjs'
import { snapshotBackup } from '../src/store.mjs'
import { prep, commit } from '../src/triage.mjs'
import { dream } from '../src/dream.mjs'
import * as service from '../src/service.mjs'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const NL = String.fromCharCode(10)
const throws = (fn, re) => {
  try { fn() } catch (e) { return re ? re.test(String(e && e.message)) : true }
  return false
}
const L2 = ['# 长期知识', '', '## 机器', '- 内存 32GB。', ''].join(NL)

function mkroot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-audit-'))
  const cfg = { dir: 'memory' }
  const P = memPaths(tmp, cfg)
  fs.mkdirSync(path.join(P.dir, 'buffer'), { recursive: true })
  fs.writeFileSync(P.l2, L2)
  fs.writeFileSync(P.l3, '# L3' + NL)
  return { tmp, cfg, P }
}

console.log('[1] appendManual 写入后 prep 不出现 undefined（兼容旧 text 记录）')
{
  const { tmp, cfg, P } = mkroot()
  service.appendManual(tmp, cfg, { text: '用户偏好：回答先给结论', tags: ['风格'] })
  const lp = prep(tmp, cfg)
  ok('素材含正文', lp.materials.includes('用户偏好：回答先给结论'), lp.materials.slice(0, 120))
  ok('素材无 undefined', !lp.materials.includes('undefined'))
  const rec = JSON.parse(readIf(path.join(P.buffer, 'manual.jsonl')).trim())
  ok('记录同时有 user/text', rec.user === '用户偏好：回答先给结论' && rec.text === rec.user)
  // 旧数据只有 text，也得能读出来
  appendLine(path.join(P.buffer, 'manual.jsonl'), { origin: 'manual', text: '旧格式只有 text', dedupeKey: 'manual:legacy' })
  const lp2 = prep(tmp, cfg)
  ok('旧记录可读且无 undefined', lp2.materials.includes('旧格式只有 text') && !lp2.materials.includes('undefined'), lp2.materials)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('[2] 纯 ```json 围栏提案（无 "json ops" 字样）可回退解析并真实写入 L2')
{
  const { tmp, cfg, P } = mkroot()
  appendLine(path.join(P.buffer, 'manual.jsonl'), { origin: 'manual', user: '端口 8123 用于本地预览', dedupeKey: 'manual:1' })
  const llm = async () => '```json' + NL + JSON.stringify({ ops: [{ kind: 'add', section: '入口', text: '本地预览端口 8123。' }] }, null, 2) + NL + '```'
  const r = await dream({ root: tmp, cfg: { ...cfg, autoApply: false }, llm })
  ok('生成提案', !!r.proposal && fs.existsSync(r.proposal), String(r.proposal))
  const side = r.proposal.replace(/\.md$/, '.json')
  ok('伴生 json 存在', fs.existsSync(side))
  fs.unlinkSync(side) // 强制走 .md 回退解析
  const md = readIf(r.proposal)
  ok('md 围栏无 json ops 字样', !md.includes('json ops'))
  const ap = service.applyProposal(tmp, cfg, { file: path.basename(r.proposal) })
  ok('apply 成功', ap.ok === true, JSON.stringify(ap))
  ok('L2 写入新条目', readIf(P.l2).includes('本地预览端口 8123。'), readIf(P.l2))
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('[3] autoApply=true 且 LLM 返回 ops:[] 时消费缓冲，不二次触发')
{
  const { tmp, cfg, P } = mkroot()
  for (let i = 0; i < 3; i += 1) appendLine(path.join(P.buffer, 'auto.jsonl'), { origin: 'auto_turn', sessionId: 's', seq: i + 1, user: '闲聊 ' + i, dedupeKey: 's:' + (i + 1) })
  const before = readIf(P.l2)
  const r = await dream({ root: tmp, cfg: { ...cfg, autoApply: true }, llm: async () => JSON.stringify({ ops: [] }) })
  ok('commit 已执行', !!r.committed, JSON.stringify(r).slice(0, 160))
  ok('ops 为空', r.ops.length === 0)
  ok('缓冲已清空', service.listBuffer(tmp, cfg).total === 0, String(service.listBuffer(tmp, cfg).total))
  ok('L2 未动', readIf(P.l2) === before)
  const applied = fs.existsSync(path.join(P.dir, 'applied')) && fs.readdirSync(path.join(P.dir, 'applied')).length > 0
  ok('applied 有归档', applied)
  const st = JSON.parse(readIf(path.join(P.dir, '.last-dream')))
  ok('.last-dream 记录 ops=0 且 archived>0', st.ops === 0 && st.archived > 0 && st.mode === 'dream-run', JSON.stringify(st))
  let calls = 0
  const again = service.maybeAutoDream(tmp, { ...cfg, autoDreamThreshold: 5, llm: async () => { calls += 1; return JSON.stringify({ ops: [] }) } })
  ok('不会二次触发', again.skipped === 'below-threshold' && calls === 0, JSON.stringify(again))
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('[4] snapshotBackup 含 GLOBAL_L1_CORE.md 且 MANIFEST 校验通过')
{
  const { tmp, cfg, P } = mkroot()
  fs.writeFileSync(P.globalL1, '# 全局 L1' + NL + '- 身份：测试' + NL)
  const b = snapshotBackup(P.dir, P.backups, '20261211-130000')
  ok('快照含 GLOBAL_L1', fs.existsSync(path.join(b.dest, 'GLOBAL_L1_CORE.md')))
  const man = readIf(path.join(b.dest, 'MANIFEST.sha256'))
  ok('MANIFEST 列 GLOBAL_L1', /^[0-9a-f]{64} {2}GLOBAL_L1_CORE\.md$/m.test(man), man)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('[5] 锚点无效的 commit 抛错且不留下废快照')
{
  const { tmp, cfg, P } = mkroot()
  const d = prep(tmp, cfg).digest
  const before = service.listBackups(tmp, cfg).length
  const beforeL2 = readIf(P.l2)
  ok('无效锚点抛错', throws(() => commit({ root: tmp, cfg, digest: d, ops: [{ kind: 'replace', section: '机器', oldAnchor: '这段不存在', text: '新的' }] }), /锚点|匹配|未找到|不存在/))
  ok('backups 未增加', service.listBackups(tmp, cfg).length === before, String(service.listBackups(tmp, cfg).length))
  ok('L2 原封未动', readIf(P.l2) === beforeL2)
  // 合法 ops 仍能正常落快照
  const r = commit({ root: tmp, cfg, digest: d, ops: [{ kind: 'add', section: '机器', text: '磁盘 1TB。' }] })
  ok('合法 ops 成功并留快照', r.ok === true && service.listBackups(tmp, cfg).length === before + 1)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(`P6 审计修复回归：${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
