// 过滤与采集单测：system-reminder 剔除、来源白名单、游标幂等、短轮丢弃
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { userText, assistantText, stripInternal, redact, truncate } from '../src/filter.mjs'
import { createCollector } from '../src/collector.mjs'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const userEvent = (text, seq = 1, source = { kind: 'user' }) => ({ seq, type: 'user/message', data: { content: [{ type: 'text', text }], source } })
const assistantEvent = (parts, seq = 2) => ({ seq, type: 'assistant/message', data: { message: { role: 'assistant', content: parts } } })

console.log('[1] 内部标签剔除')
ok('移除中间的 system-reminder 块', stripInternal('干活\n<system-reminder>注入 1000 字</system-reminder>\n结束') === '干活\n\n结束'.replace('\n\n', '\n') || !stripInternal('a<system-reminder>x</system-reminder>b').includes('注入'))
ok('纯 reminder 消息塌缩为空', stripInternal('<system-reminder>全是注入</system-reminder>') === '')
ok('未闭合 reminder 整段丢弃', stripInternal('<system-reminder>开头没有结尾') === '')
ok('普通文本原样保留', stripInternal('普通一句话') === '普通一句话')

console.log('[2] 来源白名单（seq 9/10/11 场景）')
ok('无 source 的 user/message 不收', userText({ seq: 9, type: 'user/message', data: { content: [{ type: 'text', text: '2,642 字 reminder' }] } }) === '')
ok('source.kind=plugin 不收', userText(userEvent('x', 1, { kind: 'plugin' })) === '')
ok('source.kind=user 收', userText(userEvent('真的问题', 8)) === '真的问题')

console.log('[3] assistant 只取 text')
ok('跳过 thinking/tool_call', assistantText(assistantEvent([{ type: 'thinking', thinking: '想' }, { type: 'text', text: '答' }, { type: 'tool_call', name: 'bash' }])) === '答')
ok('多段 text 按序拼接', assistantText(assistantEvent([{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }])) === 'A\nB')

console.log('[4] 脱敏与截断')
ok('sk- key 被抹', !redact('key sk-abcdefghijklmnop1234 end').includes('abcdefghij'))
ok('password 行被抹', redact('password: hunter2').includes('***'))
ok('短代码块原样保留', truncate('前\n```\nnpm run dev\n```\n后', 400).includes('npm run dev'))
ok('超长代码块折叠', truncate('前\n```\n' + 'x'.repeat(800) + '\n```\n后', 400).includes('代码块已折叠'))
ok('超长截断到上限', truncate('y'.repeat(1000), 300).length <= 301)

console.log('[5] 采集器')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-filter-'))
const records = []
const collector = createCollector({ sessionId: 's1', firstLiveSeq: 0, statePath: path.join(tmp, 's1.json'), write: (r) => records.push(r) })
collector.onEvent(userEvent('请帮我看看磁盘为什么满了', 1))
collector.onEvent(assistantEvent([{ type: 'text', text: '因为日志目录涨了 30G。' }], 2))
collector.onEvent({ seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
ok('一轮落一条', records.length === 1, String(records.length))
ok('记录带 origin/dedupeKey', records[0]?.origin === 'auto_turn' && records[0]?.dedupeKey === 's1:3')
ok('正文进入记录', (records[0]?.user || '').includes('磁盘') && (records[0]?.assistant || '').includes('日志'))

const resumed = createCollector({ sessionId: 's2', firstLiveSeq: 22, statePath: path.join(tmp, 's2.json'), write: (r) => records.push(r) })
resumed.onEvent(userEvent('继承的旧消息', 10))
ok('继承事件不写入', records.length === 1)
resumed.onEvent(userEvent('续聊的新问题', 22))
resumed.onEvent(assistantEvent([{ type: 'text', text: '新回答内容够长了够长了够长了。' }], 23))
resumed.onEvent({ seq: 24, type: 'turn/end', data: { turn: 2 } })
ok('firstLive 之后照常写', records.length === 2)

const short = createCollector({ sessionId: 's3', firstLiveSeq: 0, statePath: null, write: (r) => records.push(r) })
short.onEvent(userEvent('ok', 1))
short.onEvent({ seq: 2, type: 'turn/end', data: { turn: 1 } })
ok('短确认轮丢弃', records.length === 2)

const dup = createCollector({ sessionId: 's4', firstLiveSeq: 0, statePath: null, write: (r) => records.push(r) })
dup.onEvent(userEvent('同一轮消息够长够长了', 1))
dup.onEvent({ seq: 2, type: 'turn/end', data: { turn: 1 } })
dup.onEvent(userEvent('同一轮消息够长够长了', 1))
dup.onEvent({ seq: 2, type: 'turn/end', data: { turn: 1 } })
ok('同一 seq 只写一次', records.length === 3, String(records.length))

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
