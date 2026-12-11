// P1 作用域边界：pre-step 懒初始化 per-agent、重复 pre-step 只挂一份、root/subagent 判定、并发不串写
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-scope-'))
const mem = path.join(tmp, 'memory')
fs.mkdirSync(path.join(mem, 'buffer'), { recursive: true })
fs.writeFileSync(path.join(mem, 'L1_CORE_MEMORY.md'), '# L1\n- 规则甲\n')

const handlers = {}
const ctx = {
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  tools: { register: () => () => {}, guard: () => () => {} },
  commands: { register: () => () => {} },
  on: (evt, fn) => { (handlers[evt] = handlers[evt] || []).push(fn); return () => {} },
  subagents: { rootOf: (agent) => agent.__root ?? agent },
  logger: { info() {}, warn() {}, error() {} },
}
const mod = await import('../index.js')
mod.apply(ctx)

const created = () => handlers['agent/created'] || []
const preStep = () => handlers['agent/pre-step'] || []

const sections = []
function mkAgent(id) {
  const agent = {
    id,
    session: null,
    ctx: {
      systemPrompt: { section: (s) => { sections.push({ agent: id, ...s }); return () => {} } },
      on: (evt, fn) => { agent._on = fn; return () => {} },
    },
  }
  return agent
}
const ev = (seq, type, data) => ({ seq, type, data })
const firePre = (agent) => { for (const h of preStep()) h({ agent }) }

console.log('[1] 两个根会话各自懒初始化一次')
const A = mkAgent('sess-A')
const B = mkAgent('sess-B')
for (const h of created()) h({ agent: A })
for (const h of created()) h({ agent: B })
ok('created 阶段不挂 section', sections.length === 0)
A.session = { id: 'sess-A', header: { cwd: tmp }, firstLiveSeq: 0, log: [] }
B.session = { id: 'sess-B', header: { cwd: tmp }, firstLiveSeq: 0, log: [] }
firePre(A); firePre(A); firePre(A)
firePre(B)
ok('A 恰好 1 份', sections.filter((s) => s.agent === 'sess-A').length === 1, String(sections.length))
ok('B 恰好 1 份', sections.filter((s) => s.agent === 'sess-B').length === 1)
ok('section 名与 order', sections.every((s) => s.name === 'memory-l1' && s.order === 5))
ok('含 L1 正文', sections[0].text.includes('规则甲'))

console.log('[2] 子代理不挂 section')
const C = mkAgent('sub-C')
C.__root = A
for (const h of created()) h({ agent: C })
C.session = { id: 'sub-C', header: { cwd: tmp }, firstLiveSeq: 0, log: [] }
firePre(C); firePre(C)
ok('子代理 0 份', sections.filter((s) => s.agent === 'sub-C').length === 0, String(sections.length))

console.log('[3] 并发不串写：A/B 各落各的缓冲')
A.session.log = [
  ev(1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'A 会话的第一轮问题，够长' }] }),
  ev(2, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'A 会话的第一轮回答，也够长。' }] } }),
  ev(3, 'turn/end', { turn: 1 }),
]
B.session.log = [
  ev(1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'B 会话的另一轮问题，够长' }] }),
  ev(2, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'B 会话的另一轮回答，也够长。' }] } }),
  ev(3, 'turn/end', { turn: 1 }),
]
A._on(A.session)
B._on(B.session)
const fa = path.join(mem, 'buffer', 'sess-A.jsonl')
const fb = path.join(mem, 'buffer', 'sess-B.jsonl')
ok('A 文件存在', fs.existsSync(fa))
ok('B 文件存在', fs.existsSync(fb))
const ra = fs.readFileSync(fa, 'utf8').trim().split('\n').map(JSON.parse)
const rb = fs.readFileSync(fb, 'utf8').trim().split('\n').map(JSON.parse)
ok('A 只有自己的记录', ra.length === 1 && ra[0].user.includes('A 会话'))
ok('B 只有自己的记录', rb.length === 1 && rb[0].user.includes('B 会话'))
ok('dedupeKey 带 sessionId', ra[0].dedupeKey === 'sess-A:3' && rb[0].dedupeKey === 'sess-B:3')
ok('重复 pre-step 后 section 数不变', sections.length === 2, String(sections.length))

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
