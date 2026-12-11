// 生成「文件版」（不用插件的那套）：plain/ 下的 memory/ + AGENTS.md + README.md
// 单一来源：templates/ 与 plain/parts/。改东西只能改这两处，别手改生成结果。
// 跑法：ELECTRON_RUN_AS_NODE=1 "<dsh exe>" tools/make-plain.mjs

import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const TPL = path.join(ROOT, 'templates')
const PARTS = path.join(ROOT, 'plain', 'parts')
const OUT = path.join(ROOT, 'plain')

const L1_LIMIT = 1800
let wrote = 0

function read(p) {
  return fs.readFileSync(p, 'utf8')
}

function write(rel, text) {
  const dest = path.join(OUT, rel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, text, 'utf8')
  wrote++
  return { rel, bytes: Buffer.byteLength(text, 'utf8') }
}

const results = []

// L1 用文件版专用的那份（不提插件工具名），并守住字节预算
const l1 = read(path.join(PARTS, 'L1_CORE_MEMORY.file.md'))
const l1Bytes = Buffer.byteLength(l1, 'utf8')
if (l1Bytes > L1_LIMIT) {
  console.error('L1 超预算：' + l1Bytes + ' > ' + L1_LIMIT)
  process.exit(1)
}
results.push(write('memory/L1_CORE_MEMORY.md', l1))

// L2/L3/L0/recall_map 直接取模板，保证跟插件版一模一样
for (const [src, rel] of [
  ['L2_KNOWLEDGE.md', 'memory/L2_KNOWLEDGE.md'],
  ['L3_ARCHIVE_MEMORY.md', 'memory/L3_ARCHIVE_MEMORY.md'],
  ['L0_RECENT.md', 'memory/L0_RECENT.md'],
  ['recall_map.json', 'memory/recall_map.json'],
]) {
  results.push(write(rel, read(path.join(TPL, src))))
}

// 空目录与空文件占位：Git 不会提交空目录，没占位的话拷过去会缺
results.push(write('memory/L3_RAW/.gitkeep', ''))
results.push(write('memory/topics/.gitkeep', ''))
results.push(write('memory/temp_new_memory.log', ''))

results.push(write('AGENTS.sample.md', read(path.join(PARTS, 'AGENTS.template.md'))))
results.push(write('README.md', read(path.join(PARTS, 'README.md'))))
results.push(write('README.en.md', read(path.join(PARTS, 'README.en.md'))))

// 自检：生成结果里不该出现插件工具名，否则文件版会被带歪
const offenders = []
for (const r of results) {
  if (!/\.md$/.test(r.rel)) continue
  const t = read(path.join(OUT, r.rel))
  for (const bad of ['memory_recall', 'memory_append', 'memory_triage', 'memory_' + 'admin']) {
    if (t.includes(bad)) offenders.push(r.rel + ' 含有 ' + bad)
  }
}
if (offenders.length) {
  console.error('文件版里出现了插件工具名：')
  for (const o of offenders) console.error('  ' + o)
  process.exit(1)
}

console.log('生成了 ' + wrote + ' 个文件到 plain/')
for (const r of results) {
  if (r.rel === 'memory/temp_new_memory.log' || /\.gitkeep$/.test(r.rel)) continue
  console.log('  ' + r.rel + '  ' + r.bytes + ' B')
}
console.log('L1：' + l1Bytes + ' / ' + L1_LIMIT + ' B')
