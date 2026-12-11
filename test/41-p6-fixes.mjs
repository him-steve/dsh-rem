// P6 修复回归：配置白名单 / 打包 files / 快照防覆盖 / L1 备份 / autoDream 空烧与死锁
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mergePluginConfig, memPaths, appendLine, readIf } from '../src/util.mjs'
import { snapshotBackup } from '../src/store.mjs'
import * as service from '../src/service.mjs'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const NL = String.fromCharCode(10)
const L2 = ['# 长期知识', '', '## 这台机器', '- 内存 32GB。', ''].join(NL)

function mkroot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-fix-'))
  const cfg = { dir: 'memory' }
  const P = memPaths(tmp, cfg)
  fs.mkdirSync(path.join(P.dir, 'buffer'), { recursive: true })
  fs.writeFileSync(P.l2, L2)
  fs.writeFileSync(P.l3, '# L3' + NL)
  return { tmp, cfg, P }
}
const seed = (P, n) => {
  for (let i = 0; i < n; i += 1) appendLine(path.join(P.buffer, 'auto.jsonl'), { ts: new Date().toISOString(), origin: 'auto_turn', sessionId: 's1', seq: i + 1, dedupeKey: 's1:' + (i + 1), user: '一条结论 #' + i, assistant: '好' })
}
const emptyOps = async () => JSON.stringify({ ops: [] })

console.log('[1] package.json files 必须包含 src')
{
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  ok('files 含 src', Array.isArray(pkg.files) && pkg.files.includes('src'), JSON.stringify(pkg.files))
  ok('files 含 index.js', pkg.files.includes('index.js'))
  ok('无 archiveEveryHours 键', !('archiveEveryHours' in (pkg.dsh || {})))
}

console.log('[2] mergePluginConfig 白名单透传与类型校验')
{
  const out = mergePluginConfig({
    dir: '  mymem  ',
    workspace: ' C:/ws ',
    extraInputs: ['memo/inbox.log', '  ', 42, ' memo/x.log '],
    autoApply: false,
    autoDreamThreshold: '30',
    autoDreamCooldownMs: 120000,
    apiBase: ' https://api.example.com/ ',
    model: ' deepseek-chat ',
    apiKeyEnv: ' MY_KEY ',
    archiveEveryHours: 4,
    unknownKey: 1,
  }, { dir: 'memory' })
  ok('dir 去空格', out.dir === 'mymem', out.dir)
  ok('workspace 透传', out.workspace === 'C:/ws')
  ok('extraInputs 过滤并 trim', JSON.stringify(out.extraInputs) === JSON.stringify(['memo/inbox.log', 'memo/x.log']), JSON.stringify(out.extraInputs))
  ok('autoApply=false 透传', out.autoApply === false)
  ok('threshold 数字化', out.autoDreamThreshold === 30)
  ok('cooldown 数字化', out.autoDreamCooldownMs === 120000)
  ok('apiBase/model/apiKeyEnv 透传', out.apiBase === 'https://api.example.com/' && out.model === 'deepseek-chat' && out.apiKeyEnv === 'MY_KEY')
  ok('未知旧键被丢弃', !('archiveEveryHours' in out) && !('unknownKey' in out))
  ok('非法类型被忽略', mergePluginConfig({ dir: 42, autoApply: 'yes' }, { dir: 'memory' }).dir === 'memory')
  ok('null 配置保留 base', mergePluginConfig(null, { dir: 'memory' }).dir === 'memory')
}

