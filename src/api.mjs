import fs from 'node:fs'
import path from 'node:path'
import * as mem from '../core/mem.mjs'
import { memPaths, readIf, listJsonl, readJsonl, byteLen, appendLine, sha256 } from './util.mjs'
import { normalizeForDedupe, truncate } from './filter.mjs'
import * as triage from './triage.mjs'

export const L1_LIMIT = 1800

export function layerStatus(root, cfg = {}) {
  const P = memPaths(root, cfg)
  let base = {}
  try { base = mem.status({ root, cfg }) } catch (err) { base = { ok: false, error: String((err && err.message) || err) } }
  // v0.3: drop the legacy health/onboarding/global fields from core status. L1 is a
  // free hot-swap slot (0 bytes is fine), and the two AGENTS.md files are expected to
  // stay empty because injection now goes through systemPrompt.section.
  const { health: _h, onboarding: _o, global: _g, l1Snapshot: _s, ...rest } = base || {}
  const records = listJsonl(P.buffer).flatMap((f) => readJsonl(f))
  const manual = records.filter((r) => r.origin === 'manual').length
  const legacy = (readIf(P.legacyBuffer) || '').split('\n').filter((l) => l.trim()).length
  let proposals = 0
  try { proposals = fs.readdirSync(P.proposals).filter((n) => n.endsWith('.md')).length } catch { /* none */ }
  const l1Raw = readIf(P.l1)
  const globalRaw = readIf(P.globalL1)
  const l1Bytes = byteLen(l1Raw || '')
  const globalBytes = byteLen(globalRaw || '')
  const budget = l1Bytes + globalBytes
  const issues = []
  if (!fs.existsSync(P.dir)) issues.push({ level: 'error', code: 'MISSING_DIR', msg: 'memory 目录不存在' })
  else if (!fs.existsSync(P.l2)) issues.push({ level: 'error', code: 'MISSING_L2', msg: 'L2_KNOWLEDGE.md 不存在' })
  if (budget > L1_LIMIT) issues.push({ level: 'warn', code: 'L1_OVER', msg: `L1+GLOBAL ${budget} 字节，超预算 ${L1_LIMIT}` })
  return {
    ...rest,
    ok: fs.existsSync(P.dir),
    dir: P.dir,
    health: { ok: !issues.some((i) => i.level === 'error'), issues },
    global: { file: P.globalL1, bytes: globalBytes, injected: globalBytes > 0 },
    buffer: { manual, auto: records.length - manual, total: records.length, legacy },
    proposals,
    l1: { bytes: l1Bytes, globalBytes, budget, limit: L1_LIMIT, over: budget > L1_LIMIT },
  }
}

export function recall({ root, cfg = {}, query = '', scope = 'hot', limit = 40 } = {}) {
  const P = memPaths(root, cfg)
  const rel = (f) => {
    let r = String(f || '')
    if (!r) return r
    if (path.isAbsolute(r)) {
      const p = path.relative(P.root, r)
      if (p && !p.startsWith('..')) r = p
    }
    return r.split(path.sep).join('/')
  }
  const raw = scope === 'raw'
  let base = { ok: false, hits: [], scanned: 0 }
  try { base = mem.recall({ root, cfg, query, limit, includeRaw: raw }) } catch (err) { base = { ok: false, error: String((err && err.message) || err) } }
  base = { ...base, hits: (base.hits || []).map((h) => ({ ...h, file: rel(h.file) })) }
  if (raw) return { ...base, scope: 'raw' }
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  const bufferHits = []
  for (const file of listJsonl(P.buffer)) {
    readJsonl(file).forEach((r, i) => {
      const blob = `${r.user || ''}\n${r.assistant || ''}`
      if (terms.length && terms.every((t) => blob.toLowerCase().includes(t))) {
        bufferHits.push({ file: `memory/buffer/${path.basename(file)}`, line: i + 1, text: truncate(blob, 200) })
      }
    })
  }
  // 热库命中太少时，自动顺延穿透 L3_RAW 原文字典（保真：少跑一次 glob）。
  let hits = [...base.hits, ...bufferHits.slice(0, 10)]
  let fallbackRaw = false
  if (hits.length < 2 && terms.length) {
    try {
      const rr = mem.recall({ root, cfg, query, limit: Math.min(Number(limit) || 40, 20), includeRaw: true })
      const extra = (rr.hits || []).map((h) => ({ ...h, file: rel(h.file) }))
      const seen = new Set(hits.map((h) => `${h.file}:${h.line}`))
      for (const h of extra) {
        const k = `${h.file}:${h.line}`
        if (!seen.has(k)) { hits.push(h); seen.add(k) }
      }
      fallbackRaw = extra.length > 0
    } catch { /* raw 不可用时静默降级 */ }
  }
  return { ...base, scope: 'hot', hits, bufferHits: bufferHits.slice(0, 10), fallbackRaw }
}

export function append({ root, cfg = {}, text = '', tags = [] } = {}) {
  const P = memPaths(root, cfg)
  const blob = String(text || '').trim()
  if (!blob) return { ok: false, error: '空内容' }
  const key = normalizeForDedupe(blob)
  const hay = [readIf(P.l2), readIf(P.l3), readIf(P.legacyBuffer), ...listJsonl(P.buffer).map((f) => readIf(f))]
    .filter(Boolean).join('\n').toLowerCase()
  if (hay.includes(key)) return { ok: true, duplicate: true, message: '内容已在 L2/L3/缓冲中，未重复写入' }
  appendLine(path.join(P.buffer, 'manual.jsonl'), {
    ts: new Date().toISOString(), origin: 'manual', dedupeKey: sha256(blob), user: blob, tags, sessionId: null, seq: null,
  })
  return { ok: true, duplicate: false, file: 'memory/buffer/manual.jsonl' }
}

/** Guard-side check: is this tool call writing a memory core asset directly? */
export function isL1Write(toolName, args, root, cfg = {}) {
  if (!['write', 'edit', 'append', 'multiedit', 'apply_patch'].includes(String(toolName || '').toLowerCase())) return null
  const P = memPaths(root, cfg)
  const target = args && (args.file_path || args.path || args.filePath || args.target)
  if (typeof target !== 'string') return null
  const abs = path.resolve(root, target)
  const base = path.basename(abs).toLowerCase()
  const guarded = new Set([
    path.basename(P.l1).toLowerCase(),
    path.basename(P.globalL1).toLowerCase(),
    path.basename(P.l2).toLowerCase(),
    path.basename(P.l3).toLowerCase(),
  ])
  const inside = (dir) => {
    const rel = path.relative(dir, abs)
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel)
  }
  if (guarded.has(base)) return abs
  if (base === 'agents.md') return (inside(P.dir) || abs === path.join(path.resolve(root), 'AGENTS.md')) ? abs : null
  if (inside(P.buffer)) return abs
  return null
}

export { triage }

export { recall as layerRecall, append as layerAppend }
