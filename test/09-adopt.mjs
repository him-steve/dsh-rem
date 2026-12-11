// 已有记忆的母体不能被「初始化」；别人的 AGENTS.md 不能被静默追加
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-home-'))
process.env.DSH_HOME = HOME

const mem = await import('../core/mem.mjs')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log('  PASS ' + name)
  } else {
    fail++
    console.log('  FAIL ' + name + (extra ? '  → ' + extra : ''))
  }
}

function mkRoot(name) {
  const r = path.join(os.tmpdir(), name + '-' + Date.now())
  fs.rmSync(r, { recursive: true, force: true })
  fs.mkdirSync(r, { recursive: true })
  return r
}

// ── A. 母体：已经有 L1/L2/L3 和自己的 AGENTS.md ──────────────────
console.log('[1] 已有记忆的工作区 → 只接管')
const mother = mkRoot('mother')
const mdir = path.join(mother, 'memory')
fs.mkdirSync(mdir, { recursive: true })
fs.writeFileSync(path.join(mdir, 'L1_CORE_MEMORY.md'), '# 我的规矩\n\n- 别哄我。\n', 'utf8')
fs.writeFileSync(path.join(mdir, 'L2_KNOWLEDGE.md'), '# L2\n\n## 一、设备\n\n- 路由器 192.0.2.1\n', 'utf8')
fs.writeFileSync(path.join(mdir, 'L3_ARCHIVE_MEMORY.md'), '# L3\n\n## 2026-11-01 换路由器\n\n- 理由是旧的不稳。\n', 'utf8')
const motherAgents = '# 工作区记忆\n\n- 自称本鲸。\n'
fs.writeFileSync(path.join(mother, 'AGENTS.md'), motherAgents, 'utf8')
const before = fs.readFileSync(path.join(mother, 'AGENTS.md'), 'utf8')

const r1 = mem.init({ root: mother })
ok('mode = adopt', r1.mode === 'adopt', r1.mode)
ok('认出已有记忆', r1.existing && r1.existing.existing === true)
ok('数到 1 条 L2 事实', r1.existing.l2Facts === 1, String(r1.existing.l2Facts))
ok('数到 1 段 L3', r1.existing.l3Sections === 1, String(r1.existing.l3Sections))
ok('没建任何文件', r1.created.length === 0, JSON.stringify(r1.created))
ok('AGENTS.md 一个字没动', fs.readFileSync(path.join(mother, 'AGENTS.md'), 'utf8') === before)
ok('没摆全量扫描提示', r1.onboarding && r1.onboarding.pending === false, JSON.stringify(r1.onboarding))
ok('没往 scripts 塞副本', !fs.existsSync(path.join(mdir, 'scripts', 'mem.mjs')))
ok('L1 没被模板覆盖', fs.readFileSync(path.join(mdir, 'L1_CORE_MEMORY.md'), 'utf8').includes('别哄我'))

console.log('[2] 接管后 build 不擅自追加')
const b1 = mem.build({ root: mother })
ok('build 返回 needs-permission', b1.action === 'needs-permission', b1.action)
ok('AGENTS.md 还是原样', fs.readFileSync(path.join(mother, 'AGENTS.md'), 'utf8') === before)

console.log('[3] 显式同意后才追加')
const b2 = mem.build({ root: mother, allowAppend: true })
ok('build 追加了', b2.action === 'appended', b2.action)
const after = fs.readFileSync(path.join(mother, 'AGENTS.md'), 'utf8')
ok('原有内容还在', after.startsWith('# 工作区记忆'))
ok('记忆段进来了', after.includes('dsh-memory-layers:begin'))

// ── B. 新工作区，但 AGENTS.md 已经有别的内容 ────────────────────
console.log('[4] 全新工作区 + 已有 AGENTS.md → 不擅自追加')
const fresh = mkRoot('fresh')
const freshAgents = '# 项目说明\n\n- 这是别的插件写的。\n'
fs.writeFileSync(path.join(fresh, 'AGENTS.md'), freshAgents, 'utf8')
const r2 = mem.init({ root: fresh })
ok('不是 adopt', r2.mode !== 'adopt', String(r2.mode))
ok('AGENTS.md 没被动', fs.readFileSync(path.join(fresh, 'AGENTS.md'), 'utf8') === freshAgents)
ok('init 报了 needs-permission', r2.agents.action === 'needs-permission', r2.agents.action)
const r2b = mem.init({ root: fresh })
ok('再跑一次还是不写', fs.readFileSync(path.join(fresh, 'AGENTS.md'), 'utf8') === freshAgents)
const b3 = mem.build({ root: fresh, allowAppend: true })
ok('同意后才写', b3.action === 'appended', b3.action)

