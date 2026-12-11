// P1 L2 局部 Patch 引擎：add/replace/merge/archive 的语义与冲突拦截
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { applyOps } from '../src/ops.mjs'
import * as triage from '../src/triage.mjs'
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
  '- 主盘 2TB，C 盘 499GB。',
  '- 内存 32GB。',
  '',
  '## 出口与代理',
  '- 直连走 fiber。',
  '',
  '## 项目',
  '- 项目甲还在做。',
  '',
].join('\n')

console.log('[1] add 只动命中的节')
{
  const r = applyOps(L2, [{ kind: 'add', section: '这台机器', text: 'NAS 两块 6TB。' }])
  const lines = r.text.split('\n')
  const at = lines.findIndex((l) => l.includes('NAS 两块'))
  const secEnd = lines.findIndex((l) => l === '## 出口与代理')
  ok('落在「这台机器」节内', at > 0 && at < secEnd)
  ok('旧条目都在', r.text.includes('C 盘 499GB') && r.text.includes('内存 32GB'))
  ok('add 不产生归档', r.archived.length === 0)
}
console.log('[2] add 到不存在的节：新建同名 ## 节，不进自动整理')
{
  const r = applyOps(L2, [{ kind: 'add', section: '网络设备', text: '光猫桥接。' }])
  ok('新建了 ## 网络设备', r.text.includes('## 网络设备') && r.text.includes('- 光猫桥接。'))
  ok('没有 ## 自动整理', !r.text.includes('自动整理'))
}
console.log('[3] replace：原地覆盖，旧条目进 archived')
{
  const r = applyOps(L2, [{ kind: 'replace', section: '这台机器', oldAnchor: '内存 32GB', newText: '内存 64GB。' }])
  ok('新值在', r.text.includes('- 内存 64GB。'))
  ok('旧值消失', !r.text.includes('内存 32GB'))
  ok('archived 含旧值', r.archived.some((x) => x.includes('内存 32GB')))
}
console.log('[4] replace/merge/archive 的锚点必须唯一且存在')
{
  const dup = L2.replace('- 直连走 fiber。', '- 直连走 fiber。\n- 备用走 fiber。')
  ok('锚点歧义被拒绝', throws(() => applyOps(dup, [{ kind: 'replace', section: '出口与代理', oldAnchor: 'fiber', newText: 'x' }]), /命中/))
  ok('锚点不存在被拒绝', throws(() => applyOps(L2, [{ kind: 'archive', section: '出口与代理', oldAnchor: '不存在的锚点' }]), /找不到/))
  ok('replace 不许新建节', throws(() => applyOps(L2, [{ kind: 'replace', section: '新节', oldAnchor: 'x', newText: 'y' }]), /没有/))
}
console.log('[5] merge：多条并一条，全部旧值进 archived')
{
  const many = L2.replace('- 内存 32GB。', '- 内存 32GB。\n- 内存其实是 32GB 金士顿。')
  const r = applyOps(many, [{ kind: 'merge', section: '这台机器', oldAnchors: ['内存 32GB。', '金士顿'], newText: '内存 32GB 金士顿。' }])
  ok('只剩一条内存', (r.text.match(/内存/g) || []).length === 1, r.text)
  ok('archived 2 条', r.archived.filter((x) => x.includes('内存')).length === 2)
  ok('merge 至少 2 锚点', throws(() => applyOps(many, [{ kind: 'merge', section: '这台机器', oldAnchors: ['内存'], newText: 'x' }]), /2/))
}
console.log('[6] archive：从 L2 移除并进 archived')
{
  const r = applyOps(L2, [{ kind: 'archive', section: '项目', oldAnchor: '项目甲' }])
  ok('L2 不再有项目甲', !r.text.includes('项目甲'))
  ok('archived 含项目甲', r.archived.some((x) => x.includes('项目甲')))
  ok('节标题还在', r.text.includes('## 项目'))
}

console.log('[7] commit(ops)：落盘 + 归档进 L3 + 备份 + 缓冲归档')
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-ops-'))
  const cfg = { dir: 'memory' }
  const P = memPaths(tmp, cfg)
  fs.mkdirSync(path.join(P.dir, 'buffer'), { recursive: true })
  fs.writeFileSync(P.l2, L2)
  fs.writeFileSync(P.l3, '# L3\n')
  appendLine(path.join(P.buffer, 'manual.jsonl'), { ts: new Date().toISOString(), origin: 'manual', dedupeKey: 'k1', user: '内存升级到 64GB' })
  const p = triage.prep(tmp, cfg)
  const r = triage.commit({ root: tmp, cfg, digest: p.digest, ops: [{ kind: 'replace', section: '这台机器', oldAnchor: '内存 32GB', newText: '内存 64GB。' }] })
  const l2 = fs.readFileSync(P.l2, 'utf8')
  const l3 = fs.readFileSync(P.l3, 'utf8')
  ok('L2 已更新', l2.includes('内存 64GB'))
  ok('L3 有归档旧值', l3.includes('内存 32GB'))
  ok('返回 applied 计数', r.applied.length === 1)
  ok('备份目录存在', fs.existsSync(path.join(P.backups, r.stamp)))
  ok('缓冲已归档', fs.readdirSync(path.join(P.buffer)).filter((x) => x.endsWith('.jsonl')).length === 0)
  ok('digest 不符拒绝', throws(() => triage.commit({ root: tmp, cfg, digest: 'bad', ops: [] }), /digest/))
}
console.log('[8] L2 标题被大改后仍能工作（动态读取标题）')
{
  const renamed = L2.replace('## 项目', '## 长期项目')
  const r = applyOps(renamed, [{ kind: 'add', section: '长期项目', text: '新增一条。' }])
  ok('按新标题命中', r.text.includes('- 新增一条。'))
  ok('replace 旧标题报错', throws(() => applyOps(renamed, [{ kind: 'replace', section: '项目', oldAnchor: 'x', newText: 'y' }]), /没有/))
}

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
