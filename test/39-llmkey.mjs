import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveApiKey } from '../src/dream.mjs'

const assert = (c, m) => { if (!c) throw new Error(`${ok + 1} ${m}`); ok += 1 }
let ok = 0
const cfg = { apiKeyEnv: 'DEEPSEEK_API_KEY' }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llmkey-'))

// 1) 环境变量优先
assert(resolveApiKey(cfg, { DEEPSEEK_API_KEY: 'sk-env' }).source === 'env', '环境变量优先')

// 2) 无环境变量时读 DSH 凭据文件
fs.mkdirSync(path.join(tmp, '.dsh'), { recursive: true })
fs.writeFileSync(path.join(tmp, '.dsh', '.credentials.yaml'), 'refs:\n  DEEPSEEK_API_KEY: sk-file-123\n', 'utf8')
const fromFile = resolveApiKey(cfg, { HOME: tmp, DSH_HOME: path.join(tmp, '.dsh') })
assert(fromFile && fromFile.source === 'credentials.yaml' && fromFile.key === 'sk-file-123', '读 credentials.yaml')

// 3) DSH_HOME 直指 .dsh 目录时也能读到
const fromHome = resolveApiKey(cfg, { HOME: tmp, DSH_HOME: path.join(tmp, '.dsh') })
assert(fromHome.key === 'sk-file-123', 'DSH_HOME 生效')

// 4) 都没有返回 null（不抛错）
assert(resolveApiKey(cfg, { DSH_HOME: tmp + '/nope', USERPROFILE: tmp + '/nope', HOME: tmp + '/nope' }) === null, '缺凭据返回 null')

// 5) 空 cfg（服务层入口就是空对象）也按默认键名 DEEPSEEK_API_KEY 查找
assert(resolveApiKey({}, { DEEPSEEK_API_KEY: 'sk-default' }).key === 'sk-default', '空 cfg 用默认键名')

// 6) 值带引号也能解析
fs.writeFileSync(path.join(tmp, '.dsh', '.credentials.yaml'), 'refs:\n  DEEPSEEK_API_KEY: "sk-quoted"\n', 'utf8')
assert(resolveApiKey(cfg, { HOME: tmp, DSH_HOME: path.join(tmp, '.dsh') }).key === 'sk-quoted', '去引号')

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`PASS 39-llmkey ${ok} 断言`)
