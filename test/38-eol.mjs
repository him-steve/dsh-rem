/**
 * test/38 EOL 兼容：CRLF 的 L2 必须能被分节、applyOps 必须保留原换行。
 * 真实 memory/ 里的文件多为 Windows 换行，这条是防回归的硬要求。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CR = String.fromCharCode(13)
const NL = String.fromCharCode(10)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mem-eol-'))
fs.mkdirSync(path.join(tmp, 'memory'), { recursive: true })
const l2 = ['# 知识', '', '## 这台机器', '- 内存 32GB。', '', '## 项目', '- 推进中。', ''].join(CR + NL)
fs.writeFileSync(path.join(tmp, 'memory', 'L2_KNOWLEDGE.md'), l2)

const { l2Sections } = await import('../src/service.mjs')
const { applyOps, listSections } = await import('../src/ops.mjs')

let n = 0
const ok = (c, m) => { n += 1; assert.ok(c, m) }

const secs = l2Sections(tmp, {}).sections
ok(secs.length === 2, 'CRLF 文件应解析出 2 个节，实际 ' + secs.length)
ok(secs[0].title === '这台机器', '节标题应去重回车，实际 ' + JSON.stringify(secs[0].title))

const r = applyOps(l2, [{ kind: 'add', section: '这台机器', text: '内存 64GB。' }])
ok(r.text.includes(CR + NL), 'applyOps 应保留 CRLF 换行')
ok(r.text.includes('- 内存 64GB。'), 'add 应写入新条目')
ok(listSections(r.text).sections.length === 2, '改写后仍应有 2 个节')

fs.rmSync(tmp, { recursive: true, force: true })
console.log('eol.test: ' + n + ' assertions passed')
process.exit(0)
