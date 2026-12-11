// 冷启动仿真：全新用户 + 已有 12 个历史会话，全程在 os.tmpdir() 隔离，不碰真实 ~/.dsh 与 workspace/memory。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { memPaths } from '../src/util.mjs'
import * as service from '../src/service.mjs'
import { dream } from '../src/dream.mjs'
import { prep } from '../src/triage.mjs'
import { layerRecall } from '../src/api.mjs'

const NL = String.fromCharCode(10)
let pass = 0
let failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + String(extra).slice(0, 300) : '')) }
}
const readJsonLines = (file) => String(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')
  .split(NL).filter((l) => l.trim()).map((l) => JSON.parse(l))

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'coldstart-home-'))
process.env.DSH_HOME = tmpHome // 任何默认路径解析都落进临时目录
const ws = path.join(tmpHome, 'workspace')
const sessionsDir = path.join(tmpHome, 'sessions')
fs.mkdirSync(ws, { recursive: true })
fs.mkdirSync(sessionsDir, { recursive: true })
const cfg = { dir: 'memory' }
const P = memPaths(ws, cfg)

/** 造 12 个历史会话：目录名 --<workspace>--/<session-xxxx>/0001.jsonl */
function writeSession(idx, { title, userText, assistantText, long = false }) {
  const sid = 'session-' + String(1000000 + idx).slice(1) // 8 位数字，稳定排序
  const wsDir = path.join(sessionsDir, '--' + ws.replace(/[\\/:]/g, '-') + '--')
  const dir = path.join(wsDir, sid)
  fs.mkdirSync(dir, { recursive: true })
  const t = Date.parse('2026-12-01T08:00:00+08:00') + idx * 60000
  const lines = [
    { type: 'session', id: sid, createdAt: t },
    { type: 'session/title', data: { title } },
    { type: 'user/message', seq: 1, time: t + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } },
    { type: 'assistant/message', seq: 2, time: t + 2000, data: { message: { content: [{ type: 'text', text: assistantText }] } } },
  ]
  if (long) {
    lines.push(
      { type: 'user/message', seq: 3, time: t + 3000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请把迁移步骤和最后结论总结一下。' }] } },
      { type: 'assistant/message', seq: 4, time: t + 4000, data: { message: { content: [{ type: 'text', text: 'FINAL-CONCLUSION-MARK：迁移完成后先校验 NAS 挂载，再切换 DNS，最后做一次回滚演练。' }] } } },
    )
  }
  const body = long
    ? lines.map((l) => JSON.stringify(l)).join(NL) + NL
    : lines.map((l) => JSON.stringify(l)).join(NL) + NL
  fs.writeFileSync(path.join(dir, '0001.jsonl'), body)
  const mt = new Date(Date.parse('2026-12-10T00:00:00Z') + idx * 60000)
  fs.utimesSync(path.join(dir, '0001.jsonl'), mt, mt)
  return sid
}

const longBody = 'LONGTEXT-START ' + '这是一段很长的历史对话正文。'.repeat(400) + ' END-OF-LONGTEXT'
const sids = []
for (let i = 0; i < 12; i += 1) {
  const isLong = i === 0
  sids.push(writeSession(i, {
    title: i === 0 ? '长对话：迁移旧设备' : '历史会话 ' + i,
    userText: isLong ? longBody : (i === 11 ? '旧 NAS 设备配置：地址 192.0.2.10，登录名 olduser，端口 5000。' : '历史问题 ' + i),
    assistantText: isLong ? '收到，先记录迁移步骤。' : '历史回答 ' + i,
    long: isLong,
  }))
}

console.log('[1] 空白工作区加载即自动建库（幂等，不覆盖）')
{
  const first = service.ensureMemoryInit(ws, cfg)
  ok('首次创建了骨架', first.created.length >= 5, JSON.stringify(first))
  ok('五件套 L0/L1/L2/L3 + recall_map 就位',
    fs.existsSync(P.l0) && fs.existsSync(P.l1) && fs.existsSync(P.l2) && fs.existsSync(P.l3) && fs.existsSync(P.recallMap))
  ok('GLOBAL_L1 就位', fs.existsSync(P.globalL1))
  ok('缓冲/提案/备份/L3_RAW 目录就位',
    fs.existsSync(P.buffer) && fs.existsSync(P.proposals) && fs.existsSync(P.backups) && fs.existsSync(P.raw))
  const before = fs.readFileSync(P.l2, 'utf8')
  const second = service.ensureMemoryInit(ws, cfg)
  ok('二次调用零创建', second.created.length === 0, JSON.stringify(second.created))
  ok('已有 L2 不被覆盖', fs.readFileSync(P.l2, 'utf8') === before)
}

console.log('[2] 盘点出 12 个未导入历史会话')
{
  const s = service.scanOnboarding(ws, { ...cfg, sessionsDir })
  ok('remaining === 12', s.remaining === 12, JSON.stringify(s))
  ok('total === 12', s.total === 12, String(s.total))
  ok('ledger 为空', s.ledger === 0, String(s.ledger))
}

