// P4 UI 后端服务层：状态 / L1 读写 / 缓冲删除 / 提案 / 备份回滚 / 分节搜索。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as svc from '../src/service.mjs'
import { appendLine } from '../src/util.mjs'

// 本套只验证服务层契约，固定走「无 LLM 凭据」的素材提案降级路径，避免真实网络与费用
const SAVED_ENV = { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY, DSH_HOME: process.env.DSH_HOME, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
delete process.env.DEEPSEEK_API_KEY
process.env.DSH_HOME = '/nonexistent-dsh'
process.env.USERPROFILE = '/nonexistent-user'
process.env.HOME = '/nonexistent-user'
process.on('exit', () => { for (const k of Object.keys(SAVED_ENV)) { if (SAVED_ENV[k] === undefined) delete process.env[k]; else process.env[k] = SAVED_ENV[k] } })

let pass = 0, failn = 0
const ok = (n, c, e) => { if (c) { pass += 1; console.log('  PASS ' + n) } else { failn += 1; console.log('  FAIL ' + n + (e ? ' :: ' + e : '')) } }

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mem-p4-'))
  const dir = path.join(root, 'memory')
  for (const d of ['buffer', 'proposals', 'backups']) fs.mkdirSync(path.join(dir, d), { recursive: true })
  fs.writeFileSync(path.join(dir, 'L1_CORE_MEMORY.md'), '# L1\n- 一条规矩\n')
  fs.writeFileSync(path.join(dir, 'GLOBAL_L1_CORE.md'), '# G\n- 全局\n')
  fs.writeFileSync(path.join(dir, 'L2_KNOWLEDGE.md'), '# L2\n\n## 甲\n- a1\n- a2\n\n## 乙\n- b1\n')
  fs.writeFileSync(path.join(dir, 'L3_ARCHIVE_MEMORY.md'), '# L3\n')
  return { root, cfg: { dir: 'memory' }, dir }
}

console.log('[1] panelStatus：字节、预算、缓冲分源与 legacy 计数')
{
  const { root, cfg, dir } = fixture()
  appendLine(path.join(dir, 'buffer', 's1.jsonl'), { origin: 'manual', text: '手动结论', ts: '2026-12-11T00:00:00Z' })
  appendLine(path.join(dir, 'buffer', 's1.jsonl'), { origin: 'auto_turn', text: '自动轮', ts: '2026-12-11T00:00:01Z' })
  fs.writeFileSync(path.join(dir, 'temp_new_memory.log'), '- 旧缓冲 1\n- 旧缓冲 2\n')
  const s = svc.panelStatus(root, cfg)
  ok('L1 字节', s.l1.bytes === Buffer.byteLength('# L1\n- 一条规矩\n'), String(s.l1.bytes))
  ok('GLOBAL 字节', s.l1.globalBytes === Buffer.byteLength('# G\n- 全局\n'))
  ok('合并预算', s.l1.budget === s.l1.bytes + s.l1.globalBytes)
  ok('未超 1800', s.l1.over === false)
  ok('缓冲分源', s.buffer.manual === 1 && s.buffer.auto === 1 && s.buffer.legacy === 2 && s.buffer.total === 2, JSON.stringify(s.buffer))
  ok('L2 分节数', s.l2.sections === 2, String(s.l2.sections))
}

console.log('[2] saveL1：超 1800B 拒绝且原文件不动；force 放行并先快照')
{
  const { root, cfg, dir } = fixture()
  const old = fs.readFileSync(path.join(dir, 'L1_CORE_MEMORY.md'), 'utf8')
  let err = ''
  try { svc.saveL1(root, cfg, { which: 'l1', text: 'x'.repeat(1900) }) } catch (e) { err = String(e.message || e) }
  ok('超限拒绝', /预算/.test(err), err)
  ok('原文件未变', fs.readFileSync(path.join(dir, 'L1_CORE_MEMORY.md'), 'utf8') === old)
  const r = svc.saveL1(root, cfg, { which: 'l1', text: 'y'.repeat(1900), force: true })
  ok('force 放行且报 over', r.over === true)
  ok('写前已快照', svc.listBackups(root, cfg).length >= 1)
}

