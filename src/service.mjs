/**
 * P4 UI 后端服务层：纯函数、与传输无关（HTTP 路由 / IPC 适配器只做薄包装）。
 * 所有写操作都走既有引擎（快照备份、1800B 闸门、ops 熔断、L3 归档）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as mem from '../core/mem.mjs'
import * as archive from '../core/archive.mjs'
import { memPaths, readIf, writeAtomic, ensureDir, stamp, listJsonl, readJsonl, sha256, byteLen, appendLine } from './util.mjs'
import { snapshotBackup, acquireLock } from './store.mjs'
import { commit, prep, writeProposal, loadExtraInputs } from './triage.mjs'
import { listSections, applyOps, archiveEntries } from './ops.mjs'
import { dream as dreamRun, resolveApiKey } from './dream.mjs'
import { truncate } from './filter.mjs'

export const L1_LIMIT = 1800
const PREVIEW = 400

function p(root, cfg) { return memPaths(root, cfg) }

function listDirs(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() } catch { return [] }
}

export function panelStatus(root, cfg = {}) {
  const P = p(root, cfg)
  // 首启/首查即补骨架：只补缺失文件，绝不动老用户内容。
  try { ensureMemoryInit(root, cfg) } catch { /* 建库失败不阻塞只读状态 */ }
  const l1Text = readIf(P.l1)
  const globalText = readIf(P.globalL1)
  const l2Text = readIf(P.l2) || ''
  const l3Text = readIf(P.l3) || ''
  const buffer = { manual: 0, auto: 0, other: 0, total: 0 }
  for (const file of listJsonl(P.buffer)) {
    for (const rec of readJsonl(file)) {
      buffer.total += 1
      if (rec.origin === 'manual') buffer.manual += 1
      else if (rec.origin === 'auto_turn') buffer.auto += 1
      else buffer.other += 1
    }
  }
  const legacyText = readIf(P.legacyBuffer) || ''
  buffer.legacy = legacyText.split(String.fromCharCode(10)).filter((l) => l.trim()).length
  return {
    ok: true,
    dir: P.dir,
    l1: {
      file: P.l1, bytes: byteLen(l1Text ?? ''), present: l1Text != null,
      globalFile: P.globalL1, globalBytes: byteLen(globalText ?? ''), globalPresent: globalText != null,
      budget: byteLen(l1Text ?? '') + byteLen(globalText ?? ''), limit: L1_LIMIT, over: byteLen(l1Text ?? '') + byteLen(globalText ?? '') > L1_LIMIT,
    },
    l2: { file: P.l2, bytes: byteLen(l2Text), sections: listSections(l2Text).sections.length },
    l3: { file: P.l3, bytes: byteLen(l3Text) },
    buffer,
    proposals: listProposals(root, cfg),
    backups: listBackups(root, cfg),
    ...(() => {
      const conf = readConfig(root, cfg)
      const backups = listBackups(root, cfg)
      const last = readLastDream(root, cfg)
      const enabled = typeof conf.autoApply === 'boolean' ? conf.autoApply : (cfg.autoApply === false ? false : true)
      return {
        autoDream: {
          enabled,
          threshold: Number(conf.autoDreamThreshold ?? cfg.autoDreamThreshold ?? 20),
          cooldownMs: Number(conf.autoDreamCooldownMs ?? cfg.autoDreamCooldownMs ?? 600000),
          lastAt: (last && last.at) || null,
          lastMode: (last && (last.mode || last.state)) || null,
        },
        autoDreamEnabled: enabled,
        lastDreamAt: (last && last.at) || null,
        hasUndoableBackup: backups.some((b) => !b.stamp.startsWith('pre-restore') && fs.existsSync(path.join(b.dir, 'L2_KNOWLEDGE.md'))),
        bufferTotal: buffer.total,
        proposalsCount: (listProposals(root, cfg) || []).length,
        extras: (() => { try { return loadExtraInputs(root, cfg).map((x) => ({ file: x.file, lines: x.lines.length })) } catch { return [] } })(),
        backupsCount: backups.length,
      }
    })(),
  }
}

/* ---------- L1 热插拔读写 ---------- */

export function readL1(root, cfg = {}, which = 'l1') {
  const P = p(root, cfg)
  const file = which === 'global' ? P.globalL1 : P.l1
  const text = readIf(file) ?? ''
  return { ok: true, which: which === 'global' ? 'global' : 'l1', file, bytes: byteLen(text), text }
}

export function saveL1(root, cfg = {}, { which = 'l1', text = '', force = false } = {}) {
  const P = p(root, cfg)
  const isGlobal = which === 'global'
  const file = isGlobal ? P.globalL1 : P.l1
  if (typeof text !== 'string') throw new Error('text 必须是字符串')
  if (byteLen(text) > 64 * 1024) throw new Error('L1 文本超 64KB，拒绝写入')
  const other = isGlobal ? readIf(P.l1) : readIf(P.globalL1)
  const combined = byteLen(text) + byteLen(other ?? '')
  if (combined > L1_LIMIT && !force) {
    throw new Error(`L1+GLOBAL ${combined}B 超 ${L1_LIMIT}B 预算：请把低频条目移入 L2；确需写入请显式 force:true。`)
  }
  snapshotBackup(P.dir, P.backups, stamp())
  writeAtomic(file, text)
  return { ok: true, file, bytes: byteLen(text), combined, over: combined > L1_LIMIT }
}

/* ---------- 缓冲列表与删除 ---------- */