console.log('[3] 分 3 批导入（5+5+2），每批严格 ≤5')
{
  const b1 = service.importBatch(ws, cfg, { sessionsDir, maxSessions: 5 })
  ok('第 1 批导入 5 个', b1.imported === 5, JSON.stringify(b1))
  ok('第 1 批后 remaining=7', b1.remaining === 7, String(b1.remaining))
  const b2 = service.importBatch(ws, cfg, { sessionsDir, maxSessions: 5 })
  ok('第 2 批导入 5 个', b2.imported === 5, JSON.stringify(b2))
  ok('第 2 批后 remaining=2', b2.remaining === 2, String(b2.remaining))
  const b3 = service.importBatch(ws, cfg, { sessionsDir, maxSessions: 5 })
  ok('第 3 批导入 2 个（不足 5 只导剩余）', b3.imported === 2, JSON.stringify(b3))
  ok('第 3 批后 remaining=0', b3.remaining === 0, String(b3.remaining))

  const rawFiles = fs.readdirSync(P.raw).filter((n) => n.endsWith('.md'))
  ok('L3_RAW 落盘 12 个会话文件', rawFiles.length === 12, String(rawFiles.length))
  const allRaw = rawFiles.map((n) => fs.readFileSync(path.join(P.raw, n), 'utf8')).join(NL)
  ok('长对话原文完整（含结尾标记）', allRaw.includes('END-OF-LONGTEXT'))
  ok('长对话原文未被 300/1200 截断（> 6000 字符）', allRaw.length > 6000, String(allRaw.length))
  ok('旧设备事实进了原文', allRaw.includes('192.0.2.10') && allRaw.includes('olduser'))

  const imp = readJsonLines(path.join(P.buffer, 'import.jsonl'))
  ok('buffer/import.jsonl 收到 12 条', imp.length === 12, String(imp.length))
  ok('origin 均为 import', imp.every((r) => r.origin === 'import'))
  ok('每条带 sessionId 与 ts', imp.every((r) => r.sessionId && r.ts && r.sessionId.startsWith('session-')))
  ok('标签写明历史导入', imp.every((r) => String(r.text || '').includes('[历史导入]')))
  ok('摘要兼容 prep：带 user 字段', imp.every((r) => typeof r.user === 'string' && r.user.length > 0))

  const lp = prep(ws, cfg)
  ok('prep 含长会话末尾助手结论原文', lp.materials.includes('FINAL-CONCLUSION-MARK'), lp.materials.slice(0, 300))
  ok('prep 绝不含 undefined', !lp.materials.includes('undefined'), lp.materials.slice(0, 300))
  ok('prep 不拼出 #undefined', !lp.materials.includes('#undefined'))
}

console.log('[4] dream（stub LLM）消费导入素材并写入 L2')
{
  const llm = async () => JSON.stringify({
    ops: [{ kind: 'add', section: '二、设备与环境', text: '旧 NAS 设备：地址 192.0.2.10，登录名 olduser，端口 5000（历史导入确认）。' }],
  })
  const r = await dream({ root: ws, cfg: { ...cfg, autoApply: true }, llm })
  ok('dream 执行成功', r.ok === true, JSON.stringify(r).slice(0, 160))
  ok('committed 已落盘', !!r.committed)
  ok('consumed 覆盖 12 条导入素材', Number(r.consumed) >= 12, String(r.consumed))
  ok('L2 写入旧 NAS 结论', fs.readFileSync(P.l2, 'utf8').includes('192.0.2.10'))
  ok('整理后缓冲清空', service.listBuffer(ws, cfg).total === 0)
}

console.log('[5] memory_recall 同时命中 L2 结论与 L3_RAW 原文')
{
  const hot = layerRecall({ root: ws, cfg, query: '192.0.2.10' })
  ok('hot 命中 L2', (hot.hits || []).length > 0 && hot.hits.some((x) => String(x.text || '').includes('192.0.2.10')), JSON.stringify(hot).slice(0, 200))
  const raw = layerRecall({ root: ws, cfg, query: 'olduser', scope: 'raw' })
  ok('raw 命中 L3_RAW 原文', (raw.hits || []).length > 0, JSON.stringify(raw).slice(0, 200))
  ok('raw 命中带 file:line', raw.hits.some((x) => String(x.file || '').includes('L3_RAW')), JSON.stringify(raw.hits && raw.hits[0]))
  ok('raw 命中含完整会话原文', raw.hits.some((x) => String(x.text || '').includes('olduser')), JSON.stringify(raw.hits && raw.hits[0]).slice(0, 200))
}

console.log(NL + '合计 ' + pass + ' 通过，' + failn + ' 失败')

try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch { /* best-effort */ }
process.exit(failn === 0 ? 0 : 1)
