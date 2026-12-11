import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import * as mem from '../core/mem.mjs'

// 用临时 DSH_HOME：这台机器上跑测试不应该去读真实会话库（否则首启分流会去摆全量扫描提示）
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-home-'))

const ROOT = path.join(os.tmpdir(), 'memtest')
fs.rmSync(ROOT, { recursive: true, force: true })
fs.mkdirSync(ROOT, { recursive: true })

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`) }
  else { fail++; console.log(`  FAIL ${name} ${extra}`) }
}
function throws(name, fn, code) {
  try { fn(); fail++; console.log(`  FAIL ${name} 没抛错`) }
  catch (e) {
    if (!code || e.code === code) { pass++; console.log(`  PASS ${name} → ${e.code}`) }
    else { fail++; console.log(`  FAIL ${name} 错误码是 ${e.code}，期望 ${code}: ${e.message}`) }
  }
}

console.log('\n[1] 无 root / 相对路径')
throws('status 无 root', () => mem.status({}), 'NO_ROOT')
throws('status 相对 root', () => mem.status({ root: 'relative/path' }), 'BAD_ROOT')

console.log('\n[2] init')
const r1 = mem.init({ root: ROOT })
ok('创建了 4 层', ['L0_RECENT.md','L1_CORE_MEMORY.md','L2_KNOWLEDGE.md','L3_ARCHIVE_MEMORY.md'].every(f => r1.created.includes(f)))
ok('创建了 scripts/mem.mjs', fs.existsSync(path.join(ROOT,'memory','scripts','mem.mjs')))
ok('创建了 .gitignore', fs.existsSync(path.join(ROOT,'memory','.gitignore')))
ok('创建了 TOPICS.md', fs.existsSync(path.join(ROOT,'memory','TOPICS.md')))
ok('AGENTS.md 被创建', r1.agents.action === 'created' && fs.existsSync(path.join(ROOT,'AGENTS.md')))

const r2 = mem.init({ root: ROOT })
ok('二次 init 全跳过', r1.created.length > 0 && r2.created.length === 0, JSON.stringify(r2.created))
ok('AGENTS.md 二次不覆盖', ['unchanged','present','kept'].includes(r2.agents.action))

console.log('\n[3] 幂等：空文件不被当不存在')
fs.writeFileSync(path.join(ROOT,'memory','L0_RECENT.md'), '', 'utf8')
const r3 = mem.init({ root: ROOT })
ok('0 字节 L0 未被重写', !r3.created.includes('L0_RECENT.md'))

console.log('\n[4] append')
const a1 = mem.append({ root: ROOT, text: 'NAS 叫 home-nas，192.0.2.10' })
ok('默认进缓冲', a1.layer === 'buffer' && a1.lines === 1)
mem.append({ root: ROOT, text: '讨厌「作为一个AI」开场白' })
throws('l1 被拒', () => mem.append({ root: ROOT, text: 'x', layer: 'l1' }), 'L1_REFUSED')
throws('空内容被拒', () => mem.append({ root: ROOT, text: '   ' }), 'EMPTY')

const a2 = mem.append({ root: ROOT, text: '片单在 /volume1/media/watchlist.md', layer: 'l2' })
ok('l2 直写', a2.layer === 'l2' && a2.bytes > 0)
const a3 = mem.append({ root: ROOT, text: '装机清单见 topics/电脑装机.md', layer: 'l0' })
ok('l0 写进 ## 近期', a3.layer === 'l0')

console.log('\n[5] recall')
const q1 = mem.recall({ root: ROOT, query: 'watchlist' })
ok('命中 L2', q1.hits.length > 0 && q1.hits[0].file === 'L2_KNOWLEDGE.md', JSON.stringify(q1.hits))
const q2 = mem.recall({ root: ROOT, query: '不存在的关键词zzz' })
ok('未命中返回 topics 字段', q2.hits.length === 0 && Array.isArray(q2.topics))

console.log('\n[6] topics')
fs.mkdirSync(path.join(ROOT,'memory','topics'), { recursive: true })
fs.writeFileSync(path.join(ROOT,'memory','topics','电脑装机.md'), '# 2026 主力机装机清单\n\n主板 B650，CPU 7800X3D\n', 'utf8')
const tr = mem.rebuildTopics({ root: ROOT })
ok('TOC 生成', tr.count === 1 && fs.readFileSync(path.join(ROOT,'memory','TOPICS.md'),'utf8').includes('2026 主力机装机清单'))
const q3 = mem.recall({ root: ROOT, query: '7800X3D' })
ok('topics 正文可搜', q3.hits.some(h => h.file.includes('topics')))

console.log('\n[7] dream + commit')
const d1 = mem.dream({ root: ROOT })
ok('dream 有 digest', /^[0-9a-f]{12}$/.test(d1.buffer.digest))
ok('dream 列出 2 条缓冲', d1.buffer.lines.length === 2, JSON.stringify(d1.buffer.lines))
ok('dream 列出 L0 条目', d1.l0.lines.length >= 1)
ok('due 为真（从未整理）', d1.due === true)

const c1 = mem.commit({
  root: ROOT,
  digest: d1.buffer.digest,
  l3Summary: '- 结论：NAS 是 home-nas\n- 理由：主人口述\n- 后果：未登录核实',
  l2Append: [{ section: '## 二、环境与外部依赖', lines: ['- 家用 NAS：home-nas / 192.0.2.10'] }],
})
ok('commit 成功', c1.ok === true)
ok('L3 有整理', fs.readFileSync(path.join(ROOT,'memory','L3_ARCHIVE_MEMORY.md'),'utf8').includes('整理'))
ok('L2 追加成功', c1.l2[0] && c1.l2[0].added === 1, JSON.stringify(c1.l2))
ok('缓冲已清空', fs.readFileSync(path.join(ROOT,'memory','temp_new_memory.log'),'utf8').trim() === '')
ok('.last-dream 已写', fs.existsSync(path.join(ROOT,'memory','.last-dream')))
ok('归档了 buffer', c1.archived.some(f => f.includes('-buffer.log')))
ok('归档了 L0', c1.archived.some(f => f.includes('L0_RECENT.md')))

console.log('\n[8] commit 并发保护')
mem.append({ root: ROOT, text: '新写的一条' })
throws('digest 过期被拒', () => mem.commit({ root: ROOT, digest: d1.buffer.digest, l3Summary: 'x' }), 'BUFFER_CHANGED')
throws('无 digest 被拒', () => mem.commit({ root: ROOT, l3Summary: 'x' }), 'NO_DIGEST')

console.log('\n[9] l2Append 边界')
const d2 = mem.dream({ root: ROOT })
const c2 = mem.commit({
  root: ROOT,
  digest: d2.buffer.digest,
  l3Summary: '- 一条',
  l2Append: [{ section: '## 不存在的节', lines: ['- x'] }],
})
ok('不存在的节被跳过并报错', c2.l2[0] && c2.l2[0].error, JSON.stringify(c2.l2))

console.log('\n[10] status')
const s = mem.status({ root: ROOT })
ok('四层都在', s.layers.every(l => l.exists))
ok('L1 有预算', s.layers.find(l=>l.id==='l1').budget === 1800)
ok('缓冲 0 条', s.buffer.lines === 0)
ok('整理日期已记', !!s.dream.lastAt)
ok('原文目录统计存在', typeof s.raw.count === 'number')

console.log('\n[11] L1 超预算')
fs.writeFileSync(path.join(ROOT,'memory','L1_CORE_MEMORY.md'), '啊'.repeat(1200), 'utf8')
const s2 = mem.status({ root: ROOT })
ok('L1 超预算被发现', s2.layers.find(l=>l.id==='l1').over === true)

console.log(`\n结果：${pass} 通过，${fail} 失败\n`)
process.exit(fail ? 1 : 0)
