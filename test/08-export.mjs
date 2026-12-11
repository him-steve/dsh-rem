// 打包带走：一个文件 + 任何模型都看得懂的说明书；默认不带原文，withRaw 才带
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

const root = path.join(os.tmpdir(), 'export-ws-' + Date.now())
fs.rmSync(root, { recursive: true, force: true })
fs.mkdirSync(root, { recursive: true })

console.log('[1] 没有 memory 时拒绝')
let err = ''
try {
  mem.exportPack({ root })
} catch (e) {
  err = String(e && e.code)
}
ok('抛 NO_MEM', err === 'NO_MEM', err)

console.log('[2] 打包')
mem.init({ root })
mem.append({ root, text: '路由器 192.0.2.1', layer: 'l2' })
mem.append({ root, text: '缓冲里的一条' })
fs.mkdirSync(path.join(root, 'memory', 'L3_RAW'), { recursive: true })
fs.writeFileSync(path.join(root, 'memory', 'L3_RAW', '2026-11-01-abc.md'), '原文内容', 'utf8')

const r = mem.exportPack({ root })
const txt = fs.readFileSync(r.file.split('/').join(path.sep), 'utf8')
ok('文件存在', fs.existsSync(r.file.split('/').join(path.sep)))
ok('有恢复步骤', txt.includes('## 恢复步骤（任何 AI 都能照着做）'))
ok('声明不依赖插件', txt.includes('不依赖生成它的插件'))
ok('有映射表', txt.includes('| 这里 | 一般是 | 怎么办 |'))
ok('有文件清单', txt.includes('| 路径 | 字节 | 用途 |'))
ok('L1 段在', txt.includes('<!-- file: memory/L1_CORE_MEMORY.md -->'))
ok('L2 段在', txt.includes('<!-- file: memory/L2_KNOWLEDGE.md -->'))
ok('L2 内容在', txt.includes('路由器 192.0.2.1'))
ok('recall_map 段在', txt.includes('memory/recall_map.json'))
ok('默认不带原文', !txt.includes('2026-11-01-abc.md'), 'raw leaked')
ok('文件数 >= 6', r.files >= 6, String(r.files))
ok('明说了别摘要', txt.includes('不要摘要'))

console.log('[3] withRaw 带原文')
const r2 = mem.exportPack({ root, withRaw: true })
const txt2 = fs.readFileSync(r2.file.split('/').join(path.sep), 'utf8')
ok('带上了原文', txt2.includes('2026-11-01-abc.md') && txt2.includes('原文内容'))
ok('清单里标注了原文', txt2.includes('| `memory/L3_RAW/2026-11-01-abc.md` |'))

console.log('[4] 说明书里没有绑定本插件的东西')
ok('不提 memory_init', !txt.includes('memory_init'))
ok('不提 memory_export', !txt.includes('memory_export'))

console.log('')
console.log('结果：' + pass + ' 通过，' + fail + ' 失败')
process.exit(fail ? 1 : 0)
