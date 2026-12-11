import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProposal } from '../src/service.mjs'

let ok = 0
const assert = (c, m) => { if (!c) throw new Error(`${ok + 1} ${m}`); ok += 1 }

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'proposal-key-'))
const mem = path.join(base, 'memory')
fs.mkdirSync(path.join(mem, 'buffer'), { recursive: true })
fs.writeFileSync(path.join(mem, 'L2_KNOWLEDGE.md'), '# L2\n\n## 这台机器\n- 内存 32GB。\n', 'utf8')
fs.writeFileSync(path.join(mem, 'buffer', 's1.jsonl'), JSON.stringify({ origin: 'manual', dedupeKey: 's1:1', user: '测试素材一条' }) + '\n', 'utf8')

const saved = { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, DSH_HOME: process.env.DSH_HOME }
delete process.env.DEEPSEEK_API_KEY
process.env.USERPROFILE = '/nonexistent-user'
process.env.HOME = '/nonexistent-user'
process.env.DSH_HOME = '/nonexistent-dsh'

try {
  const withKey = await createProposal(base, { apiBase: 'http://127.0.0.1:1', apiKey: 'sk-test' })
  assert(withKey && withKey.ok, '显式 key 不短路')
  assert(String(withKey.note || '').includes('LLM 提案失败'), '带 key 时进入 LLM 路径')

  const bare = createProposal(base, {})
  assert(bare && String(bare.note || '').includes('无 LLM 凭据'), '无凭据降级')

  // 空 cfg + 凭据文件 + 磁盘 apiBase：必须真正进入 LLM 路径，而不是短路降级
  const root2 = path.join(base, 'r2')
  const mem2 = path.join(root2, 'memory')
  fs.mkdirSync(path.join(mem2, 'buffer'), { recursive: true })
  fs.writeFileSync(path.join(mem2, 'L2_KNOWLEDGE.md'), '# L2\n\n## 这台机器\n- 内存 32GB。\n', 'utf8')
  fs.writeFileSync(path.join(mem2, 'buffer', 's1.jsonl'), JSON.stringify({ origin: 'manual', dedupeKey: 's1:1', user: '测试素材一条' }) + '\n', 'utf8')
  fs.writeFileSync(path.join(mem2, 'config.json'), JSON.stringify({ apiBase: 'http://127.0.0.1:1', autoApply: false }), 'utf8')
  const dshHome = path.join(base, 'dsh-home')
  fs.mkdirSync(dshHome, { recursive: true })
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), 'refs:\n  DEEPSEEK_API_KEY: sk-file-e2e\n', 'utf8')
  process.env.DSH_HOME = dshHome
  const viaFile = await createProposal(root2, {})
  assert(viaFile && String(viaFile.note || '').includes('LLM 提案失败'), '凭据文件 + 空 cfg 进入 LLM 路径')
  assert(!String(viaFile.note || '').includes('无 LLM 凭据'), '不再误报无凭据')
} finally {
  Object.assign(process.env, saved)
  fs.rmSync(base, { recursive: true, force: true })
}
console.log(`PASS 40-proposal-key ${ok} 断言`)
