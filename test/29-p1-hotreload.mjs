// P1 加固：L1 免重启热更新（每轮同步 section：文件变了才重新注册）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, failn = 0
const ok = (n, c, e) => { if (c) { pass += 1; console.log('  PASS ' + n) } else { failn += 1; console.log('  FAIL ' + n + (e ? ' :: ' + e : '')) } }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-hot-'))
const P = path.join(tmp, 'memory')
fs.mkdirSync(path.join(P, 'buffer'), { recursive: true })
fs.writeFileSync(path.join(P, 'GLOBAL_L1_CORE.md'), '# GLOBAL\n- 全局规则\n')
fs.writeFileSync(path.join(P, 'L1_CORE_MEMORY.md'), '# L1\n- 旧规则\n')
fs.writeFileSync(path.join(P, 'L0_RECENT.md'), '')
fs.writeFileSync(path.join(P, 'L2_KNOWLEDGE.md'), '# L2\n')
fs.writeFileSync(path.join(P, 'L3_ARCHIVE_MEMORY.md'), '# L3\n')

const globalHandlers = {}
const ctx = {
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  tools: { register: () => () => {}, guard: () => () => {} },
  commands: { register: () => () => {} },
  on: (name, fn) => { globalHandlers[name] = fn; return () => {} },
  subagents: { rootOf: (a) => a },
  logger: { info() {}, warn() {}, error() {} },
}

const mod = await import('../index.js')
mod.apply(ctx, { dir: P })

const sections = []
const disposed = []
const handlers = {}
const agent = {
  id: 'root-1',
  session: { id: 'root-1', header: { cwd: tmp }, firstLiveSeq: 0 },
  ctx: {
    systemPrompt: { section: (s) => { sections.push(s); return () => disposed.push(s.name) } },
    on: (name, fn) => { handlers[name] = fn; return () => {} },
  },
}
globalHandlers['agent/created'](agent)
ok('created 阶段不注册', sections.length === 0)

const fireUserMessage = () => handlers['session/event']({ log: [{ type: 'user/message', seq: 1, data: {} }] })

fireUserMessage()
ok('首次 user/message 注册并注入旧规则', sections.length === 1 && sections[0].text.includes('旧规则') && sections[0].text.includes('全局规则'), JSON.stringify(sections))
ok('section 名字正确', sections[0].name === 'memory-l1' && sections[0].order === 5)
fireUserMessage()
ok('未改动时不重复注册', sections.length === 1, 'sections=' + sections.length)

fs.writeFileSync(path.join(P, 'L1_CORE_MEMORY.md'), '# L1\n- 新规则（热更新）\n')
fireUserMessage()
ok('文件变化后重新注册', sections.length === 2, 'sections=' + sections.length)
ok('新 section 读到新文本', sections[1].text.includes('新规则（热更新）') && !sections[1].text.includes('旧规则'))
ok('旧 section 已释放', disposed.length === 1)

fireUserMessage()
ok('再次未改动不重复', sections.length === 2)

fs.writeFileSync(path.join(P, 'L1_CORE_MEMORY.md'), '')
fs.writeFileSync(path.join(P, 'GLOBAL_L1_CORE.md'), '')
fireUserMessage()
ok('全空时释放且不注册', sections.length === 2 && disposed.length === 2)

console.log('\n' + pass + ' 通过，' + failn + ' 失败')
fs.rmSync(tmp, { recursive: true, force: true })
if (failn) process.exit(1)
