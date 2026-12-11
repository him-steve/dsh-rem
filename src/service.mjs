/**
 * P4 UI 后端服务层：纯函数、与传输无关（HTTP 路由 / IPC 适配器只做薄包装）。
 * 所有写操作都走既有引擎（快照备份、1800B 闸门、ops 熔断、L3 归档）。
 */
import fs from 'node:fs'
import path from 'node:path'
import * as mem from '../core/mem.mjs'
import { memPaths, readIf, writeAtomic, ensureDir, stamp, listJsonl, readJsonl, sha256, byteLen, appendLine } from './util.mjs'
import { snapshotBackup, acquireLock } from './store.mjs'
import { commit, prep, writeProposal, loadExtraInputs } from './triage.mjs'
import { listSections, applyOps, archiveEntries } from './ops.mjs'
import { dream as dreamRun, resolveApiKey } from './dream.mjs'

export const L1_LIMIT = 1800
const PREVIEW = 400

function p(root, cfg) { return memPaths(root, cfg) }

function listDirs(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() } catch { return [] }
}

export function panelStatus(root, cfg = {}) {
  const P = p(root, cfg)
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