export function listBuffer(root, cfg = {}) {
  const P = p(root, cfg)
  const out = []
  for (const file of listJsonl(P.buffer)) {
    const name = path.basename(file)
    const lines = String(readIf(file) ?? '').split(String.fromCharCode(10))
    lines.forEach((line, i) => {
      const t = line.trim()
      if (!t) return
      let rec = {}
      try { rec = JSON.parse(t) } catch { rec = { text: t, origin: 'unknown' } }
      const body = String(rec.text ?? rec.user ?? rec.summary ?? '')
      out.push({
        id: `${name}::${recordKey(rec, t)}`, file: name, index: i, origin: rec.origin ?? 'unknown',
        ts: rec.ts ?? '', session: rec.sessionId ?? rec.session ?? '', seq: rec.seq ?? null,
        bytes: byteLen(t), preview: body.length > PREVIEW ? body.slice(0, PREVIEW) + '…' : body,
      })
    })
  }
  return { ok: true, records: out, total: out.length }
}

/** 稳定删除键：优先 dedupeKey；旧行无 dedupeKey 时用原行内容 sha1 前 12 位（行号会漂移，不能用）。 */
function recordKey(rec, raw) {
  if (rec && typeof rec.dedupeKey === 'string' && rec.dedupeKey) return rec.dedupeKey
  return 'h:' + sha256(String(raw ?? '').trim()).slice(0, 12)
}

export function deleteBuffer(root, cfg = {}, { id = '' } = {}) {
  const m = /^(.+?)::(.+)$/.exec(String(id))
  if (!m) throw new Error('id 形如 <file>.jsonl::<dedupeKey>')
  const P = p(root, cfg)
  const file = path.join(P.buffer, m[1])
  if (!file.startsWith(P.buffer + path.sep)) throw new Error('非法缓冲文件名')
  const want = m[2]
  const lines = String(readIf(file) ?? '').split(String.fromCharCode(10))
  let removed = 0
  const kept = []
  for (const line of lines) {
    const t = line.trim()
    if (!t) continue
    let rec = {}
    try { rec = JSON.parse(t) } catch { rec = { text: t, origin: 'unknown' } }
    if (recordKey(rec, t) === want) { removed += 1; continue }
    kept.push(line)
  }
  if (!removed) throw new Error('该记录不存在或已删除，请刷新')
  if (kept.length) writeAtomic(file, kept.join(String.fromCharCode(10)) + String.fromCharCode(10))
  else fs.unlinkSync(file)
  return { ok: true, removed: want, count: removed, left: kept.length }
}

/* ---------- 提案 ---------- */

export function appendManual(root, cfg = {}, { text = '', tags = [] } = {}) {
  const P = p(root, cfg)
  const body = String(text || '').trim()
  if (!body) throw new Error('内容为空')
  if (byteLen(body) > 2000) throw new Error('单条超 2000 字节，请拆分')
  const file = path.join(P.buffer, 'manual.jsonl')
  const key = 'manual:' + sha256(body).slice(0, 12)
  const exists = readJsonl(file).some((r) => r && r.dedupeKey === key)
  if (exists) return { ok: true, deduped: true, id: 'manual.jsonl::' + key }
  appendLine(file, { ts: stamp(), origin: 'manual', sessionId: 'manual', user: body, text: body, tags: Array.isArray(tags) ? tags : [], dedupeKey: key })
  return { ok: true, deduped: false, id: 'manual.jsonl::' + key }
}

function oldLinesFor(l2text, op) {
  const anchors = [op && (op.oldAnchor || op.anchor), ...(op && Array.isArray(op.oldAnchors) ? op.oldAnchors : [])]
    .map((x) => String(x || '').trim())
    .filter(Boolean)
  if (!anchors.length) return []
  const lines = String(l2text || '').split(/\r?\n/)
  const out = []
  for (const a of anchors) {
    for (const l of lines) {
      const t = l.trim()
      if (t.includes(a) && !out.includes(t)) out.push(t)
    }
  }
  return out.slice(0, 6)
}

function enrichOps(l2text, ops) {
  return (Array.isArray(ops) ? ops : []).map((op) => ({
    kind: String(op.kind || ''),
    section: String(op.section || ''),
    text: String(op.text || ''),
    oldLines: oldLinesFor(l2text, op),
  }))
}

