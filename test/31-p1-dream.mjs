// P1 智能整理流水线（dream --run）+ rootOf 抛错不误注 L1
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dream, parseOps, pickSections } from '../src/dream.mjs'
import { appendLine, memPaths } from '../src/util.mjs'

let pass = 0, failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
const throws = (fn, re) => { try { fn(); return false } catch (e) { return re ? re.test(String(e.message)) : true } }

const L2 = [
  '# 长期知识',
  '',
  '## 这台机器',
  '- 内存 32GB。',
  '',
  '## 出口与代理',
  '- 直连走 fiber。',
  '',
].join('\n')

function mkroot(seed = true) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-dream-'))
  const cfg = { dir: 'memory' }
  const P = memPaths(tmp, cfg)
  fs.mkdirSync(path.join(P.dir, 'buffer'), { recursive: true })
  fs.writeFileSync(P.l2, L2)
  fs.writeFileSync(P.l3, '# L3\n')
  if (seed) appendLine(path.join(P.buffer, 'manual.jsonl'), { ts: new Date().toISOString(), origin: 'manual', dedupeKey: 'k1', user: '机器内存换成 64GB 了' })
  return { tmp, cfg, P }
}

console.log('[1] parseOps 校验')
{
  ok('合法 ops 通过', parseOps('{"ops":[{"kind":"add","section":"这台机器","text":"x"}]}').length === 1)
  ok('merge 单锚点拒绝', throws(() => parseOps('{"ops":[{"kind":"merge","section":"这台机器","oldAnchors":["x"],"text":"y"}]}'), /oldAnchors/))
  ok('非法 kind 拒绝', throws(() => parseOps('{"ops":[{"kind":"upsert","section":"这台机器","text":"y"}]}'), /非法/))
  ok('replace 缺锚点拒绝', throws(() => parseOps('{"ops":[{"kind":"replace","section":"这台机器","text":"y"}]}'), /oldAnchor/))
  ok('代码块包裹也能解析', parseOps('```json\n{"ops":[]}\n```').length === 0)
}

console.log('[2] pickSections 只挑相关节')
{
  const sections = [
    { title: '这台机器', body: '内存 32GB' },
    { title: '出口与代理', body: '直连走 fiber' },
    { title: '项目', body: '项目甲' },
  ]
  const picked = pickSections('今天调了代理，fiber 出口正常', sections, 2)
  ok('命中「出口与代理」', picked[0].title === '出口与代理', JSON.stringify(picked.map((x) => x.title)))
  ok('最多 k 个', picked.length <= 2)
}

console.log('[3] dream 默认只出提案，不动 L2')
{
  const { tmp, cfg, P } = mkroot()
  fs.writeFileSync(path.join(P.dir, 'config.json'), JSON.stringify({ autoApply: false }))
  const fake = async () => JSON.stringify({ ops: [{ kind: 'replace', section: '这台机器', oldAnchor: '内存 32GB', newText: '内存 64GB。' }] })
  const r = await dream({ root: tmp, cfg, llm: fake })
  ok('ops 1 条', r.ops.length === 1)
  ok('提案 json 存在', fs.existsSync(path.join(P.proposals, r.stamp + '.json')))
  ok('提案 md 存在', fs.existsSync(path.join(P.proposals, r.stamp + '.md')))
  ok('L2 未被改', fs.readFileSync(P.l2, 'utf8').includes('内存 32GB'))
  ok('缓冲还在', fs.readdirSync(path.join(P.buffer)).some((x) => x.endsWith('.jsonl')))
  const empty = mkroot(false)
  const skipped = await dream({ root: empty.tmp, cfg: empty.cfg, llm: () => { throw new Error('不该调用') } })
  ok('空缓冲跳过', skipped.note === '缓冲为空，跳过')
}

console.log('[4] dream --auto：直接落 L2/L3 并归档缓冲')
{
  const { tmp, cfg, P } = mkroot()
  const fake = async () => JSON.stringify({ ops: [
    { kind: 'replace', section: '这台机器', oldAnchor: '内存 32GB', newText: '内存 64GB。' },
    { kind: 'archive', section: '出口与代理', oldAnchor: 'fiber' },
  ] })
  const r = await dream({ root: tmp, cfg, llm: fake, force: true })
  const l2 = fs.readFileSync(P.l2, 'utf8')
  const l3 = fs.readFileSync(P.l3, 'utf8')
  ok('L2 已覆盖', l2.includes('内存 64GB') && !l2.includes('内存 32GB'))
  ok('archive 已移除', !l2.includes('fiber'))
  ok('L3 收到归档', l3.includes('内存 32GB') && l3.includes('fiber'))
  ok('缓冲已归档', fs.readdirSync(path.join(P.buffer)).filter((x) => x.endsWith('.jsonl')).length === 0)
  ok('committed 返回', r.committed && r.committed.applied.length === 2)
}

