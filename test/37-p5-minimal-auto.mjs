// P5 无感化：默认自动落盘 / 自动整理门槛·冷却·锁·防递归 / 撤销 / 统一搜索 / 归档 / 配置
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { memPaths, appendLine, readIf } from '../src/util.mjs'
import { dream } from '../src/dream.mjs'
import * as service from '../src/service.mjs'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const NL = String.fromCharCode(10)
const L2 = ['# 长期知识', '', '## 这台机器', '- 内存 32GB。', '', '## 出口与代理', '- 直连走 fiber。', ''].join(NL)

function mkroot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-auto-'))
  const cfg = { dir: 'memory' }
  const P = memPaths(tmp, cfg)
  fs.mkdirSync(path.join(P.dir, 'buffer'), { recursive: true })
  fs.writeFileSync(P.l2, L2)
  fs.writeFileSync(P.l3, '# L3' + NL)
  return { tmp, cfg, P }
}
const seed = (P, n, text = '用户讨论了一条值得记住的结论') => {
  for (let i = 0; i < n; i += 1) {
    appendLine(path.join(P.buffer, 'auto.jsonl'), { ts: new Date().toISOString(), origin: 'auto_turn', sessionId: 's1', seq: i + 1, dedupeKey: 's1:' + (i + 1), user: text + ' #' + i, assistant: '好的' })
  }
}
const fake = async () => JSON.stringify({ ops: [{ kind: 'replace', section: '这台机器', oldAnchor: '内存 32GB', newText: '内存 64GB。' }] })

console.log('[1] dream 默认 autoApply=true（无配置即自动落盘）')
{
  const { tmp, cfg, P } = mkroot()
  seed(P, 1)
  const r = await dream({ root: tmp, cfg, llm: fake })
  ok('L2 已被自动更新', fs.readFileSync(P.l2, 'utf8').includes('内存 64GB'))
  ok('返回 committed', !!(r.committed && r.committed.applied.length === 1))
  ok('缓冲已归档', fs.readdirSync(path.join(P.buffer)).filter((f) => f.endsWith('.jsonl')).length === 0)
}

console.log('[2] saveConfig 可切回手动 + panelStatus 字段')
{
  const { tmp, cfg, P } = mkroot()
  ok('默认自动', service.panelStatus(tmp, cfg).autoDreamEnabled === true)
  service.saveConfig(tmp, cfg, { autoApply: false, autoDreamThreshold: 12 })
  const st = service.panelStatus(tmp, cfg)
  ok('已切手动', st.autoDreamEnabled === false)
  ok('阈值生效', st.autoDream.threshold === 12)
  ok('背了 config 快照', fs.readdirSync(P.backups).some((n) => n.startsWith('pre-config-')))
}

console.log('[3] maybeAutoDream：门槛 / 冷却 / 锁 / 子进程防递归')
{
  const a = mkroot(); seed(a.P, 3)
  ok('未达阈值跳过', service.maybeAutoDream(a.tmp, { ...a.cfg, llm: fake, autoDreamThreshold: 5 }).skipped === 'below-threshold')

  const b = mkroot(); seed(b.P, 5)
  const r = service.maybeAutoDream(b.tmp, { ...b.cfg, llm: fake, autoDreamThreshold: 5, autoDreamCooldownMs: 60000 })
  ok('达阈值启动', r.started === true)
  await r.promise
  ok('后台落盘生效', fs.readFileSync(b.P.l2, 'utf8').includes('内存 64GB'))
  ok('状态记为 ok', JSON.parse(readIf(path.join(b.P.dir, '.auto-dream.json'))).state === 'ok')

  const c = mkroot(); seed(c.P, 5)
  fs.writeFileSync(path.join(c.P.dir, '.last-dream'), JSON.stringify({ at: new Date().toISOString(), stamp: 'x' }))
  ok('冷却期内跳过', service.maybeAutoDream(c.tmp, { ...c.cfg, llm: fake, autoDreamThreshold: 5 }).skipped === 'cooldown')

  const d = mkroot(); seed(d.P, 5)
  fs.writeFileSync(path.join(d.P.dir, '.auto-dream.lock'), JSON.stringify({ pid: process.pid, at: Date.now() }))
  ok('已上锁跳过', service.maybeAutoDream(d.tmp, { ...d.cfg, llm: fake, autoDreamThreshold: 5 }).skipped === 'locked')

  const e = mkroot(); seed(e.P, 5)
  process.env.DSH_MEMORY_LAYERS_CHILD = '1'
  ok('子进程防递归', service.maybeAutoDream(e.tmp, { ...e.cfg, llm: fake, autoDreamThreshold: 5 }).skipped === 'child')
  delete process.env.DSH_MEMORY_LAYERS_CHILD
}

console.log('[4] undoLast 一键撤销最近一次整理')
{
  const { tmp, cfg, P } = mkroot()
  seed(P, 1)
  await dream({ root: tmp, cfg, llm: fake })
  ok('撤销前 L2 是新值', fs.readFileSync(P.l2, 'utf8').includes('内存 64GB'))
  const u = service.undoLast(tmp, cfg)
  ok('撤销成功', u.ok === true && u.restored.includes('L2_KNOWLEDGE.md'))
  ok('L2 回到旧值', fs.readFileSync(P.l2, 'utf8').includes('内存 32GB'))
  ok('恢复前自动再备份', fs.readdirSync(P.backups).some((n) => n.startsWith('pre-restore-')))
}

console.log('[5] searchAll 统一检索（知识/档案/原文/对话）')
{
  const { tmp, cfg, P } = mkroot()
  fs.mkdirSync(path.join(P.dir, 'L3_RAW'), { recursive: true })
  fs.writeFileSync(path.join(P.dir, 'L3_RAW', 'raw1.md'), '这里记着 磁悬浮 的旧结论' + NL)
  appendLine(path.join(P.buffer, 'manual.jsonl'), { ts: new Date().toISOString(), origin: 'manual', dedupeKey: 'm1', text: '磁悬浮 缓冲结论' })
  const r = service.searchAll(tmp, cfg, { query: '磁悬浮', limit: 20 })
  ok('有命中', r.hits.length >= 2, JSON.stringify(r.hits.map((h) => h.kind)))
  ok('含原文来源', r.hits.some((h) => h.kind === '原文'))
}

console.log('[6] archiveL2 安全移入 L3')
{
  const { tmp, cfg, P } = mkroot()
  const before = fs.statSync(P.l2).size
  const r = service.archiveL2(tmp, cfg, { section: '出口与代理', anchor: 'fiber' })
  ok('归档成功', r.ok === true && r.archived.length === 1)
  ok('L2 已移除', !fs.readFileSync(P.l2, 'utf8').includes('fiber'))
  ok('L3 已保存', fs.readFileSync(P.l3, 'utf8').includes('fiber'))
  ok('L2 变小', fs.statSync(P.l2).size < before)
  ok('有快照', fs.existsSync(r.backup))
}

console.log('[7] exportAgents 导出 AGENTS 快照')
{
  const { tmp, cfg, P } = mkroot()
  fs.writeFileSync(P.l1, '# L1' + NL + '- 规则一' + NL)
  const r = service.exportAgents(tmp, cfg)
  ok('文件存在', fs.existsSync(r.file))
  ok('内容含规则', fs.readFileSync(r.file, 'utf8').includes('规则一'))
}

console.log('\nP5 结果：' + pass + ' 通过，' + failn + ' 失败')
process.exit(failn ? 1 : 0)