export function listProposals(root, cfg = {}) {
  const P = p(root, cfg)
  const l2text = readIf(P.l2) ?? ''
  const out = []
  try {
    for (const name of fs.readdirSync(P.proposals).sort()) {
      if (!name.endsWith('.md')) continue
      const file = path.join(P.proposals, name)
      const st = fs.statSync(file)
      const text = readIf(file) ?? ''
      const digest = text.match(/digest：`([0-9a-f]+)`/)?.[1] ?? null
      let ops = []
      try { ops = proposalOps(file).ops } catch { ops = [] }
      let side = null
      try { side = JSON.parse(readIf(file.replace(/\.md$/, '.json')) ?? 'null') } catch { side = null }
      if ((!ops || !ops.length) && side && Array.isArray(side.ops)) ops = side.ops
      const mat = (text.split(/^## 待整理素材[ \t]*$/m)[1] || '').split(/^## /m)[0].trim()
      out.push({
        name,
        bytes: st.size,
        mtime: new Date(st.mtimeMs).toISOString(),
        digest,
        ops: enrichOps(l2text, ops),
        hasOps: !!(ops && ops.length),
        materials: mat.slice(0, 1400),
        picked: (side && side.picked) || [],
      })
    }
  } catch { /* 无提案 */ }
  return out
}

export function discardProposal(root, cfg = {}, { name = '' } = {}) {
  const P = p(root, cfg)
  const abs = path.isAbsolute(name) ? name : path.join(P.proposals, name)
  if (!abs.startsWith(P.proposals + path.sep)) throw new Error('提案必须位于 memory/proposals 下')
  if (!fs.existsSync(abs)) throw new Error('提案不存在')
  fs.unlinkSync(abs)
  const json = abs.replace(/\.md$/, '.json')
  if (fs.existsSync(json)) fs.unlinkSync(json)
  return { ok: true, discarded: path.basename(abs) }
}

export function createProposal(root, cfg = {}) {
  const found = (cfg && cfg.apiKey) ? { key: cfg.apiKey } : resolveApiKey(cfg)
  if (!found) {
    const r = writeProposal(root, cfg)
    const counts = r.counts || { manual: 0, auto: 0, legacy: 0, extra: 0 }
    return { ok: true, file: r.file, digest: r.digest, ops: [], counts, consumed: (counts.manual || 0) + (counts.auto || 0), note: '无 LLM 凭据，已生成素材提案（无结构化 ops）' }
  }
  return dreamRun({ root, cfg: { ...cfg, apiKey: found.key } }).then((r) => ({ ...r, file: r.proposal })).catch((err) => {
    const r = writeProposal(root, cfg)
    const counts = r.counts || { manual: 0, auto: 0, legacy: 0, extra: 0 }
    return { ok: true, file: r.file, digest: r.digest, ops: [], counts, consumed: (counts.manual || 0) + (counts.auto || 0), note: 'LLM 提案失败：' + String((err && err.message) || err) }
  })
}

function proposalOps(file) {
  const text = readIf(file) ?? ''
  const mdDigest = text.match(/digest：`([0-9a-f]+)`/)?.[1] ?? ''
  // 1) 优先读同名 .json 伴生文件：结构稳定，避免 Markdown 围栏解析歧义。
  let side = null
  try { side = JSON.parse(readIf(file.replace(/\.md$/, '.json')) ?? 'null') } catch { side = null }
  const sideOps = side && Array.isArray(side.ops) ? side.ops : null
  const digest = side && typeof side.digest === 'string' && /^[0-9a-f]+$/.test(side.digest) ? side.digest : mdDigest
  if (sideOps) return { digest, ops: sideOps }
  // 2) 回退解析 .md：兼容 ```json ops / ```ops / 纯 ```json 三种围栏；正文可为数组或 {ops:[]}。
  const m = /```(?:json\s*ops|json|ops)[ \t]*\r?\n([\s\S]*?)```/i.exec(text)
  let ops = []
  if (m) {
    try {
      const parsed = JSON.parse(m[1])
      ops = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.ops) ? parsed.ops : [])
    } catch { ops = [] }
  }
  return { digest, ops }
}

export function applyProposal(root, cfg = {}, { file = '', force = false } = {}) {
  const abs = path.isAbsolute(file) ? file : path.join(p(root, cfg).proposals, file)
  if (!abs.startsWith(p(root, cfg).dir + path.sep)) throw new Error('提案必须位于 memory/proposals 下')
  const { digest, ops } = proposalOps(abs)
  if (!digest) throw new Error('提案缺少 digest，请重新生成')
  return commit({ root, cfg, digest, ops, force })
}

/* ---------- 备份与回滚 ---------- */

export function snapshotNow(root, cfg = {}) {
  const P = p(root, cfg)
  const s = stamp()
  const r = snapshotBackup(P.dir, P.backups, s)
  return { ok: true, stamp: r.stamp, dest: r.dest, files: r.files }
}

export function listBackups(root, cfg = {}) {
  const P = p(root, cfg)
  const out = []
  for (const name of listDirs(P.backups)) {
    const dir = path.join(P.backups, name)
    let files = 0
    let bytes = 0
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, e.name); if (e.isDirectory()) walk(q); else { files += 1; bytes += fs.statSync(q).size } } }
    try { walk(dir) } catch { /* skip */ }
    out.push({ stamp: name, files, bytes, dir })
  }
  return out.reverse()
}

export function restoreBackup(root, cfg = {}, { stamp: name = '' } = {}) {
  const P = p(root, cfg)
  const src = path.join(P.backups, String(name))
  if (!fs.existsSync(src)) throw new Error('快照不存在：' + name)
  const manifest = (readIf(path.join(src, 'MANIFEST.sha256')) ?? '').trim()
  if (!manifest) throw new Error('快照缺少 MANIFEST，拒绝恢复')
  const entries = manifest.split(String.fromCharCode(10)).filter(Boolean).map((line) => {
    const [hash, rel] = line.trim().split(/\s{2}/)
    return { hash, rel }
  })
  const check = []
  for (const e of entries) {
    const f = path.join(src, e.rel)
    const text = readIf(f)
    check.push({ rel: e.rel, ok: text != null && sha256(text) === e.hash, exists: text != null })
  }
  const bad = check.filter((c) => !c.ok)
  if (bad.length) throw new Error('快照校验失败：' + bad.map((b) => b.rel).join(', '))
  const preBackup = snapshotBackup(P.dir, P.backups, 'pre-restore-' + stamp())
  let restored = []
  for (const e of entries) {
    if (!/^(L2_KNOWLEDGE\.md|L3_ARCHIVE_MEMORY\.md)$/.test(e.rel)) continue
    writeAtomic(path.join(P.dir, e.rel), readIf(path.join(src, e.rel)) ?? '')
    restored.push(e.rel)
  }
  return { ok: true, from: name, restored, prefixedBackup: preBackup.stamp }
}

/* ---------- 分节与搜索 ---------- */

export function l2Sections(root, cfg = {}) {
  const { lines, sections } = listSections(readIf(p(root, cfg).l2) || '')
  return {
    ok: true,
    sections: sections.map((s) => ({
      title: s.title, start: s.start + 1, end: s.end, lines: s.end - s.start,
      body: lines.slice(s.start + 1, s.end).join(String.fromCharCode(10)).trim(),
    })),
  }
}