console.log('[5] rootOf 抛错时 fail-closed，不注 L1')
{
  const handlers = {}
  const sections = []
  const ctx = {
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
    tools: { register: () => () => {}, guard: () => () => {} },
    commands: { register: () => () => {} },
    on: (evt, fn) => { (handlers[evt] = handlers[evt] || []).push(fn); return () => {} },
    subagents: { rootOf: () => { throw new Error('agent has no active runtime owner') } },
    logger: { info() {}, warn() {}, error() {} },
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-rootfail-'))
  fs.mkdirSync(path.join(tmp, 'memory'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'memory', 'L1_CORE_MEMORY.md'), '# L1\n- 私密规则\n')
  const mod = await import('../index.js?rootfail=1')
  mod.apply(ctx)
  const agent = {
    id: 'sess-X',
    session: { id: 'sess-X', header: { cwd: tmp }, firstLiveSeq: 0, log: [] },
    ctx: { systemPrompt: { section: (s) => { sections.push(s); return () => {} } }, on: () => () => {} },
  }
  for (const h of handlers['agent/created'] || []) h({ agent })
  for (const h of handlers['agent/pre-step'] || []) h({ agent })
  ok('created 不注册', sections.length === 0)
  // 模拟 user/message 触发 syncRoot
  const sess = { id: 'sess-X', header: { cwd: tmp }, log: [
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '你好，这是一条足够长的用户消息' }] } },
  ] }
  agent.session = sess
  for (const h of handlers['agent/pre-step'] || []) h({ agent })
  ok('rootOf 抛错 → 0 份 section', sections.length === 0, String(sections.length))
  const bdir = path.join(tmp, 'memory', 'buffer')
  ok('没有写入缓冲', !fs.existsSync(bdir) || fs.readdirSync(bdir).length === 0)
}

console.log('[6] extraInputs 通用可选输入：默认不读任何私人文件')
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-extra-'))
  const cfg = { dir: 'memory' }
  const P = memPaths(tmp, cfg)
  fs.mkdirSync(path.join(P.dir, 'memo'), { recursive: true })
  fs.writeFileSync(path.join(P.dir, 'memo', 'inbox.log'), '- 手机随手记：买牛奶' + String.fromCharCode(10))
  fs.writeFileSync(P.l2, L2)
  fs.writeFileSync(P.l3, '# L3' + String.fromCharCode(10))
  const triage = await import('../src/triage.mjs')
  const none = triage.prep(tmp, cfg)
  ok('默认不读 memo', none.counts.extra === 0, JSON.stringify(none.counts))
  fs.writeFileSync(path.join(P.dir, 'config.json'), JSON.stringify({ extraInputs: ['memo/inbox.log'] }))
  const some = triage.prep(tmp, cfg)
  ok('配置后读入', some.counts.extra === 1 && some.materials.includes('[extra:memo/inbox.log]'), JSON.stringify(some.counts))
  ok('源码无硬编码 memo', !fs.readFileSync(new URL('../src/triage.mjs', import.meta.url), 'utf8').includes("'memo', 'inbox.log'"))
}

console.log('[7] 空 L2 冷启动：add 能建出第一个 ## 节并落盘')
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-cold-'))
  const cfg = { dir: 'memory' }
  const P = memPaths(tmp, cfg)
  fs.mkdirSync(path.join(P.dir, 'buffer'), { recursive: true })
  fs.writeFileSync(P.l2, '# L2 热知识' + String.fromCharCode(10))
  fs.writeFileSync(P.l3, '# L3' + String.fromCharCode(10))
  appendLine(path.join(P.buffer, 'manual.jsonl'), { ts: new Date().toISOString(), origin: 'manual', dedupeKey: 'c1', user: '家里 NAS 地址 192.0.2.10' })
  const triage = await import('../src/triage.mjs')
  const p = triage.prep(tmp, cfg)
  const r = triage.commit({ root: tmp, cfg, digest: p.digest, ops: [{ kind: 'add', section: '设备与环境', text: 'NAS：192.0.2.10' }] })
  const l2 = fs.readFileSync(P.l2, 'utf8')
  ok('新建了首个节', l2.includes('## 设备与环境') && l2.includes('- NAS：192.0.2.10'), l2)
  ok('commit 成功', r.applied.length === 1)
}

console.log('[8] commit 后额外输入文件原地截断为 0 字节（不 unlink）')
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-trunc-'))
  const cfg = { dir: 'memory' }
  const P = memPaths(tmp, cfg)
  fs.mkdirSync(path.join(P.dir, 'memo'), { recursive: true })
  fs.mkdirSync(path.join(P.dir, 'buffer'), { recursive: true })
  fs.writeFileSync(P.l2, '# L2' + String.fromCharCode(10))
  fs.writeFileSync(P.l3, '# L3' + String.fromCharCode(10))
  const memo = path.join(P.dir, 'memo', 'inbox.log')
  fs.writeFileSync(memo, '- 手机一条' + String.fromCharCode(10))
  fs.writeFileSync(path.join(P.dir, 'config.json'), JSON.stringify({ extraInputs: ['memo/inbox.log'] }))
  appendLine(path.join(P.buffer, 'manual.jsonl'), { ts: new Date().toISOString(), origin: 'manual', dedupeKey: 'm1', user: '设备 A 在机房' })
  const triage = await import('../src/triage.mjs')
  const p = triage.prep(tmp, cfg)
  const r = triage.commit({ root: tmp, cfg, digest: p.digest, l2Append: ['设备 A 在机房'] })
  ok('文件仍存在', fs.existsSync(memo))
  ok('已截断为 0 字节', fs.statSync(memo).size === 0)
  ok('返回 truncated', Array.isArray(r.truncated) && r.truncated.includes('memo/inbox.log'))
}

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
