// 首启强制引导 + 全量扫描推进 回归
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const P = '../core/'
const mem = await import(P + 'mem.mjs')
const archive = await import(P + 'archive.mjs')

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  PASS ' + name) }
  else { failn++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onb-'))
const root = path.join(tmp, 'ws')
fs.mkdirSync(root, { recursive: true })

// 临时 DSH_HOME + 3 个 48 小时前的假会话 = 「老用户迁移」现场
process.env.DSH_HOME = tmp
const { seedOldSessions } = await import('./seed-old.mjs')
const sdir = seedOldSessions(tmp, 3, root)
const copied = [{}, {}, {}]

console.log('[1] init 挂上强制提示')
const r0 = mem.init({ root })
const agents1 = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')
ok('AGENTS.md 有强制提示', agents1.includes('记忆还没装完'))
ok('提示在记忆段顶部（marker 之后）', agents1.indexOf('记忆还没装完') > agents1.indexOf('dsh-memory-layers:begin'))
ok('init 返回 onboarding.pending', r0.onboarding && r0.onboarding.pending === true, JSON.stringify(r0.onboarding))
ok('.onboarding.json 已落盘', fs.existsSync(path.join(root, 'memory', '.onboarding.json')))

console.log('[2] build 反复跑提示不会重复')
mem.build({ root })
mem.build({ root })
const agents2 = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')
ok('提示只出现一次', (agents2.match(/记忆还没装完/g) || []).length === 1)

console.log('[3] 全量扫描能推进（>1 个会话时不会被卡住）')
const s1 = archive.scanState({ root, sessionsDir: sdir })
ok('scanState 数到 3 个会话', s1.total === 3 && s1.remaining === 3, JSON.stringify(s1))
const a1 = archive.archiveSessions({ root, sessionsDir: sdir, maxSessions: 1 })
ok('第一轮只处理 1 个', a1.files.length === 1, JSON.stringify({ f: a1.files.length, rem: a1.remaining }))
ok('第一轮后还剩 2 个', a1.remaining === 2, String(a1.remaining))
let guard = 0
let last = a1
while (last.remaining > 0 && guard++ < 5) {
  last = archive.archiveSessions({ root, sessionsDir: sdir, maxSessions: 1 })
}
ok('扫完 remaining 归零', last.remaining === 0, String(last.remaining))
const a3 = archive.archiveSessions({ root, sessionsDir: sdir, maxSessions: 1 })
ok('再扫不重复导出', a3.files.length === 0 && a3.remaining === 0, JSON.stringify({ f: a3.files.length, rem: a3.remaining }))

console.log('[4] 全零后收尾摘提示')
const rawDir = path.join(root, 'memory', 'L3_RAW')
if (fs.existsSync(rawDir)) {
  for (const f of fs.readdirSync(rawDir)) {
    const t = mem.triage({ root, maxPending: 50 })
    mem.triageCommit({ root, digest: t.buffer.digest, l3Summary: '测试归档', l2Append: [], keepL0: true, sessions: [f] })
  }
}
const pend = mem.triageState({ root, maxPending: 1 }).pendingTotal
ok('原文台账已清空', pend === 0, String(pend))
const stAfterScan = mem.onboardingState({ root })
ok('扫描完了但安装没做，仍算未完成（自检）', stAfterScan.pending === true && stAfterScan.pendingSteps.length === 3, JSON.stringify(stAfterScan.pendingSteps))
mem.backup({ root })
mem.doctor({ root })
mem.writeTickScript({ root })
mem.markOnboarding({ root, patch: { steps: { backup: 'done', doctor: 'done', tick: 'done' } } })
mem.completeOnboarding({ root })
const agents3 = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')
ok('提示已从 AGENTS.md 摘掉', !agents3.includes('记忆还没装完'))
ok('L1 内容还在', agents3.includes('全局核心记忆') || agents3.length > 100)
ok('onboarding 标记为不 pending', mem.onboardingState({ root }).pending === false)

console.log('[5] reset 能把提示装回来')
mem.markOnboarding({ root, patch: { fullScan: 'pending', doneAt: null, remaining: null } })
mem.build({ root })
const agents4 = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8')
ok('提示回来了', agents4.includes('记忆还没装完'))

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log('\n结果：' + pass + ' 通过，' + failn + ' 失败')
process.exit(failn ? 1 : 0)
