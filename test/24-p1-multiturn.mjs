// P1 多轮增量：Turn1 纯对话 → Turn2 带工具调用；重扫不重复、正文不混工具 JSON
import { createCollector } from '../src/collector.mjs'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}

const ev = (seq, type, data) => ({ seq, type, data })

const log = [
  ev(1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '第一轮：你好，这一句足够长了' }] }),
  ev(2, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: '第一轮回答：你好，也足够长了。' }] } }),
  ev(3, 'turn/end', { turn: 1 }),
  ev(4, 'turn/start', { turn: 2 }),
  ev(5, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '第二轮：跑一下命令看看' }] }),
  ev(6, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: '我先查一下。' }, { type: 'tool_call', name: 'pwsh' }] } }),
  ev(7, 'tool/call', { name: 'pwsh', arguments: '{"command":"Write-Output p2tool"}' }),
  ev(8, 'tool/result', { output: 'p2tool' }),
  ev(9, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: '查到了：p2tool' }] } }),
  ev(10, 'turn/end', { turn: 2 }),
]

console.log('[1] 两轮各落一条')
const recs = []
const c = createCollector({ sessionId: 's1', firstLiveSeq: 0, write: (r) => recs.push(r) })
for (const e of log) c.onEvent(e)
ok('恰好 2 条', recs.length === 2, JSON.stringify(recs.map((r) => r.dedupeKey)))
ok('序号为各自 turn/end', recs[0].seq === 3 && recs[1].seq === 10)
ok('dedupeKey 唯一', new Set(recs.map((r) => r.dedupeKey)).size === 2)

console.log('[2] Turn2 正文合并、工具 JSON 不混入')
const t2 = recs[1]
ok('含工具前发言', t2.assistant.includes('我先查一下'), t2.assistant)
ok('含工具后回答', t2.assistant.includes('查到了'), t2.assistant)
ok('不含 tool_call', !t2.assistant.includes('tool_call') && !t2.assistant.includes('Write-Output'), t2.assistant)
ok('用户文本只出现一次', (t2.user.match(/第二轮/g) || []).length === 1, t2.user)

console.log('[3] 全量重扫（模拟 session/event 每次带整段 log）不重复')
const before = recs.length
for (const e of log) c.onEvent(e)
for (const e of log) c.onEvent(e)
ok('重扫后仍 2 条', recs.length === before, String(recs.length))

console.log('[4] firstLiveSeq 拦截继承历史（resume/fork）')
const recs2 = []
const c2 = createCollector({ sessionId: 's2', firstLiveSeq: 21, write: (r) => recs2.push(r) })
for (const e of log) c2.onEvent(e) // 全部 <= 10，应全部忽略
ok('历史事件不落盘', recs2.length === 0)
c2.onEvent(ev(22, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '续聊：新的一轮问题' }] }))
c2.onEvent(ev(23, 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: '续聊回答，也足够长了。' }] } }))
c2.onEvent(ev(24, 'turn/end', { turn: 5 }))
ok('新事件正常落盘', recs2.length === 1 && recs2[0].seq === 24)

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
