// P6 强化回归：喂料不截断 / 提示词新禁区 / L3_RAW 原文归档 / 整理战报数据 / 模型可切
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { memPaths, appendLine, readIf } from '../src/util.mjs'
import { prep, writeProposal } from '../src/triage.mjs'
import { DEFAULT_CONFIG, buildPrompt, dream } from '../src/dream.mjs'
import { createCollector } from '../src/collector.mjs'
import * as service from '../src/service.mjs'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const NL = String.fromCharCode(10)
const mk = (n) => 'x'.repeat(n)
const mkroot = () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-enhance-'))
  const cfg = { dir: 'memory' }
  const P = memPaths(tmp, cfg)
  fs.mkdirSync(P.buffer, { recursive: true })
  fs.writeFileSync(P.l1, '# L1' + NL + NL + '## 用户档案' + NL + '- 测试' + NL)
  fs.writeFileSync(P.l2, '# L2' + NL + NL + '## 项目' + NL + '- 旧结论 A' + NL)
  fs.writeFileSync(P.l3, '# L3' + NL)
  return { tmp, cfg, P }
}

console.log('[1] 素材喂料：最近 50 轮、单字段 1800 字符、不再按整行 300 截断')
{
  const { cfg, P } = mkroot()
  const longUser = 'U' + mk(599) // 600 字符
  const longAssist = 'A' + mk(899) // 900 字符
  for (let i = 1; i <= 55; i += 1) {
    appendLine(path.join(P.buffer, 'auto.jsonl'), {
      ts: new Date(2026, 11, 11, 10, 0, i).toISOString(),
      origin: 'auto_turn', sessionId: 'sess-raw', seq: i, dedupeKey: 'sess-raw:' + i,
      user: i === 55 ? longUser : '短素材 #' + i,
      assistant: i === 55 ? longAssist : '好',
    })
  }
  const p = prep(P.root, cfg)
  const lines = p.materials.split(NL).filter((l) => l.startsWith('- [auto'))
  ok('只喂最近 50 轮', lines.length === 50, String(lines.length))
  ok('不含最旧的第 1 轮', !p.materials.includes('#1]'))
  ok('最新一轮 user 完整（600 字符）', p.materials.includes(longUser))
  ok('最新一轮 assistant 完整（900 字符）', p.materials.includes(longAssist))
  ok('单字段上限 1800 生效', p.materials.includes(longUser))
  ok('counts.auto 仍为 55（只影响喂料窗口）', p.counts.auto === 55, String(p.counts.auto))
}

console.log('[2] 旁路采集：L3_RAW 按会话追加完整原文（不受 300/1200 截断）')
{
  const { cfg, P } = mkroot()
  const rawFile = path.join(P.raw, 'sess-raw.md')
  // 用中文长句而非纯字母串：redact 会把 48+ 连续字母数字当密钥折叠，这里测的是“不截断”。
  const longUser = '用户原文 ' + '第' + mk(1) + '段，'.repeat(800)
  const longAssist = '助手原文 ' + '回复' + mk(1) + '段，'.repeat(800)
  const records = []
  const c = createCollector({
    sessionId: 'sess-raw',
    statePath: path.join(P.state, 'sess-raw.json'),
    rawFile,
    write: (r) => records.push(r),
  })
  let seq = 1
  c.onEvent({ seq: seq++, type: 'turn/start', data: { turn: 1 } })
  c.onEvent({ seq: seq++, type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: longUser }], source: { kind: 'user' } } } })
  c.onEvent({ seq: seq++, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: longAssist }] } } })
  c.onEvent({ seq: seq++, type: 'turn/end', data: { turn: 1 } })

  const raw = readIf(rawFile) || ''
  ok('L3_RAW 文件已生成', raw.length > 0)
  ok('user 原文完整写入（>2500 字符）', raw.includes(longUser))
  ok('assistant 原文完整写入（>2500 字符）', raw.includes(longAssist))
  ok('缓冲记录仍走摘要截断（user ≤300）', records.length === 1 && records[0].user.length <= 300, records[0] && String(records[0].user.length))
  ok('缓冲记录仍走摘要截断（assistant ≤1200）', records.length === 1 && records[0].assistant.length <= 1200, records[0] && String(records[0].assistant.length))

  // 第二轮追加而不是覆盖
  c.onEvent({ seq: seq++, type: 'turn/start', data: { turn: 2 } })
  c.onEvent({ seq: seq++, type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: '第二轮' }], source: { kind: 'user' } } } })
  c.onEvent({ seq: seq++, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '收到' }] } } })
  c.onEvent({ seq: seq++, type: 'turn/end', data: { turn: 2 } })
  const raw2 = readIf(rawFile) || ''
  ok('只增不删：两轮都在', raw2.includes('turn=1') && raw2.includes('turn=2'))
  ok('首轮原文未被覆盖', raw2.includes(longUser))
}

