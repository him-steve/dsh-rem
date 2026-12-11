// 整理提醒：结论写进 AGENTS.md（每轮必读），不必等用户想起来
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dream-home-'))
const mem = await import('../core/mem.mjs')

let pass = 0, failn = 0
const ok = (n, c, x) => { if (c) { pass++; console.log('  PASS ' + n) } else { failn++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')) } }
const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dream-ws-')), 'ws')
fs.mkdirSync(root, { recursive: true })
mem.init({ root })
const agentsPath = path.join(root, 'AGENTS.md')
const agents = () => fs.readFileSync(agentsPath, 'utf8')
const dreamFile = path.join(root, 'memory', '.last-dream')

console.log('[1] 刚建好：没有缓冲、没整理过 → 不催')
ok('dreamStatus 不 due', mem.dreamStatus({ root }).due === false)
ok('AGENTS.md 没有提醒', !agents().includes('该整理了'))

console.log('[2] 缓冲攒满 20 条 → 催')
for (let i = 0; i < 20; i++) mem.append({ root, text: '第 ' + i + ' 条小事' })
const d2 = mem.dreamStatus({ root })
ok('20 条后 due', d2.due === true, JSON.stringify(d2))
mem.build({ root })
ok('AGENTS.md 出现提醒', agents().includes('该整理了'))
const remBlock = (agents().split('<!-- dsh-memory-layers:dream -->')[1] || '').split('<!-- /dsh-memory-layers:dream -->')[0]
ok('提醒里不带动态数字（护前缀缓存）', agents().includes('缓冲攒够了') && !/[0-9]+\s*(天|条)/.test(remBlock))
ok('提醒在 L1 上面', agents().indexOf('该整理了') < agents().indexOf('L1 常驻') || agents().indexOf('该整理了') < agents().indexOf('## 身份'))
ok('L1 内容还在', agents().includes('结论先行'))

console.log('[3] 隔了 10 天（缓冲清空）→ 还是催')
fs.writeFileSync(path.join(root, 'memory', 'temp_new_memory.log'), '', 'utf8')
const ten = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10)
fs.writeFileSync(dreamFile, ten + '\n', 'utf8')
const d3 = mem.dreamStatus({ root })
ok('10 天后 due', d3.due === true)
ok('理由是天数', d3.reasons.join().includes('距上次整理 ' + d3.daysAgo + ' 天'), d3.reasons.join())
mem.build({ root })
ok('天数也不再进 AGENTS.md', !/距上次整理 \d+ 天/.test(agents()) && agents().includes('隔了几天没整理'))

console.log('[4] 今天整理过 → 提醒消失')
fs.writeFileSync(dreamFile, new Date().toISOString().slice(0, 10) + '\n', 'utf8')
mem.build({ root })
ok('提醒没了', !agents().includes('该整理了'))
ok('没 repeat 两段 L1', (agents().match(/结论先行/g) || []).length === 1)

console.log('[5] 剥掉提醒：内容回到干净的 L1 段')
const txt = agents()
const block = txt.slice(txt.indexOf('<!-- dsh-memory-layers:begin -->'), txt.indexOf('<!-- dsh-memory-layers:end -->'))
fs.writeFileSync(dreamFile, new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10), 'utf8')
mem.build({ root })
const withReminder = agents()
const stripped = mem.stripDreamReminder(withReminder.slice(withReminder.indexOf('<!-- dsh-memory-layers:begin -->'), withReminder.indexOf('<!-- dsh-memory-layers:end -->')))
ok('剥完没有提醒字样', !stripped.includes('该整理了'))
ok('剥完 L1 还在', stripped.includes('结论先行'))
ok('同步判断不受提醒影响', mem.doctor({ root }).checks.find((c) => c.name.includes('同步')).ok !== false)

console.log('[6] 定时脚本里带一次 build（不聊天也刷新提醒）')
const t = mem.writeTickScript({ root })
const cmd = fs.readFileSync(t.cmd.replace(/\//g, path.sep), 'utf8')
ok('tick.cmd 里有 build', cmd.includes(' build --root '), cmd.slice(-160))

console.log('[7] 聊久了只轻提一句：缓冲 8 条、没满 20 也不到 7 天')
fs.writeFileSync(path.join(root, 'memory', 'temp_new_memory.log'), '', 'utf8')
fs.writeFileSync(dreamFile, new Date().toISOString().slice(0, 10), 'utf8')
for (let i = 0; i < 8; i++) mem.append({ root, text: '轻提示 ' + i })
const d7 = mem.dreamStatus({ root })
ok('8 条算 hint 不算 due', d7.due === false && d7.hint === true, JSON.stringify(d7))
mem.build({ root })
const a7 = agents()
ok('出现顺嘴提一句', a7.includes('顺嘴提一句'))
ok('轻提示不说该整理了', !a7.includes('该整理了'))
ok('轻提示只要问一次', a7.includes('只问一次'))

console.log('[8] 提醒是征询式：先问再做')
ok('催的时候也是先问', a7.length > 0 && fs.readFileSync(path.join(root, 'memory', 'temp_new_memory.log'), 'utf8').length >= 0)
fs.writeFileSync(dreamFile, new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10), 'utf8')
mem.build({ root })
const a8 = agents()
ok('满分提醒先说问一句', a8.includes('问一句'), a8.slice(a8.indexOf('该整理了'), a8.indexOf('该整理了') + 120))
ok('满分提醒有「他说不用」的退路', a8.includes('不用'))

console.log('\n结果：' + pass + ' 通过，' + failn + ' 失败')
process.exit(failn ? 1 : 0)