export function searchMemory(root, cfg = {}, { query = '', scope = 'hot', limit = 20 } = {}) {
  const q = String(query || '').trim()
  if (!q) return { ok: true, hits: [], scanned: 0 }
  if (scope !== 'raw') {
    const r = mem.recall({ root, cfg, query: q, limit: Math.min(Number(limit) || 20, 40), includeRaw: false })
    return { ok: true, scope: 'hot', hits: r.hits ?? [], scanned: r.scanned ?? 0 }
  }
  const P = p(root, cfg)
  const hits = []
  let scanned = 0
  let budget = 2500
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  const files = [P.l3]
  const raw = path.join(P.dir, 'L3_RAW')
  try { for (const n of fs.readdirSync(raw).sort()) if (n.endsWith('.md')) files.push(path.join(raw, n)) } catch { /* no raw */ }
  outer: for (const file of files) {
    const text = readIf(file)
    if (text == null) continue
    scanned += 1
    const lines = text.split(String.fromCharCode(10))
    for (let i = 0; i < lines.length; i += 1) {
      const low = lines[i].toLowerCase()
      if (!terms.every((t) => low.includes(t))) continue
      const snippet = lines[i].slice(0, 220)
      hits.push({ file: path.relative(P.dir, file), line: i + 1, text: snippet })
      budget -= byteLen(snippet)
      if (hits.length >= Math.min(Number(limit) || 20, 60) || budget <= 0) break outer
    }
  }
  return { ok: true, scope: 'raw', hits, scanned, truncated: budget <= 0 }
}

export { prep, commit }

/* ---------- P5 无感化：配置 / 自动整理 / 撤销 / 统一搜索 / 归档 ---------- */

function readConfig(root, cfg = {}) {
  try { return JSON.parse(readIf(path.join(p(root, cfg).dir, 'config.json')) || '{}') } catch { return {} }
}

export function readLastDream(root, cfg = {}) {
  const P = p(root, cfg)
  for (const name of ['.last-dream', '.auto-dream.json']) {
    try {
      const o = JSON.parse(readIf(path.join(P.dir, name)) || 'null')
      if (o) return o
    } catch { /* ignore */ }
  }
  return null
}

export function saveConfig(root, cfg = {}, patch = {}) {
  const P = p(root, cfg)
  const next = { ...readConfig(root, cfg) }
  if (typeof patch.autoApply === 'boolean') next.autoApply = patch.autoApply
  if (Number.isFinite(Number(patch.autoDreamThreshold))) next.autoDreamThreshold = Math.max(5, Math.min(500, Math.round(Number(patch.autoDreamThreshold))))
  if (Number.isFinite(Number(patch.autoDreamCooldownMs))) next.autoDreamCooldownMs = Math.max(60000, Math.round(Number(patch.autoDreamCooldownMs)))
  // 允许切模型/端点：如 deepseek-reasoner、自建兼容端点。
  for (const key of ['model', 'apiBase', 'apiKeyEnv']) {
    if (typeof patch[key] === 'string' && patch[key].trim()) next[key] = patch[key].trim()
  }
  snapshotBackup(P.dir, P.backups, 'pre-config-' + stamp())
  writeAtomic(path.join(P.dir, 'config.json'), JSON.stringify(next, null, 2) + String.fromCharCode(10))
  return { ok: true, config: next }
}

/** 撤销最近一次整理：恢复到 `.last-dream` 对应的快照；恢复前自动再备份当前状态。 */
export function undoLast(root, cfg = {}) {
  const P = p(root, cfg)
  const last = readLastDream(root, cfg)
  const list = listBackups(root, cfg)
  let target = null
  if (last && last.stamp) target = list.find((b) => b.stamp === last.stamp) || null
  if (!target) target = list.find((b) => !b.stamp.startsWith('pre-')) || null
  if (!target) throw new Error('没有可撤销的整理快照')
  if (!fs.existsSync(path.join(target.dir, 'L2_KNOWLEDGE.md'))) throw new Error('该快照不含 L2，无法撤销')
  const r = restoreBackup(root, cfg, { stamp: target.stamp })
  return { ...r, ok: true, undoOf: target.stamp }
}

/** 统一大搜索：L2/L3 索引/buffer（hot）+ L3/L3_RAW（raw），合并去重并限量。 */
export function searchAll(root, cfg = {}, { query = '', limit = 30 } = {}) {
  const q = String(query || '').trim()
  if (!q) return { ok: true, scope: 'all', hits: [], scanned: 0 }
  const cap = Math.max(1, Math.min(Number(limit) || 30, 60))
  const hot = mem.recall({ root, cfg, query: q, limit: Math.min(cap, 20), includeRaw: false })
  const hits = []
  const seen = new Set()
  const push = (h) => {
    const key = String(h.file || '') + ':' + String(h.line || '') + ':' + String(h.text || '').slice(0, 80)
    if (seen.has(key)) return
    seen.add(key)
    hits.push(h)
  }
  for (const h of hot.hits || []) {
    const f = String(h.file || '')
    const kind = f.startsWith('L2_') ? '知识' : (f.includes('buffer') ? '对话' : '档案')
    push({ ...h, kind })
  }
  // 缓冲对话也纳入统一搜索（mem.recall 的 hot 档不一定含 buffer）
  if (hits.length < cap) {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
    for (const file of listJsonl(p(root, cfg).buffer)) {
      const name = path.basename(file)
      const lines = String(readIf(file) ?? '').split(String.fromCharCode(10))
      for (let i = 0; i < lines.length; i += 1) {
        const low = lines[i].toLowerCase()
        if (!terms.every((t) => low.includes(t))) continue
        push({ file: 'buffer/' + name, line: i + 1, text: lines[i].slice(0, 220), kind: '对话' })
        if (hits.length >= cap) break
      }
      if (hits.length >= cap) break
    }
  }
  if (hits.length < cap) {
    const raw = searchMemory(root, cfg, { query: q, scope: 'raw', limit: cap - hits.length })
    for (const h of raw.hits || []) push({ ...h, kind: String(h.file || '').includes('L3_RAW') ? '原文' : '档案' })
  }
  return { ok: true, scope: 'all', hits: hits.slice(0, cap), scanned: hot.scanned || 0 }
}