// ── C. 干净工作区照常初始化 ─────────────────────────────────────
console.log('[5] 干净工作区照常建')
const clean = mkRoot('clean')
const r3 = mem.init({ root: clean })
ok('mode 不是 adopt', r3.mode === undefined, String(r3.mode))
ok('建了 L1', fs.existsSync(path.join(clean, 'memory', 'L1_CORE_MEMORY.md')))
ok('AGENTS.md 新建', r3.agents.action === 'created', r3.agents.action)

console.log('[6] 装 → 卸 → 装（重装三遍）不留痕')
const re = mkRoot('reinstall')
mem.init({ root: re })
mem.build({ root: re })
const snap1 = fs.readFileSync(path.join(re, 'AGENTS.md'), 'utf8')
mem.init({ root: re })
mem.build({ root: re })
mem.init({ root: re })
mem.build({ root: re })
const snap3 = fs.readFileSync(path.join(re, 'AGENTS.md'), 'utf8')
ok('三次之后 AGENTS.md 字节不变', snap1 === snap3)
ok('只有一个记忆段', (snap3.match(/dsh-memory-layers:begin/g) || []).length === 1)

console.log('[7] 文件里已经有两段 → 合并成一段')
const two = mkRoot('twoblocks')
mem.init({ root: two })
const base = fs.readFileSync(path.join(two, 'AGENTS.md'), 'utf8')
const dup = base + String.fromCharCode(10) + base
fs.writeFileSync(path.join(two, 'AGENTS.md'), dup, 'utf8')
const b4 = mem.build({ root: two })
const merged = fs.readFileSync(path.join(two, 'AGENTS.md'), 'utf8')
ok('build 报 replaced', b4.action === 'replaced', b4.action)
ok('只剩一段', (merged.match(/dsh-memory-layers:begin/g) || []).length === 1)

console.log('[8] 老版本状态文件（没有 steps）不再催装')
const legacy = mkRoot('legacy')
fs.mkdirSync(path.join(legacy, 'memory'), { recursive: true })
fs.writeFileSync(path.join(legacy, 'memory', 'L1_CORE_MEMORY.md'), '# L1' + String.fromCharCode(10), 'utf8')
fs.writeFileSync(path.join(legacy, 'memory', 'L2_KNOWLEDGE.md'), '# L2' + String.fromCharCode(10) + String.fromCharCode(10) + '- 一条事实' + String.fromCharCode(10), 'utf8')
fs.writeFileSync(path.join(legacy, 'memory', '.onboarding.json'), JSON.stringify({ fullScan: 'done' }), 'utf8')
const st = mem.onboardingState({ root: legacy })
ok('pending = false', st.pending === false, JSON.stringify(st.pendingSteps))
ok('不再列出安装项', st.pendingSteps.length === 0, JSON.stringify(st.pendingSteps))


console.log('[9] 有记忆但缺状态文件：build 不催装')
const noState = mkRoot('nostate')
mem.init({ root: noState })
fs.writeFileSync(path.join(noState, 'memory', 'L2_KNOWLEDGE.md'), '## 一、设备' + String.fromCharCode(10) + String.fromCharCode(10) + '- NAS：192.0.2.9' + String.fromCharCode(10), 'utf8')
fs.rmSync(path.join(noState, 'memory', '.onboarding.json'))
mem.build({ root: noState })
const agents9 = fs.readFileSync(path.join(noState, 'AGENTS.md'), 'utf8')
const st9 = mem.onboardingState({ root: noState })
ok('AGENTS.md 里没有首启提示', !/记忆还差几步安装|记忆还没装完|首启未完成/.test(agents9))
ok('状态按已接管记', st9.pending === false && st9.adopted === true, JSON.stringify({ p: st9.pending, a: st9.adopted }))

console.log('')
console.log('结果：' + pass + ' 通过，' + fail + ' 失败')
process.exit(fail ? 1 : 0)
