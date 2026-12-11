// 首启安装四件套：快照 / 自检 / 定时脚本 / 状态机
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-home-'))
const mem = await import('../core/mem.mjs')
const archive = await import('../core/archive.mjs')

let pass = 0, failn = 0
const ok = (n, c, x) => { if (c) { pass++; console.log('  PASS ' + n) } else { failn++; console.log('  FAIL ' + n + (x ? ' :: ' + String(x).slice(0, 240) : '')) } }

const { seedOldSessions } = await import('./seed-old.mjs')
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'))
const root = path.join(base, 'ws')
fs.mkdirSync(root, { recursive: true })
seedOldSessions(process.env.DSH_HOME, 3, root)

console.log('[1] init 之后状态是未完成')
const r0 = mem.init({ root })
const st0 = mem.onboardingState({ root })
ok('pending', st0.pending === true)
ok('scan 没做完', st0.scanDone === false)
ok('安装三项待做', st0.pendingSteps.join(',') === 'backup,doctor,tick', st0.pendingSteps.join(','))
ok('AGENTS.md 里有提示', String(mem.readIfExists(path.join(root, 'AGENTS.md'))).includes('记忆还没装完'))

console.log('[2] 快照')
const b = mem.backup({ root })
ok('建在 memory_backups 下', b.dir.includes('memory_backups'), b.dir)
ok('有 MANIFEST', fs.existsSync(path.join(b.dir, 'MANIFEST.md')))
ok('拷了记忆文件', b.files >= 4 && b.bytes > 0, JSON.stringify({ f: b.files, b: b.bytes }))
const b2 = mem.backup({ root })
ok('连打两份不互相覆盖', b2.dir !== b.dir, b2.dir)

console.log('[3] 自检')
const d1 = mem.doctor({ root })
ok('有检查项', Array.isArray(d1.checks) && d1.checks.length >= 8, String(d1.checks.length))
ok('返回 ok 字段', typeof d1.ok === 'boolean')
const l3 = path.join(root, 'memory', 'L3_ARCHIVE_MEMORY.md')
fs.copyFileSync(l3, l3 + '.bak')
fs.rmSync(l3)
const d2 = mem.doctor({ root })
ok('删掉 L3 能被发现', d2.checks.some((c) => !c.ok && /L3/.test(c.name)), JSON.stringify(d2.checks.filter((c) => !c.ok).map((c) => c.name)))
fs.writeFileSync(l3, fs.readFileSync(l3 + '.bak', 'utf8'), 'utf8')

console.log('[4] 定时脚本')
const t = mem.writeTickScript({ root })
ok('cmd 存在', fs.existsSync(t.cmd), t.cmd)
ok('sh 存在', fs.existsSync(t.sh), t.sh)
ok('vbs 存在（隐藏窗口）', fs.existsSync(t.vbs) && fs.readFileSync(t.vbs, 'utf8').includes(', 0,'), t.vbs)
const cmdTxt = fs.readFileSync(t.cmd, 'utf8')
ok('cmd 是纯 ASCII', /^[\x00-\x7f]*$/.test(cmdTxt))
ok('cmd 会顺手 build', cmdTxt.includes('build'))
ok('脚本目录里放了 mem.mjs 副本', fs.existsSync(path.join(root, 'memory', 'scripts', 'mem.mjs')))

console.log('[5] 安装完成后文案消失')
mem.markOnboarding({ root, patch: { steps: { backup: 'done', doctor: 'done', tick: 'done' } } })
mem.build({ root, live: { scanRemaining: 3 } })
const mid = String(mem.readIfExists(path.join(root, 'AGENTS.md')))
ok('安装齐了但扫描没完时提示还在', mid.includes('记忆还没装完'), mid.slice(0, 120))
ok('提示里只提扫描这一项', /⏳ 全量扫描/.test(mid) && !/⏳ 打一份记忆快照/.test(mid), mid.slice(0, 200))
mem.markOnboarding({ root, patch: { fullScan: 'done', scanNeeded: true } })
mem.completeOnboarding({ root })
ok('提示摘掉了', !String(mem.readIfExists(path.join(root, 'AGENTS.md'))).includes('记忆还没装完'))
ok('L1 还在', String(mem.readIfExists(path.join(root, 'AGENTS.md'))).includes('工作区人设与偏好'))

console.log('[6] 产物自检：脚本文件被删 → 状态回退')
mem.markOnboarding({ root, patch: { steps: { tick: 'done' } } })
fs.rmSync(path.join(root, 'memory', 'scripts', 'tick.cmd'))
const st1 = mem.onboardingState({ root })
ok('tick 退回 pending', st1.steps.tick !== 'done', JSON.stringify(st1.steps))

console.log('\n结果：' + pass + ' 通过，' + failn + ' 失败')
process.exit(failn ? 1 : 0)