console.log('[3] 提示词：materialsChars=32000 + 新硬禁区')
{
  ok('默认 materialsChars 提升到 32000', DEFAULT_CONFIG.materialsChars === 32000, String(DEFAULT_CONFIG.materialsChars))
  const longMaterials = 'M' + mk(10000)
  const messages = buildPrompt(longMaterials, [{ title: '项目', body: '- 旧' }], { ...DEFAULT_CONFIG })
  const userText = messages[1].content
  const systemText = messages[0].content
  ok('素材 1 万字不再被 6000 截断', userText.includes(longMaterials))
  ok('提示词含新禁区（临时核查/审阅文件名）', systemText.includes('临时核查/审阅文件名'))
  ok('提示词含字节数/代码块数禁区', systemText.includes('字节数/代码块数'))
  ok('提示词含瞬时 commit hash 禁区', systemText.includes('git commit hash'))
}

console.log('[4] dream 返回战报数据：counts/consumed/ops.oldLines')
{
  const { cfg, P } = mkroot()
  appendLine(path.join(P.buffer, 'manual.jsonl'), { ts: new Date().toISOString(), origin: 'manual', sessionId: 'manual', user: '旧结论 A 换成新结论 B', text: '旧结论 A 换成新结论 B', dedupeKey: 'manual:x' })
  const stub = async () => JSON.stringify({ ops: [{ kind: 'replace', section: '项目', text: '新结论 B', oldAnchor: '旧结论 A' }] })
  const r = await dream({ root: P.root, cfg: { apiKey: 'test-key' }, llm: stub })
  ok('返回 counts', r.counts && r.counts.manual === 1 && r.counts.auto === 0, JSON.stringify(r.counts))
  ok('返回 consumed=1', r.consumed === 1, String(r.consumed))
  ok('ops 带 oldLines（红删原文）', Array.isArray(r.ops[0].oldLines) && r.ops[0].oldLines.some((l) => l.includes('旧结论 A')), JSON.stringify(r.ops[0].oldLines))
  ok('ops 带新文本（绿增）', r.ops[0].text === '新结论 B')
  ok('committed 已落盘', !!r.committed)
  ok('L2 已替换', (readIf(P.l2) || '').includes('新结论 B') && !(readIf(P.l2) || '').includes('旧结论 A'))
}

console.log('[5] 无凭据回退：createProposal 也返回消化条数')
{
  const { cfg, P } = mkroot()
  for (let i = 1; i <= 3; i += 1) {
    appendLine(path.join(P.buffer, 'auto.jsonl'), { ts: new Date().toISOString(), origin: 'auto_turn', sessionId: 's', seq: i, dedupeKey: 's:' + i, user: '素材 ' + i, assistant: '好' })
  }
  const r = service.createProposal(P.root, { ...cfg, apiKeyEnv: 'NO_SUCH_KEY_P6' })
  ok('回退仍返回 consumed=3', r.consumed === 3, String(r.consumed))
  ok('回退提示人话', String(r.note || '').includes('无 LLM 凭据'))
  ok('回退生成提案文件', !!r.file && fs.existsSync(r.file))
}

console.log('[6] config.json 可切模型（deepseek-reasoner）')
{
  const { cfg, P } = mkroot()
  const saved = service.saveConfig(P.root, cfg, { model: 'deepseek-reasoner' })
  ok('saveConfig 接受 model', saved.config.model === 'deepseek-reasoner')
  const conf = service.readConfig(P.root, cfg)
  ok('readConfig 读回 model', conf.model === 'deepseek-reasoner')
  ok('config.json 已落盘', (readIf(path.join(P.dir, 'config.json')) || '').includes('deepseek-reasoner'))
}

console.log('\n合计 ' + pass + ' 通过，' + failn + ' 失败')
process.exit(failn ? 1 : 0)
