// recall_map 同义词钩子 回归
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const P = '../core/'
const mem = await import(P + 'mem.mjs')

let pass = 0, failn = 0
const ok = (n, c, x) => { if (c) { pass++; console.log('  PASS ' + n) } else { failn++; console.log('  FAIL ' + n + (x ? ' :: ' + x : '')) } }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-'))
const root = path.join(tmp, 'ws')
fs.mkdirSync(root, { recursive: true })
mem.init({ root })
const mapFile = path.join(root, 'memory', 'recall_map.json')

console.log('[1] init 写出 recall_map.json')
ok('文件存在', fs.existsSync(mapFile))
const t0 = fs.readFileSync(mapFile, 'utf8')
ok('是合法 JSON', (() => { try { JSON.parse(t0); return true } catch { return false } })())
ok('带 _说明 与 _例子', t0.includes('_说明') && t0.includes('_例子'))

console.log('[2] 同义词扩展')
fs.writeFileSync(path.join(root, 'memory', 'L2_KNOWLEDGE.md'), [
  '# L2 热知识',
  '',
  '## 二、设备与环境',
  '- 内网主机 192.0.2.20 跑着虚拟机，内存 64G',
  '- 打印机在 192.0.2.30，名字是 HP-M404',
  '',
].join('\n'), 'utf8')

fs.writeFileSync(mapFile, JSON.stringify({ _说明: 'test', pve: ['PVE', 'proxmox', '192.0.2.20'] }, null, 2), 'utf8')
const r1 = mem.recall({ root, query: 'pve 那台机器还有多少内存' })
ok('命中只写了 IP 的那行', r1.hits.length > 0 && r1.hits[0].text.includes('192.0.2.20'), JSON.stringify(r1.hits.slice(0, 2)))
ok('terms 里扩出 proxmox', r1.terms.map((t) => t.toLowerCase()).includes('proxmox'), r1.terms.join(','))

fs.writeFileSync(mapFile, JSON.stringify({ _说明: '空' }, null, 2), 'utf8')
const r2 = mem.recall({ root, query: 'pve' })
ok('钩子清空后单问 pve 搜不到（证明扩展真在起作用）', r2.hits.length === 0, JSON.stringify(r2.hits.slice(0, 2)))

console.log('[3] 坏 JSON 不炸')
fs.writeFileSync(mapFile, '{ 这不是 json', 'utf8')
const r3 = mem.recall({ root, query: '打印机' })
ok('坏文件当没钩子，正常返回', r3.ok === true && r3.hits.length > 0)

console.log('[4] 下划线键不当钩子')
fs.writeFileSync(mapFile, JSON.stringify({ _例子: ['不存在的词'], 打印机: ['HP-M404'] }, null, 2), 'utf8')
const r4 = mem.recall({ root, query: '打印机' })
ok('_例子 不参与扩展', !r4.terms.includes('不存在的词'), r4.terms.join(','))
ok('正常组照常扩展', r4.terms.map((t) => t.toLowerCase()).includes('hp-m404'), r4.terms.join(','))

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
console.log('\n结果：' + pass + ' 通过，' + failn + ' 失败')
process.exit(failn ? 1 : 0)
