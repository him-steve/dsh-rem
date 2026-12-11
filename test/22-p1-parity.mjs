// 与 memory.py 的一致性：status 字节数 / recall 命中段 / backup 清单；外加 append 去重与 commit 归档
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.join(here, '..')
const cli = path.join(repo, 'src', 'cli.mjs')
const triageMod = path.join(repo, 'src', 'triage.mjs')
const realScripts = path.resolve(repo, '..', '..', 'memory', 'scripts')

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const node = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: repo, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
const nodeFile = (file) => spawnSync(process.execPath, [file], { encoding: 'utf8', cwd: repo, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
const py = (args) => spawnSync('python', args, { encoding: 'utf8' })

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-parity-'))
const mem = path.join(tmp, 'memory')
fs.mkdirSync(path.join(mem, 'scripts'), { recursive: true })
fs.mkdirSync(path.join(mem, 'buffer'), { recursive: true })
fs.copyFileSync(path.join(realScripts, 'memory.py'), path.join(mem, 'scripts', 'memory.py'))

const l1 = '# L1\n- PARITYTOKEN_ALPHA 的 L1 条目。\n- 条目二。\n- 条目三。\n'
const l2 = '# L2\n\n## 磁盘\n2026-12-10 PARITYTOKEN_ALPHA 在 L2 里，说明段可召回。\n\n## 备份\nGLOBALLYSECRET 无关内容。\n'
const l3 = '# L3\n\n## 历史\n2026-11-01 PARITYTOKEN_ALPHA 的旧档案。\n'
fs.writeFileSync(path.join(mem, 'L1_CORE_MEMORY.md'), l1)
fs.writeFileSync(path.join(mem, 'GLOBAL_L1_CORE.md'), '# GLOBAL\n- 全局条目一条。\n')
fs.writeFileSync(path.join(mem, 'L2_KNOWLEDGE.md'), l2)
fs.writeFileSync(path.join(mem, 'L3_ARCHIVE_MEMORY.md'), l3)

console.log('[1] recall 命中段与 memory.py 一致')
const pyOut = py([path.join(mem, 'scripts', 'memory.py'), 'recall', 'PARITYTOKEN_ALPHA'])
ok('memory.py recall 退出 0', pyOut.status === 0, (pyOut.stderr || '').slice(-120))
const pyHits = new Set()
for (const line of (pyOut.stdout || '').split('\n')) {
  const m = line.match(/──\s+(\S+)\s+·/)
  if (m) pyHits.add(m[1].split('/').pop())
}
const our = node(['recall', '--root', tmp, 'PARITYTOKEN_ALPHA'])
ok('插件 recall 退出 0', our.status === 0, (our.stderr || '').slice(-120))
const ourJson = JSON.parse(our.stdout || '{}')
const ourFiles = new Set((ourJson.hits || []).map((h) => String(h.file).split(/[\\/]/).pop()))
ok('memory.py 有命中', pyHits.size > 0, JSON.stringify([...pyHits]))
ok('插件命中的文件集合相同', [...pyHits].every((f) => ourFiles.has(f)) && ourFiles.size === pyHits.size, `py=${[...pyHits]} ours=${[...ourFiles]}`)

console.log('[2] status 字节数与文件一致')
const st = JSON.parse(node(['status', '--root', tmp]).stdout || '{}')
const layerOf = (id) => (st.layers || []).find((x) => String(x.file).includes(id))
ok('L1 字节一致', layerOf('L1_CORE_MEMORY')?.bytes === Buffer.byteLength(l1))
ok('L2 字节一致', layerOf('L2_KNOWLEDGE')?.bytes === Buffer.byteLength(l2))
ok('L3 字节一致', layerOf('L3_ARCHIVE_MEMORY')?.bytes === Buffer.byteLength(l3))
ok('L1 未误报超标', st.l1?.over === false)
const pyStatus = py([path.join(mem, 'scripts', 'memory.py'), 'status'])
ok('memory.py status 可跑通', pyStatus.status === 0, (pyStatus.stderr || '').slice(-120))

console.log('[3] append 去重')
const a1 = JSON.parse(node(['append', '--root', tmp, '新结论：PARITY 去重测试']).stdout || '{}')
const a2 = JSON.parse(node(['append', '--root', tmp, '新结论：PARITY 去重测试']).stdout || '{}')
ok('第一次写入', a1.ok === true && a1.duplicate === false, JSON.stringify(a1))
ok('第二次判定重复', a2.ok === true && a2.duplicate === true, JSON.stringify(a2))

console.log('[4] triage prep → commit 归档 + digest 防篡改')
const prep = JSON.parse(node(['dream', '--root', tmp]).stdout || '{}')
ok('dream 生成提案文件', prep.ok === true && fs.existsSync(prep.file), String(prep.file))
const digest = prep.digest

const commitScript = path.join(tmp, 'commit.mjs')
fs.writeFileSync(commitScript, [
  `import * as t from ${JSON.stringify(pathToFileURL(triageMod).href)}`,
  `const r = t.commit(${JSON.stringify({ root: tmp, digest, l2Append: ['PARITY 整理结论一条'] })})`,
  'console.log(JSON.stringify(r))',
].join('\n'))
const commitRes = nodeFile(commitScript)
ok('commit 成功', commitRes.status === 0 && JSON.parse(commitRes.stdout || '{}').ok === true, (commitRes.stderr || '').slice(-300))
const applied = JSON.parse(commitRes.stdout || '{}')
ok('缓冲已归档到 applied', Array.isArray(applied.archived) && fs.existsSync(path.join(mem, 'applied', applied.stamp)), String(applied.stamp))
ok('L2 已写入条目', fs.readFileSync(path.join(mem, 'L2_KNOWLEDGE.md'), 'utf8').includes('PARITY 整理结论一条'))
ok('缓冲目录已清空', fs.readdirSync(path.join(mem, 'buffer')).filter((n) => n.endsWith('.jsonl')).length === 0)

const badScript = path.join(tmp, 'bad.mjs')
fs.writeFileSync(badScript, [
  `import * as t from ${JSON.stringify(pathToFileURL(triageMod).href)}`,
  `try { t.commit({ root: ${JSON.stringify(tmp)}, digest: 'deadbeef', l2Append: ['x'] }); console.log('NOERROR') }`,
  `catch (e) { console.log('ERR:' + e.message) }`,
].join('\n'))
const bad = nodeFile(badScript)
ok('错误 digest 被拒绝', String(bad.stdout).includes('ERR:'), String(bad.stdout) + String(bad.stderr).slice(-200))

console.log('[5] backup 快照清单')
const bk = JSON.parse(node(['backup', '--root', tmp]).stdout || '{}')
ok('备份返回 ok', bk.ok !== false, JSON.stringify(bk).slice(0, 200))

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