/** 安全归档单条 L2 知识：先快照 -> 移除并写入 L3 -> 再写 L2（不销毁数据）。 */
export function archiveL2(root, cfg = {}, { section = '', anchor = '' } = {}) {
  const P = p(root, cfg)
  const sec = String(section || '').trim()
  const oldAnchor = String(anchor || '').trim()
  if (!sec || !oldAnchor) throw new Error('需要 section 与 anchor（要移出的旧条目原文片段）')
  const release = acquireLock(P.lock)
  try {
    const l2 = readIf(P.l2) || ''
    const s = stamp()
    const r = applyOps(l2, [{ kind: 'archive', section: sec, oldAnchor }])
    const backup = snapshotBackup(P.dir, P.backups, s)
    const cur = readIf(P.l3) || ('# L3' + String.fromCharCode(10))
    const entries = archiveEntries(s, r.archived, sec)
    if (entries.length) {
      writeAtomic(P.l3, cur.trimEnd() + String.fromCharCode(10, 10) + '## 手动归档 ' + s + String.fromCharCode(10) + entries.map((x) => '- ' + x).join(String.fromCharCode(10)) + String.fromCharCode(10))
    }
    writeAtomic(P.l2, r.text)
    return { ok: true, stamp: s, archived: r.archived, backup: backup.dest }
  } finally { release() }
}

export function exportAgents(root, cfg = {}) {
  const P = p(root, cfg)
  const text = [readIf(P.globalL1) || '', readIf(P.l1) || ''].filter(Boolean).join(String.fromCharCode(10, 10))
  const file = path.join(P.dir, 'AGENTS.export.md')
  writeAtomic(file, '# 由 dsh-memory-layers 导出的指令快照（自动生成，勿手改）' + String.fromCharCode(10, 10) + text + String.fromCharCode(10))
  return { ok: true, file, bytes: byteLen(text) }
}

const AUTO_DREAM_LOCK_STALE_MS = 10 * 60 * 1000

function readAutoDreamState(P) {
  try { return JSON.parse(readIf(path.join(P.dir, '.auto-dream.json')) || 'null') } catch { return null }
}

/** 锁内容损坏或 at 超过 10 分钟，按崩溃残留处理（可被抢占）。 */
function readLockHolder(lock) {
  try {
    const o = JSON.parse(readIf(lock) || 'null')
    if (o && Number.isFinite(Number(o.at))) return o
  } catch { /* 损坏：返回 null */ }
  return null
}

const asyncSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 异步抢锁：与 store.acquireLock 同一套磁盘语义（wx 独占创建 + {pid,at}，过期可抢占），
 * 但等待用 await setTimeout 轮询而不是 Atomics.wait —— 后台微批跑在 Node 事件循环里，
 * 同步死等会卡住 HTTP 与 UI。等待期间响应暂停标记：返回 null 表示已暂停，调用方优雅退出。
 */
async function acquireLockAsync(lockPath, { timeoutMs = 60000, staleMs = AUTO_DREAM_LOCK_STALE_MS } = {}) {
  ensureDir(path.dirname(lockPath))
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (onboardPaused) return null
    try {
      const fd = fs.openSync(lockPath, 'wx')
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
      fs.closeSync(fd)
      return () => { try { fs.unlinkSync(lockPath) } catch { /* already gone */ } }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      const holder = readLockHolder(lockPath)
      if (!holder || Date.now() - Number(holder.at) > staleMs) {
        try { fs.unlinkSync(lockPath) } catch { /* raced */ }
        continue
      }
      if (Date.now() > deadline) throw new Error('onboard lock busy: another 整理 is still running')
      await asyncSleep(300)
    }
  }
}

/**
 * 无感自动整理：门槛 + 冷却 + 锁 + 防递归。返回对象里 `started` 为 true 时
 * 后台 promise 正在跑，调用方不要 await（绝不阻塞对话）。
 *
 * 防“报错连环空烧”：冷却基准取 `.last-dream` 与 `.auto-dream.json` 的较新时间，
 * 因此 LLM 失败（error 状态已带 at）后，冷却期内不会下一轮对话立即重试。
 * 调 LLM 前先过 L1 预算闸门：L1+GLOBAL 超 1800B 时整理结果无法可靠落盘，直接跳过。
 */
export function maybeAutoDream(root, cfg = {}, { force = false } = {}) {
  if (process.env.DSH_MEMORY_LAYERS_CHILD === '1') return { ok: true, skipped: 'child' }
  const P = p(root, cfg)
  const conf = readConfig(root, cfg)
  const enabled = typeof conf.autoApply === 'boolean' ? conf.autoApply : (cfg.autoApply === false ? false : true)
  if (!enabled) return { ok: true, skipped: 'disabled' }
  const threshold = Number(conf.autoDreamThreshold ?? cfg.autoDreamThreshold ?? 20)
  const cooldown = Number(conf.autoDreamCooldownMs ?? cfg.autoDreamCooldownMs ?? 600000)
  let total = 0
  for (const f of listJsonl(P.buffer)) total += readJsonl(f).length
  if (total < threshold) return { ok: true, skipped: 'below-threshold', total, threshold }

  const lastDream = readLastDream(root, cfg)
  const autoState = readAutoDreamState(P)
  const lastAt = Math.max(
    lastDream && lastDream.at ? Date.parse(lastDream.at) || 0 : 0,
    autoState && autoState.at ? Date.parse(autoState.at) || 0 : 0,
  )
  if (Date.now() - lastAt < cooldown) return { ok: true, skipped: 'cooldown', lastAt }

  const l1Bytes = byteLen(readIf(P.l1) || '') + byteLen(readIf(P.globalL1) || '')
  if (l1Bytes > L1_LIMIT && !force) {
    writeAtomic(path.join(P.dir, '.auto-dream.json'), JSON.stringify({
      at: new Date().toISOString(), state: 'skipped', reason: 'l1-over-budget', l1Bytes, limit: L1_LIMIT, total, threshold,
    }))
    return { ok: true, skipped: 'l1-over-budget', l1Bytes, limit: L1_LIMIT }
  }

  const lock = path.join(P.dir, '.auto-dream.lock')
  let fd = null
  try {
    fd = fs.openSync(lock, 'wx')
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
    const holder = readLockHolder(lock)
    const stale = !holder || Date.now() - Number(holder.at) > AUTO_DREAM_LOCK_STALE_MS
    if (!stale) return { ok: true, skipped: 'locked' }
    try { fs.unlinkSync(lock) } catch { /* raced */ }
    try { fd = fs.openSync(lock, 'wx') } catch { return { ok: true, skipped: 'locked' } }
  }
  try {
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
    fs.closeSync(fd)
  } catch { try { fs.closeSync(fd) } catch { /* ignore */ } }

  const at = new Date().toISOString()
  writeAtomic(path.join(P.dir, '.auto-dream.json'), JSON.stringify({ at, state: 'running', total, threshold }))
  const promise = dreamRun({ root, cfg, ...(cfg && cfg.llm ? { llm: cfg.llm } : {}) })
    .then((r) => {
      writeAtomic(path.join(P.dir, '.auto-dream.json'), JSON.stringify({ at: new Date().toISOString(), state: 'ok', stamp: (r && r.stamp) || null, ops: ((r && r.ops) || []).length }))
      return r
    })
    .catch((err) => {
      writeAtomic(path.join(P.dir, '.auto-dream.json'), JSON.stringify({ at: new Date().toISOString(), state: 'error', error: String((err && err.message) || err) }))
      return { ok: false, error: String((err && err.message) || err) }
    })
    .finally(() => {
      try { fs.unlinkSync(lock) } catch { /* already gone */ }
    })
  return { ok: true, started: true, total, threshold, at, promise }
}

