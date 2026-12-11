// P1 插件外壳：4 工具注册、guard、/memory 命令、L1 section、自动采集落盘
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-plugin-'))
const mem = path.join(tmp, 'memory')
fs.mkdirSync(path.join(mem, 'buffer'), { recursive: true })
fs.writeFileSync(path.join(mem, 'L1_CORE_MEMORY.md'), '# L1\n- 规则甲\n- 规则乙\n- 规则丙\n')
fs.writeFileSync(path.join(mem, 'GLOBAL_L1_CORE.md'), '# GLOBAL\n- 全局一条\n')
fs.writeFileSync(path.join(mem, 'L2_KNOWLEDGE.md'), '# L2\n\n## 磁盘\n- 磁盘结论一条\n')
fs.writeFileSync(path.join(mem, 'L3_ARCHIVE_MEMORY.md'), '# L3\n')

const tools = new Map()
const commands = new Map()
let guardFn = null
let createdHandler = null
const ctx = {
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  tools: {
    register: (t) => { tools.set(t.name, t); return () => {} },
    guard: (fn) => { guardFn = fn; return () => {} },
  },
  commands: { register: (def) => { commands.set(def.name, def); return () => {} } },
  on: (evt, fn) => { if (evt === 'agent/created') createdHandler = fn; return () => {} },
  subagents: { rootOf: (agent) => agent.__root ?? agent },
  logger: { info() {}, warn() {}, error() {} },
}
const mod = await import('../index.js')
mod.apply(ctx)

console.log('[1] 只注册 4 个工具')
ok('工具名集合', [...tools.keys()].sort().join(',') === 'memory_append,memory_recall,memory_status,memory_triage', [...tools.keys()].join(','))
ok('每个工具有 description 与 output', [...tools.values()].every((t) => t.description && t.output && t.output.render))

const exec = { agent: { session: { header: { cwd: tmp } } } }
console.log('[2] memory_status / append / triage')
const st = JSON.parse(await tools.get('memory_status').execute({}, exec))
ok('status 读到 L1', (st.layers || []).some((l) => String(l.file).includes('L1_CORE_MEMORY')))
ok('status 报缓冲计数', st.buffer && st.buffer.manual === 0, JSON.stringify(st.buffer))
const a1 = JSON.parse(await tools.get('memory_append').execute({ text: '插件层测试结论' }, exec))
const a2 = JSON.parse(await tools.get('memory_append').execute({ text: '插件层测试结论' }, exec))
ok('append 写入并去重', a1.ok && a1.duplicate === false && a2.duplicate === true, JSON.stringify([a1, a2]))
const prep = JSON.parse(await tools.get('memory_triage').execute({ mode: 'prep' }, exec))
ok('triage prep 有 digest', prep.ok === true && /^[0-9a-f]{64}$/.test(prep.digest), String(prep.digest).slice(0, 12))

console.log('[3] /memory 命令')
const cmd = commands.get('memory')
ok('注册了 memory 命令', !!cmd && typeof cmd.handler === 'function')
const cst = cmd.handler({ agent: { session: { header: { cwd: tmp } } }, rawInput: ' status' })
ok('命令 status 返回成功', cst.kind === 'success' && cst.text.includes('layers'), cst.text.slice(0, 80))
const cbad = cmd.handler({ agent: { session: { header: { cwd: tmp } } }, rawInput: ' nope' })
ok('未知子命令报错', cbad.kind === 'error')

console.log('[4] guard 拦 L1 直写')
const denied = guardFn({ name: 'write', arguments: { file_path: path.join(mem, 'L1_CORE_MEMORY.md'), content: 'x' }, agent: { session: { header: { cwd: tmp } } } })
const allowed = guardFn({ name: 'write', arguments: { file_path: path.join(tmp, 'notes.txt'), content: 'x' }, agent: { session: { header: { cwd: tmp } } } })
ok('写 L1 被拒', typeof denied === 'string' && denied.includes('memory_triage'), String(denied))
ok('写普通文件放行', allowed === undefined)

console.log('[5] agent/created：L1 section + 采集器')
const sections = []
const events = []
const agent = {
  id: 'sess-1',
  session: { id: 'sess-1', header: { cwd: tmp }, firstLiveSeq: 0 },
  ctx: {
    systemPrompt: { section: (s) => { sections.push(s); return () => {} } },
    on: (evt, fn) => { events.push({ evt, fn }); return () => {} },
  },
}
createdHandler(agent)
ok('created 阶段不注册 section', sections.length === 0)
ok('采集器挂上 session/event', events.some((e) => e.evt === 'session/event'))

const childAgent = { id: 'sub-1', session: { id: 'sub-1', header: { cwd: tmp }, firstLiveSeq: 0 }, ctx: { systemPrompt: { section: () => { sections.push({ child: true }) } }, on: () => () => {} } }
childAgent.__root = agent
createdHandler(childAgent)
ok('子代理不注册 L1 section', sections.filter((s) => s.child).length === 0)

events.find((e) => e.evt === 'session/event').fn({ log: [
  { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '插件采集这一轮的问题够长了' }] } },
  { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '插件采集这一轮的回答也够长了。' }] } } },
  { seq: 3, type: 'turn/end', data: { turn: 1 } },
] })
ok('user/message 后注册 L1 section', sections.length === 1 && sections[0].text.includes('规则甲'))
const sidFile = 'sess-1.jsonl'
const bufFile = path.join(mem, 'buffer', sidFile)
ok('自动轮次落盘', fs.existsSync(bufFile))
const rec = JSON.parse(fs.readFileSync(bufFile, 'utf8').trim().split('\n')[0])
ok('记录带 origin/dedupeKey', rec.origin === 'auto_turn' && rec.dedupeKey === 'sess-1:3', JSON.stringify(rec).slice(0, 120))
ok('正文被采集', rec.user.includes('插件采集') && rec.assistant.includes('回答'))

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
