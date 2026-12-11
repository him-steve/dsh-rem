// P3 防毁坏演练：在真实 memory/ 的完整副本上跑 prep → ops(add/replace/merge/archive) → commit，
// 断言未命中章节零误伤、L3 归档带时间戳、旧缓冲与 memo 归档后清空、备份可 100% 字节还原。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import * as triage from '../src/triage.mjs'
import { layerStatus } from '../src/api.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WS = path.resolve(HERE, '..', '..', '..')
const REAL = path.join(WS, 'memory')
const NL = String.fromCharCode(10)
let pass = 0, failn = 0
const ok = (n, c, e) => { if (c) { pass += 1; console.log('  PASS ' + n) } else { failn += 1; console.log('  FAIL ' + n + (e ? ' :: ' + e : '')) } }
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')
const read = (p) => fs.readFileSync(p, 'utf8')

function sectionsOf(text) {
  const lines = String(text || '').split(NL)
  const heads = []
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^##\s+(.+?)\s*$/.exec(lines[i])
    if (m) heads.push({ title: m[1].trim(), i })
  }
  const map = {}
  heads.forEach((h, k) => {
    const end = k + 1 < heads.length ? heads[k + 1].i : lines.length
    map[h.title] = lines.slice(h.i + 1, end).join(NL)
  })
  return map
}

console.log('[1] 复制真实 memory/ 到隔离副本')
const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-rehearsal-'))
const M = path.join(dest, 'memory')
fs.cpSync(REAL, M, { recursive: true })
ok('副本 L2 存在', fs.existsSync(path.join(M, 'L2_KNOWLEDGE.md')))
ok('副本 L3 存在', fs.existsSync(path.join(M, 'L3_ARCHIVE_MEMORY.md')))

const origL2 = read(path.join(M, 'L2_KNOWLEDGE.md'))
const origL3 = read(path.join(M, 'L3_ARCHIVE_MEMORY.md'))
const origL1 = read(path.join(M, 'L1_CORE_MEMORY.md'))
const origSections = sectionsOf(origL2)
fs.writeFileSync(path.join(M, 'config.json'), JSON.stringify({ extraInputs: ['memo/inbox.log'] }, null, 2))
fs.mkdirSync(path.join(M, 'memo'), { recursive: true })
fs.writeFileSync(path.join(M, 'memo', 'inbox.log'), '手机备忘 A\n手机备忘 B\n')
fs.mkdirSync(path.join(M, 'buffer'), { recursive: true })
fs.writeFileSync(path.join(M, 'buffer', 'sess-a.jsonl'),
  JSON.stringify({ ts: '2026-12-11T00:00:00Z', seq: 10, origin: 'manual', dedupeKey: 'sess-a:10', user: '演练手动结论', assistant: '' }) + '\n' +
  JSON.stringify({ ts: '2026-12-11T00:00:01Z', seq: 11, origin: 'auto_turn', dedupeKey: 'sess-a:11', user: '演练自动轮', assistant: '答复正文' }) + '\n')
// 旧版缓冲是历史迁移文件，真实工作区可能已被归档清空；演练固定写入 4 行，保证可重复
fs.writeFileSync(path.join(M, 'temp_new_memory.log'), '旧缓冲 1\n旧缓冲 2\n旧缓冲 3\n旧缓冲 4\n')
const legacyLines = 4

console.log('[2] prep')
const p = triage.prep(dest)
ok('legacy 4 条被读到', p.counts.legacy === 4, JSON.stringify(p.counts))
ok('memo 额外输入被读到', p.counts.extra === 2, JSON.stringify(p.counts))
ok('digest 非空', typeof p.digest === 'string' && p.digest.length === 64)