console.log('[3] listBuffer / deleteBuffer')
{
  const { root, cfg, dir } = fixture()
  const f = path.join(dir, 'buffer', 's2.jsonl')
  appendLine(f, { origin: 'manual', text: '第一条' })
  appendLine(f, { origin: 'auto_turn', text: '第二条' })
  const list = svc.listBuffer(root, cfg)
  ok('列出两条', list.total === 2)
  const target = list.records.find((r) => r.preview === '第二条')
  ok('id 用稳定键（file::dedupeKey/hash）', Boolean(target && /^s2\.jsonl::.+$/.test(target.id)), target && target.id)
  svc.deleteBuffer(root, cfg, { id: target.id })
  const after = svc.listBuffer(root, cfg)
  ok('删后剩一条', after.total === 1 && after.records[0].preview === '第一条')
  let err = ''
  try { svc.deleteBuffer(root, cfg, { id: target.id }) } catch (e) { err = String(e.message || e) }
  ok('重复删报错', /不存在/.test(err), err)
}

console.log('[3b] 按 dedupeKey 删除不受新增行影响')
{
  const { root, cfg, dir } = fixture()
  const f = path.join(dir, 'buffer', 's3.jsonl')
  appendLine(f, { origin: 'custom', dedupeKey: 'custom:aaa', text: '甲' })
  appendLine(f, { origin: 'custom', dedupeKey: 'custom:bbb', text: '乙' })
  const t = svc.listBuffer(root, cfg).records.find((r) => r.preview === '乙')
  ok('dedupeKey 即 id', Boolean(t && t.id === 's3.jsonl::custom:bbb'), t && t.id)
  appendLine(f, { origin: 'custom', dedupeKey: 'custom:ccc', text: '丙' })
  svc.deleteBuffer(root, cfg, { id: t.id })
  const after = svc.listBuffer(root, cfg)
  ok('只删目标，其余保留', after.total === 2 && after.records.every((r) => r.preview !== '乙'))
}

console.log('[4] 提案生成与 digest 落地')
{
  const { root, cfg, dir } = fixture()
  appendLine(path.join(dir, 'buffer', 's3.jsonl'), { origin: 'manual', text: '待整理' })
  const p = svc.createProposal(root, cfg)
  const list = svc.listProposals(root, cfg)
  ok('提案文件存在', fs.existsSync(p.file) && list.length === 1)
  ok('提案带 digest', Boolean(list[0].digest))
  const r = svc.applyProposal(root, cfg, { file: list[0].name })
  ok('commit 成功', r.ok === true)
  ok('缓冲已归档', svc.listBuffer(root, cfg).total === 0)
  ok('applied 有目录', fs.readdirSync(path.join(dir, 'applied')).length >= 1)
}

console.log('[5] 备份列表与回滚')
{
  const { root, cfg, dir } = fixture()
  svc.saveL1(root, cfg, { which: 'l1', text: fs.readFileSync(path.join(dir, 'L1_CORE_MEMORY.md'), 'utf8') })
  const snap = svc.listBackups(root, cfg)[0]
  ok('快照含清单与文件', Boolean(snap) && snap.files >= 3, snap && `${snap.files} files`)
  fs.writeFileSync(path.join(dir, 'L2_KNOWLEDGE.md'), '# L2\n\n## 甲\n- 改坏了\n')
  const r = svc.restoreBackup(root, cfg, { stamp: snap.stamp })
  ok('恢复 L2/L3', r.restored.sort().join(',') === 'L2_KNOWLEDGE.md,L3_ARCHIVE_MEMORY.md', r.restored.join(','))
  ok('L2 内容还原', /a1/.test(fs.readFileSync(path.join(dir, 'L2_KNOWLEDGE.md'), 'utf8')))
  ok('恢复前又备份一次', r.prefixedBackup.startsWith('pre-restore-'))
}

console.log('[6] l2Sections / search')
{
  const { root, cfg, dir } = fixture()
  const s = svc.l2Sections(root, cfg)
  ok('分节标题', s.sections.map((x) => x.title).join(',') === '甲,乙', s.sections.map((x) => x.title).join(','))
  ok('起始行号', s.sections[0].start === 3, String(s.sections[0].start))
  const hot = svc.searchMemory(root, cfg, { query: 'a1', scope: 'hot' })
  ok('hot 命中', hot.hits.length >= 1, String(hot.hits.length))
  fs.writeFileSync(path.join(dir, 'L3_ARCHIVE_MEMORY.md'), '# L3\n- 2026 年迁移过 PVE\n')
  const raw = svc.searchMemory(root, cfg, { query: 'PVE', scope: 'raw' })
  ok('raw 命中带行号', raw.hits[0] && raw.hits[0].line === 2 && /L3_ARCHIVE_MEMORY\.md$/.test(raw.hits[0].file), JSON.stringify(raw.hits[0]))
}

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
