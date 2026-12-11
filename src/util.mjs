import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const sha256 = (v) => crypto.createHash('sha256').update(String(v ?? '')).digest('hex')
export const byteLen = (s) => Buffer.byteLength(String(s ?? ''), 'utf8')

export function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

export function memPaths(root, cfg = {}) {
  const base = path.resolve(root)
  const dir = path.isAbsolute(cfg.dir || '') ? path.resolve(cfg.dir) : path.join(base, cfg.dir || 'memory')
  return {
    root: base,
    dir,
    l0: path.join(dir, 'L0_RECENT.md'),
    l1: path.join(dir, 'L1_CORE_MEMORY.md'),
    l2: path.join(dir, 'L2_KNOWLEDGE.md'),
    l3: path.join(dir, 'L3_ARCHIVE_MEMORY.md'),
    raw: path.join(dir, 'L3_RAW'),
    globalL1: path.join(dir, 'GLOBAL_L1_CORE.md'),
    recallMap: path.join(dir, 'recall_map.json'),
    legacyBuffer: path.join(dir, 'temp_new_memory.log'),
    buffer: path.join(dir, 'buffer'),
    state: path.join(dir, 'buffer', '.state'),
    lock: path.join(dir, 'buffer', '.triage.lock'),
    applied: path.join(dir, 'applied'),
    proposals: path.join(dir, 'proposals'),
    backups: path.join(dir, 'backups'),
  }
}

export function sidFile(sid) {
  return String(sid || 'unknown').replace(/[^\w.-]+/g, '_').slice(0, 80)
}

export function readIf(p) {
  try { return fs.readFileSync(p, 'utf8') } catch { return null }
}

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true })
}

export function writeAtomic(p, text) {
  ensureDir(path.dirname(p))
  const tmp = `${p}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, p)
}

/** Append one JSONL line. O_APPEND keeps concurrent multi-process appends whole-line. */
export function appendLine(p, obj) {
  ensureDir(path.dirname(p))
  fs.appendFileSync(p, JSON.stringify(obj) + '\n')
}

export function listJsonl(dir) {
  let names = []
  try { names = fs.readdirSync(dir) } catch { return [] }
  return names.filter((n) => n.endsWith('.jsonl')).sort().map((n) => path.join(dir, n))
}

export function readJsonl(file) {
  const text = readIf(file)
  if (!text) return []
  const out = []
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t) continue
    try { out.push(JSON.parse(t)) } catch { /* skip torn line */ }
  }
  return out
}

/**
 * 插件配置白名单合并：只接受已知键并做类型校验，未知旧键（如 archiveEveryHours）忽略。
 * 供 index.js 的 apply() 与测试共用，避免配置悄悄丢失或透传脏值。
 */
const CONFIG_STRING_KEYS = ['dir', 'workspace', 'apiBase', 'model', 'apiKeyEnv']
const CONFIG_NUMBER_KEYS = ['autoDreamThreshold', 'autoDreamCooldownMs']

export function mergePluginConfig(config = {}, base = {}) {
  const out = { ...base }
  if (!config || typeof config !== 'object') return out
  for (const key of CONFIG_STRING_KEYS) {
    const v = config[key]
    if (typeof v === 'string' && v.trim()) out[key] = v.trim()
  }
  if (typeof config.autoApply === 'boolean') out.autoApply = config.autoApply
  for (const key of CONFIG_NUMBER_KEYS) {
    const n = Number(config[key])
    if (Number.isFinite(n) && n > 0) out[key] = Math.round(n)
  }
  if (Array.isArray(config.extraInputs)) {
    out.extraInputs = config.extraInputs
      .filter((x) => typeof x === 'string' && x.trim())
      .map((x) => x.trim())
  }
  return out
}