export { readConfig }

/* ---------- 冷启动：幂等建库 + 历史会话分批导入 ---------- */

const TEMPLATE_MAP = [
  ['L0_RECENT.md', 'l0'],
  ['L1_CORE_MEMORY.md', 'l1'],
  ['L2_KNOWLEDGE.md', 'l2'],
  ['L3_ARCHIVE_MEMORY.md', 'l3'],
  ['GLOBAL_L1.md', 'globalL1'],
  ['recall_map.json', 'recallMap'],
]

function templateDir(cfg = {}) {
  if (cfg.templatesDir) return path.resolve(cfg.templatesDir)
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates')
}

/**
 * 幂等建库：只补缺失文件，绝不覆盖已有内容。
 * 新人首装（memory/ 不存在）与老用户（文件齐全）调用都安全，可重复调用。
 */
export function ensureMemoryInit(root, cfg = {}) {
  const P = p(root, cfg)
  const tdir = templateDir(cfg)
  const created = []
  const existed = []
  const missingTemplates = []
  for (const [tpl, key] of TEMPLATE_MAP) {
    const target = P[key]
    if (fs.existsSync(target)) { existed.push(key); continue }
    let body = null
    try { body = fs.readFileSync(path.join(tdir, tpl), 'utf8') } catch { body = null }
    if (body == null) { missingTemplates.push(tpl); continue }
    writeAtomic(target, body)
    created.push(key)
  }
  for (const d of [P.buffer, P.applied, P.proposals, P.backups, P.raw]) ensureDir(d)
  if (!fs.existsSync(P.legacyBuffer)) fs.writeFileSync(P.legacyBuffer, '')
  return { ok: true, dir: P.dir, created, existed, missingTemplates, initialized: created.length > 0 }
}

/** DSH 会话根目录：显式 cfg.sessionsDir 优先，其次 $DSH_HOME/sessions，最后 ~/.dsh/sessions。 */
export function sessionsRoot(cfg = {}) {
  if (cfg.sessionsDir) return path.resolve(cfg.sessionsDir)
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'sessions')
}

const ONBOARD_TTL_MS = 15000
const onboardCache = new Map()

/**
 * 只读盘点：当前工作区在 DSH sessions 目录下有多少历史会话尚未进台账。
 * 结果缓存 15s，避免面板轮询反复 stat 整棵会话树。
 */
export function scanOnboarding(root, cfg = {}) {
  const P = p(root, cfg)
  const dir = sessionsRoot(cfg)
  const key = P.dir + '|' + dir
  const hit = onboardCache.get(key)
  if (hit && Date.now() - hit.at < ONBOARD_TTL_MS) return hit.value
  let value
  try {
    ensureMemoryInit(root, cfg)
    const s = archive.scanState({ root, sessionsDir: dir })
    value = { ok: true, sessionsDir: dir, found: s.found, total: s.total, remaining: s.remaining, ledger: s.ledger, scope: 'workspace' }
  } catch (err) {
    value = { ok: false, sessionsDir: dir, found: false, total: 0, remaining: 0, ledger: 0, error: String((err && err.message) || err) }
  }
  onboardCache.set(key, { at: Date.now(), value })
  return value
}

/** 把块标题压成「用户：/助手：」正文，供导入摘要使用。 */
function blockBody(b = '') {
  const lines = String(b).split('\n')
  const head = lines[0] || ''
  const who = head.startsWith('### 用户') ? '用户：' : head.startsWith('### 助手') ? '助手：' : ''
  return who + lines.slice(2).join('\n').trim()
}

/**
 * 导入摘要：开篇主题 + 末尾最多 6 轮问答（含助手回答/结论），上限 1600 字符。
 * 目的：让后续 prep/dream 能看见「这段历史最后定了什么」，而不只是第一句话。
 */
function importDigest(meta, blocks) {
  const first = blocks.find((b) => b.startsWith('### 用户'))
  const topic = truncate(blockBody(first), 260)
  // 末尾每块单独压到 220 字符再拼，避免开篇长文把结论挤出 1600 窗口。
  const tail = blocks.slice(-6).map((b) => truncate(blockBody(b), 220)).filter(Boolean).join('\n')
  const head = `[历史导入] ${meta.title}｜session ${meta.sid}｜创建 ${archive.fmtTs(meta.created)}`
  return truncate(`${head}\n主题：${topic}\n末尾：\n${tail}`, 1600)
}

