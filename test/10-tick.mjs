// tick 脚本（含 tick.vbs 零弹窗）回归
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const MEM = '../core/mem.mjs'
const mem = await import(MEM)

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) {
    pass++
    console.log('  ok   ' + name)
  } else {
    fail++
    console.log('  FAIL ' + name + (detail ? '  → ' + detail : ''))
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-tick-'))
process.env.DSH_HOME = path.join(os.tmpdir(), 'nowhere-home')
mem.init({ root })

console.log('\n[tick 脚本]')
const t = mem.writeTickScript({ root })
ok('返回三个路径', !!(t.cmd && t.sh && t.vbs), JSON.stringify(t))
ok('tick.vbs 落地', fs.existsSync(t.vbs))
const vbs = fs.readFileSync(t.vbs, 'utf8')
ok('vbs 用隐藏窗口（0）', vbs.includes('", 0, False'), vbs.split('\n').pop())
ok('vbs 跑的是同目录 tick.cmd', vbs.includes('tick.cmd'))

const cmd = fs.readFileSync(t.cmd, 'utf8')
ok('cmd 有运行时（node 或 ELECTRON_RUN_AS_NODE）', /node "|ELECTRON_RUN_AS_NODE=1/.test(cmd), cmd)
const envJson = path.join(root, 'memory', 'scripts', 'env.json')
const envText = fs.existsSync(envJson) ? fs.readFileSync(envJson, 'utf8') : ''
ok('DSH_HOME 写进 env.json（cmd 保持纯 ASCII）', (() => { try { return JSON.parse(envText).dshHome === path.join(os.tmpdir(), 'nowhere-home') } catch (e) { return false } })(), envText)
ok('cmd 追加日志不覆盖', cmd.includes('>>'), cmd)

const sh = fs.readFileSync(t.sh, 'utf8')
ok('sh 有运行时', /node "|ELECTRON_RUN_AS_NODE=1/.test(sh), sh)
ok('sh 写死 DSH_HOME', sh.includes('DSH_HOME="' + path.join(os.tmpdir(), 'nowhere-home') + '"'), sh)

console.log('\n[副本跟着升级]')
const copy = path.join(root, 'memory', 'scripts', 'mem.mjs')
const before = fs.readFileSync(copy, 'utf8')
ok('init 已放副本', before.length > 1000, String(before.length))
fs.writeFileSync(copy, '// 老版本\n', 'utf8')
const res = mem.installScripts(path.join(root, 'memory'))
const upd = res.find((x) => x[1].endsWith('mem.mjs'))
ok('内容不同就覆盖（updated）', upd && upd[0] === 'updated', JSON.stringify(res))
ok('覆盖后跟当前版本一致', fs.readFileSync(copy, 'utf8') === before)
const again = mem.installScripts(path.join(root, 'memory'))
ok('内容一样就跳过（skipped）', again.every((x) => x[0] === 'skipped'), JSON.stringify(again))

console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败')
process.exit(fail ? 1 : 0)