console.log('[3] commit + ops（add/replace/merge/archive 一次走完）')
const ops = [
  { kind: 'add', section: '自动整理', text: '演练：旧条目A' },
  { kind: 'add', section: '自动整理', text: '演练：旧条目B' },
  { kind: 'replace', section: '自动整理', oldAnchor: '演练：旧条目A', text: '演练：新条目A' },
  { kind: 'merge', section: '自动整理', oldAnchors: ['演练：新条目A', '演练：旧条目B'], text: '演练：合并条目' },
  { kind: 'archive', section: '自动整理', oldAnchor: '演练：合并条目' },
]
let r
try { r = triage.commit({ root: dest, digest: p.digest, ops }) } catch (e) { console.log('  FAIL commit 抛错 :: ' + e.message) ; failn += 1 }
ok('commit ok', !!r && r.ok === true, r ? JSON.stringify({ stamp: r.stamp }) : 'no result')
ok('5 个 op 已应用', !!r && r.applied.length === 5, r ? String(r.applied.length) : '')
fs.writeFileSync(path.join(dest, '_orig.json'), JSON.stringify({ l2: origL2, l3: origL3, l1: origL1 }))

const newL2 = read(path.join(M, 'L2_KNOWLEDGE.md'))
const newL3 = read(path.join(M, 'L3_ARCHIVE_MEMORY.md'))
const newSections = sectionsOf(newL2)

console.log('[4] 未命中的章节逐字节一致')
let untouched = 0, drifted = []
for (const [title, body] of Object.entries(origSections)) {
  if (title === '自动整理') continue
  if (newSections[title] === body) untouched += 1
  else drifted.push(title)
}
ok('原有章节全部零误伤', drifted.length === 0, JSON.stringify(drifted))
ok('至少核对到 5 个原有章节', untouched >= 5, String(untouched))

console.log('[5] L3 归档带时间戳')
ok('L3 含 3 条演练归档', (newL3.match(/演练：/g) || []).length >= 3)
ok('L3 归档带 stamp 前缀', newL3.includes(`[${r.stamp}]`), r.stamp)
ok('归档条目含原文', newL3.includes('演练：旧条目A') && newL3.includes('演练：旧条目B'))

console.log('[6] 旧缓冲与 memo：归档进 applied 且清零')
ok('legacy 文件仍在且 0 字节', fs.existsSync(path.join(M, 'temp_new_memory.log')) && read(path.join(M, 'temp_new_memory.log')) === '')
const appliedDir = path.join(M, 'applied', r.stamp)
ok('legacy 归档副本 4 行', fs.existsSync(path.join(appliedDir, 'temp_new_memory.log')) && read(path.join(appliedDir, 'temp_new_memory.log')).split(NL).filter((l) => l.trim()).length === 4)
ok('memo 原文件 0 字节', fs.existsSync(path.join(M, 'memo', 'inbox.log')) && read(path.join(M, 'memo', 'inbox.log')) === '')
ok('memo 归档副本 2 行', fs.existsSync(path.join(appliedDir, 'inbox.log')) && read(path.join(appliedDir, 'inbox.log')).split(NL).filter((l) => l.trim()).length === 2)
ok('buffer 已归档到 applied', fs.existsSync(path.join(appliedDir, 'sess-a.jsonl')))

console.log('[7] 备份可 100% 字节还原')
const bdir = r.backup
ok('备份目录存在', fs.existsSync(bdir))
const man = read(path.join(bdir, 'manifest.sha256'))
const manOk = man.split(NL).filter(Boolean).every((line) => {
  const m = /^([0-9a-f]{64})\s{2}(.+)$/.exec(line)
  if (!m) return false
  const f = path.join(bdir, m[2])
  return fs.existsSync(f) && sha(read(f)) === m[1]
})
ok('manifest 全部校验通过', manOk)
ok('备份 L2 与原始字节一致', read(path.join(bdir, 'L2_KNOWLEDGE.md')) === origL2)
ok('备份 L3 与原始字节一致', read(path.join(bdir, 'L3_ARCHIVE_MEMORY.md')) === origL3)
ok('L1 未被整理触碰', read(path.join(M, 'L1_CORE_MEMORY.md')) === origL1)
const st = layerStatus(dest)
ok('演练后 status 绿灯', st.health.ok === true && st.health.issues.length === 0, JSON.stringify(st.health.issues))

fs.rmSync(dest, { recursive: true, force: true })
console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