/**
 * 分批导入历史会话：每批严格最多 maxSessions 个。
 * 每会话：完整原文追加进 L3_RAW/<日期>-<短id>.md，同时在 buffer/import.jsonl
 * 写一条紧凑摘要（origin:'import'），后续照常走 prep → dream 流程。
 */
export function importBatch(root, cfg = {}, { sessionsDir, maxSessions = 5 } = {}) {
  ensureMemoryInit(root, cfg)
  const P = p(root, cfg)
  const dir = sessionsDir ? path.resolve(sessionsDir) : sessionsRoot(cfg)
  const limit = Math.max(1, Math.min(50, Number(maxSessions) || 5))
  const led = archive.loadLedger(P.dir)
  const own = archive.workspaceSessionsDir(dir, root)
  const all = own ? archive.listSessionFiles(dir, own) : []
  const pending = all.filter((it) => {
    const e = led.sessions[it.dirId]
    return !(e && e.archivedAt)
  })
  const picked = pending.slice(0, limit)
  const imported = []
  const skipped = []
  const nowIso = new Date().toISOString()
  for (const item of picked) {
    let raw = ''
    try { raw = archive.readSessionRaw(item.file) } catch { raw = '' }
    const meta = raw ? archive.sessionMeta(raw, item.dirId) : { sid: item.dirId, title: '(无标题)', created: 0 }
    const { blocks, maxSeq, lastTime } = raw ? archive.extractBlocks(raw, 0) : { blocks: [], maxSeq: 0, lastTime: '' }
    if (!raw || !blocks.length) {
      led.sessions[meta.sid] = { ...(led.sessions[meta.sid] || {}), archivedAt: nowIso, skipped: raw ? 'no-new-blocks' : 'unreadable' }
      skipped.push(meta.sid)
      continue
    }
    const day = new Date(meta.created || Date.now()).toISOString().slice(0, 10)
    const short = String(meta.sid).replace(/^session-/, '').slice(0, 8)
    const rel = `L3_RAW/${day}-${short}.md`
    const abs = path.join(P.dir, rel)
    const head = fs.existsSync(abs)
      ? ''
      : `# ${meta.title}\n\n- session: \`${meta.sid}\`\n- 创建: ${archive.fmtTs(meta.created)}\n- 来源: 历史导入\n\n`
    ensureDir(path.dirname(abs))
    fs.appendFileSync(abs, head + blocks.join('\n') + '\n', 'utf8')
    led.sessions[meta.sid] = {
      ...(led.sessions[meta.sid] || {}), lastSeq: maxSeq, lastTime, archivedAt: nowIso, file: rel, title: meta.title,
    }
    // 摘要 = 开篇主题 + 末尾数轮问答（含助手回答与结论），上限 1600 字符。
    // 只取第一句会把「后来聊了什么、最后结论是什么」全丢掉，整理时等于没导。
    const text = importDigest(meta, blocks)
    appendLine(path.join(P.buffer, 'import.jsonl'), {
      ts: nowIso, at: Date.now(), origin: 'import', sessionId: meta.sid, title: meta.title,
      dedupeKey: `import:${meta.sid}`, text, user: text,
    })
    imported.push({ sessionId: meta.sid, file: rel, title: meta.title, turns: blocks.length })
  }
  archive.saveLedger(P.dir, led)
  onboardCache.delete(P.dir + '|' + dir)
  const after = archive.scanState({ root, sessionsDir: dir })
  return {
    ok: true, sessionsDir: dir, imported: imported.length, sessions: imported, skipped: skipped.length,
    remaining: after.remaining, total: after.total, ledger: after.ledger,
  }
}

/* ---------- 一键全量微批提炼：进度落盘 + 断点续跑 ---------- */

const ONBOARD_DEFAULT_BATCH = 5
let onboardPaused = false
let onboardRunning = false

const emptyJob = () => ({
  active: false, state: 'idle', total: 0, processed: 0, distilledOps: 0,
  startedAt: null, updatedAt: null, error: null,
})

export function readOnboardJob(root, cfg = {}) {
  const P = p(root, cfg)
  try {
    const o = JSON.parse(readIf(path.join(P.dir, '.onboard-job.json')) || 'null')
    if (o && typeof o === 'object') return { ...emptyJob(), ...o }
  } catch { /* 损坏按 idle 处理 */ }
  return emptyJob()
}

function writeOnboardJob(root, cfg, patch) {
  const P = p(root, cfg)
  const next = { ...readOnboardJob(root, cfg), ...patch, updatedAt: new Date().toISOString() }
  writeAtomic(path.join(P.dir, '.onboard-job.json'), JSON.stringify(next, null, 2))
  return next
}

function hasApiKey(cfg = {}) {
  if (cfg && cfg.apiKey) return true
  try { return Boolean(resolveApiKey(cfg)) } catch { return false }
}

function importLeft(root, cfg) {
  const P = p(root, cfg)
  const f = path.join(P.buffer, 'import.jsonl')
  try { return readJsonl(f).length } catch { return 0 }
}

/**
 * 后台微批提炼：每批最多 batchSize 个会话，importBatch 后立刻 dreamRun 落盘。
 * 每批独占 .auto-dream.lock（与无感整理共用）；批间检查暂停标记，状态写 .onboard-job.json。
 */