console.log('[3] snapshotBackup 同秒不互相覆盖')
{
  const { cfg, P, tmp } = mkroot()
  fs.writeFileSync(P.l1, '# L1' + NL + '- 一' + NL)
  const a = snapshotBackup(P.dir, P.backups, '20261211-120000')
  const b = snapshotBackup(P.dir, P.backups, '20261211-120000')
  ok('两次目录不同', a.dest !== b.dest)
  ok('第二份带序号', b.stamp === '20261211-120000-1', b.stamp)
  ok('两份都有 MANIFEST', fs.existsSync(path.join(a.dest, 'MANIFEST.sha256')) && fs.existsSync(path.join(b.dest, 'MANIFEST.sha256')))
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('[4] saveL1 写前快照，连续保存不互相覆盖')
{
  const { cfg, P, tmp } = mkroot()
  fs.writeFileSync(P.l1, '# L1' + NL + '- 旧' + NL)
  service.saveL1(tmp, cfg, { text: '# L1' + NL + '- 新一' + NL })
  service.saveL1(tmp, cfg, { text: '# L1' + NL + '- 新二' + NL })
  const backups = service.listBackups(tmp, cfg)
  ok('至少两份快照', backups.length >= 2, String(backups.length))
  const texts = backups.map((b) => readIf(path.join(b.dir, 'L1_CORE_MEMORY.md')) || '')
  ok('旧内容有单独备份', texts.some((t) => t.includes('旧')))
  ok('L1 已写入最后内容', fs.readFileSync(P.l1, 'utf8').includes('新二'))
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('[5] autoDream 失败后冷却期内不重试（防空烧）')
{
  const { cfg, P, tmp } = mkroot()
  seed(P, 5)
  let calls = 0
  const boom = async () => { calls += 1; throw new Error('llm down') }
  const r1 = service.maybeAutoDream(tmp, { ...cfg, llm: boom, autoDreamThreshold: 5, autoDreamCooldownMs: 600000 })
  ok('首次启动', r1.started === true)
  await r1.promise
  ok('失败记录 error', JSON.parse(readIf(path.join(P.dir, '.auto-dream.json'))).state === 'error')
  const r2 = service.maybeAutoDream(tmp, { ...cfg, llm: boom, autoDreamThreshold: 5, autoDreamCooldownMs: 600000 })
  ok('冷却期内跳过', r2.skipped === 'cooldown', JSON.stringify(r2))
  ok('未重复调 LLM', calls === 1, String(calls))
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('[6] 过期锁可抢占；新鲜锁仍拦截')
{
  const a = mkroot(); seed(a.P, 5)
  fs.writeFileSync(path.join(a.P.dir, '.auto-dream.lock'), JSON.stringify({ pid: 99999, at: Date.now() - 11 * 60 * 1000 }))
  const ra = service.maybeAutoDream(a.tmp, { ...a.cfg, llm: emptyOps, autoDreamThreshold: 5 })
  ok('过期锁被抢占并启动', ra.started === true, JSON.stringify(ra))
  await ra.promise
  ok('锁已释放', !fs.existsSync(path.join(a.P.dir, '.auto-dream.lock')))
  ok('状态 ok', JSON.parse(readIf(path.join(a.P.dir, '.auto-dream.json'))).state === 'ok')

  const b = mkroot(); seed(b.P, 5)
  fs.writeFileSync(path.join(b.P.dir, '.auto-dream.lock'), JSON.stringify({ pid: process.pid, at: Date.now() }))
  ok('新鲜锁跳过', service.maybeAutoDream(b.tmp, { ...b.cfg, llm: emptyOps, autoDreamThreshold: 5 }).skipped === 'locked')
  fs.rmSync(a.tmp, { recursive: true, force: true }); fs.rmSync(b.tmp, { recursive: true, force: true })
}

console.log('[7] L1 超预算时前置闸门不调 LLM')
{
  const { cfg, P, tmp } = mkroot()
  seed(P, 5)
  fs.writeFileSync(P.l1, '# L1' + NL + '- ' + 'x'.repeat(1900) + NL)
  let calls = 0
  const count = async () => { calls += 1; return JSON.stringify({ ops: [] }) }
  const r = service.maybeAutoDream(tmp, { ...cfg, llm: count, autoDreamThreshold: 5 })
  ok('跳过原因为 l1-over-budget', r.skipped === 'l1-over-budget', JSON.stringify(r))
  ok('LLM 零调用', calls === 0, String(calls))
  const st = JSON.parse(readIf(path.join(P.dir, '.auto-dream.json')))
  ok('记录 skipped 状态', st.state === 'skipped' && st.reason === 'l1-over-budget')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('[8] force 可越过 L1 闸门（人工确认场景）')
{
  const { cfg, P, tmp } = mkroot()
  seed(P, 5)
  fs.writeFileSync(P.l1, '# L1' + NL + '- ' + 'x'.repeat(1900) + NL)
  const r = service.maybeAutoDream(tmp, { ...cfg, llm: emptyOps, autoDreamThreshold: 5 }, { force: true })
  ok('force 启动', r.started === true)
  await r.promise
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(`P6 修复回归：${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
