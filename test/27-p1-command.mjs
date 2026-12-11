// P1 /memory 斜杠命令：status / recall / dream（生成提案）/ backup
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-cmd-'))
const P = path.join(tmp, 'memory')
fs.mkdirSync(path.join(P, 'buffer'), { recursive: true })
fs.mkdirSync(path.join(P, 'memo'), { recursive: true })
fs.writeFileSync(path.join(P, 'L1_CORE_MEMORY.md'), '# L1\n- 规则甲\n')
fs.writeFileSync(path.join(P, 'GLOBAL_L1_CORE.md'), '# GLOBAL\n')
fs.writeFileSync(path.join(P, 'L2_KNOWLEDGE.md'), '# L2\n\n## 磁盘\n- 磁盘结论：两块 6TB。\n')
fs.writeFileSync(path.join(P, 'L3_ARCHIVE_MEMORY.md'), '# L3\n')
fs.writeFileSync(path.join(P, 'buffer', 's.jsonl'), JSON.stringify({ seq: 5, origin: 'manual', dedupeKey: 's:5', user: '一条待整理的结论', assistant: '' }) + '\n')
fs.writeFileSync(path.join(P, 'memo', 'inbox.log'), '手机备忘一条\n')
fs.writeFileSync(path.join(P, 'config.json'), JSON.stringify({ extraInputs: ['memo/inbox.log'] }))

let command = null
const ctx = {
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
  tools: { register: () => () => {}, guard: () => () => {} },
  commands: { register: (def) => { command = def; return () => {} } },
  on: () => () => {},
  subagents: { rootOf: (a) => a },
  logger: { info() {}, warn() {}, error() {} },
}
const mod = await import('../index.js')
mod.apply(ctx, { dir: P })

const inv = (rawInput) => command.handler({ agent: { session: { header: { cwd: tmp } } }, rawInput })
ok('命令已注册', !!command && command.name === 'memory')

console.log('[1] /memory status')
const st = inv(' status')
ok('status success', st.kind === 'success' && st.text.includes('layers'), st.text.slice(0, 60))

console.log('[2] /memory recall')
const rc = inv(' recall 磁盘')
ok('recall 命中 L2', rc.kind === 'success' && rc.text.includes('两块 6TB'), rc.text.slice(0, 80))

console.log('[3] /memory dream 生成提案')
const dr = inv(' dream')
ok('dream success', dr.kind === 'success' && dr.text.includes('提案'), dr.text)
const files = fs.readdirSync(path.join(P, 'proposals')).filter((n) => n.endsWith('.md'))
ok('提案文件已生成', files.length === 1, String(files))
const body = fs.readFileSync(path.join(P, 'proposals', files[0]), 'utf8')
ok('提案含 digest 与素材', body.includes('digest') && body.includes('一条待整理的结论') && body.includes('手机备忘一条'))

console.log('[4] /memory backup 带 sha256 清单')
const bk = inv(' backup')
ok('backup success', bk.kind === 'success', bk.text.slice(0, 120))
const bkDirs = fs.readdirSync(path.join(P, 'backups'))
ok('备份目录已生成', bkDirs.length === 1, String(bkDirs))
ok('MANIFEST 存在', fs.existsSync(path.join(P, 'backups', bkDirs[0], 'MANIFEST.sha256')))

console.log('[5] 未知子命令报错')
ok('报错', inv(' nope').kind === 'error')

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