async function runOnboardLoop(root, cfg = {}, { sessionsDir, batchSize = ONBOARD_DEFAULT_BATCH, maxBatches = 0 } = {}) {
  onboardRunning = true
  onboardPaused = false
  const P = p(root, cfg)
  const dir = sessionsDir ? path.resolve(sessionsDir) : sessionsRoot(cfg)
  const dreamCfg = { ...cfg, autoApply: true }
  let batches = 0
  try {
    for (;;) {
      if (onboardPaused) { writeOnboardJob(root, cfg, { active: false, state: 'paused' }); return }
      if (maxBatches && batches >= maxBatches) return // 仅测试用：模拟进程中断，保持 running 现场
      let release = null
      try {
        release = await acquireLockAsync(path.join(P.dir, '.auto-dream.lock'))
      } catch (err) {
        writeOnboardJob(root, cfg, { active: false, state: 'error', error: '另一个整理任务正在运行，已安全停止' })
        return
      }
      if (!release) { writeOnboardJob(root, cfg, { active: false, state: 'paused' }); return }
      try {
        let leftover = importLeft(root, cfg)
        if (leftover > 0) {
          const r = await dreamRun({ root, cfg: dreamCfg, ...(cfg && cfg.llm ? { llm: cfg.llm } : {}) })
          const ops = (r && r.ops) || []
          leftover = 0
          writeOnboardJob(root, cfg, {
            active: true, state: 'running',
            distilledOps: Number(readOnboardJob(root, cfg).distilledOps || 0) + ops.length,
          })
        }
        const batch = importBatch(root, cfg, { sessionsDir: dir, maxSessions: batchSize })
        if (!batch.imported) {
          if (leftover === 0) {
            writeOnboardJob(root, cfg, { active: false, state: 'done', processed: Number(readOnboardJob(root, cfg).processed || 0) })
            return
          }
          continue
        }
        const r = await dreamRun({ root, cfg: dreamCfg, ...(cfg && cfg.llm ? { llm: cfg.llm } : {}) })
        const ops = (r && r.ops) || []
        batches += 1
        const cur = readOnboardJob(root, cfg)
        const next = {
          processed: Number(cur.processed || 0) + batch.imported,
          distilledOps: Number(cur.distilledOps || 0) + ops.length,
        }
        // 本批落盘过程中用户点了暂停：进度照记，但状态保持 paused，绝不覆盖成 running。
        if (onboardPaused) { writeOnboardJob(root, cfg, { ...next, active: false, state: 'paused' }); return }
        writeOnboardJob(root, cfg, { active: true, state: 'running', ...next })
      } finally {
        try { release() } catch { /* already gone */ }
      }
    }
  } catch (err) {
    writeOnboardJob(root, cfg, { active: false, state: 'error', error: String((err && err.message) || err) })
  } finally {
    onboardRunning = false
  }
}

/**
 * 异步启动一键提炼：立即返回 job 快照，循环在后台跑。
 * 前置必须能拿到 LLM 凭据，否则直接拒绝——绝不空跑生成一堆垃圾提案。
 */
export function startOnboardJob(root, cfg = {}, { sessionsDir, batchSize = ONBOARD_DEFAULT_BATCH, maxBatches = 0, resume = false } = {}) {
  if (process.env.DSH_MEMORY_LAYERS_CHILD === '1') return { ok: true, skipped: 'child', job: readOnboardJob(root, cfg) }
  if (!hasApiKey(cfg)) {
    return {
      ok: false,
      error: '没有可用的 LLM 凭据：请先配置 DEEPSEEK_API_KEY 或 ~/.dsh/.credentials.yaml，再一键提炼历史',
      job: readOnboardJob(root, cfg),
    }
  }
  if (onboardRunning) return { ok: false, error: '已有提炼任务在运行', job: readOnboardJob(root, cfg) }
  ensureMemoryInit(root, cfg)
  const dir = sessionsDir ? path.resolve(sessionsDir) : sessionsRoot(cfg)
  // 用调用方实际传入的 sessionsDir 统计，而不是 scanOnboarding 默认目录（自定义目录时总数会算错）。
  const scan = archive.scanState({ root, sessionsDir: dir })
  const prev = readOnboardJob(root, cfg)
  // 暂停/报错/崩溃后续跑：只要已有进度就接着累加，绝不把 processed / distilledOps / startedAt 清零。
  const resumable = prev.state === 'running' || prev.state === 'paused' || prev.state === 'error'
  const keep = resumable && Number(prev.processed) > 0
  const total = Number(scan.total) || Number(prev.total) || 0
  onboardPaused = false
  const job = writeOnboardJob(root, cfg, {
    active: true, state: 'running', total, processed: keep ? Number(prev.processed) : 0,
    distilledOps: keep ? Number(prev.distilledOps || 0) : 0,
    startedAt: keep && prev.startedAt ? prev.startedAt : new Date().toISOString(), error: null,
  })
  const promise = runOnboardLoop(root, cfg, { sessionsDir: dir, batchSize, maxBatches })
  return { ok: true, job, promise }
}

export function pauseOnboardJob(root, cfg = {}) {
  onboardPaused = true
  return writeOnboardJob(root, cfg, { active: false, state: 'paused' })
}

/**
 * 重启无感续跑：上次是 running 且锁空闲时，后台静默接着跑剩余批次。
 * paused / error / done 一律不自动恢复，交给面板按钮。
 */
export function resumeOnboardIfNeeded(root, cfg = {}) {
  if (process.env.DSH_MEMORY_LAYERS_CHILD === '1') return { ok: true, skipped: 'child' }
  const job = readOnboardJob(root, cfg)
  if (!job.active || job.state !== 'running') return { ok: true, skipped: 'not-running', job }
  if (onboardRunning) return { ok: true, skipped: 'already-running', job }
  const P = p(root, cfg)
  const lock = path.join(P.dir, '.auto-dream.lock')
  if (fs.existsSync(lock)) {
    const holder = readLockHolder(lock)
    if (holder && Date.now() - Number(holder.at) < AUTO_DREAM_LOCK_STALE_MS) return { ok: true, skipped: 'locked', job }
  }
  return startOnboardJob(root, cfg, { resume: true })
}
