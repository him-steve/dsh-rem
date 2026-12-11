import fs from 'node:fs'
import path from 'node:path'
import { memPaths, readIf, listJsonl, readJsonl, sha256, stamp, writeAtomic, byteLen } from './util.mjs'
import { acquireLock, snapshotBackup, archiveBuffers } from './store.mjs'
import { applyOps, listSections, archiveEntries } from './ops.mjs'

/** 通用可选输入：config.json 里的 extraInputs；默认空数组，插件源码不含任何私人路径。 */
export function loadExtraInputs(root, cfg = {}) {
  const P = memPaths(root, cfg)
  let config = {}
  try { config = JSON.parse(readIf(path.join(P.dir, 'config.json')) || '{}') } catch { config = {} }
  const raw = Array.isArray(cfg.extraInputs) ? cfg.extraInputs : (Array.isArray(config.extraInputs) ? config.extraInputs : [])
  const out = []
  for (const item of raw) {
    const rel = typeof item === 'string' ? item : item && item.path
    if (!rel) continue
    const file = path.isAbsolute(rel) ? rel : path.resolve(P.dir, rel)
    const text = readIf(file)
    if (text === null) continue
    const lines = text.split(String.fromCharCode(10)).map((l) => l.trim()).filter(Boolean)
    if (lines.length) out.push({ file: rel, lines })
  }
  return out
}

export function collectMaterials(root, cfg = {}) {
  const P = memPaths(root, cfg)
  const records = []
  for (const file of listJsonl(P.buffer)) {
    for (const r of readJsonl(file)) records.push({ ...r, file: path.basename(file) })
  }
  const legacyLines = (readIf(P.legacyBuffer) || '').split(String.fromCharCode(10)).filter((l) => l.trim())
  const extras = loadExtraInputs(root, cfg)
  const manual = records.filter((r) => r.origin === 'manual')
  const auto = records.filter((r) => r.origin !== 'manual')
  return { P, manual, auto, legacyLines, extras, l0: readIf(P.l0) || '' }
}

export function prep(root, cfg = {}) {
  const m = collectMaterials(root, cfg)
  const canonical = JSON.stringify({
    manual: m.manual.map((r) => r.dedupeKey).sort(),
    auto: m.auto.map((r) => r.dedupeKey).sort(),
    legacy: m.legacyLines.map((l) => sha256(l)).sort(),
    extra: m.extras.map((x) => x.file + ':' + sha256(x.lines.join(String.fromCharCode(10)))),
  })
  const digest = sha256(canonical)
  const extraCount = m.extras.reduce((n, x) => n + x.lines.length, 0)
  const lines = [
    `手动 ${m.manual.length} 条 · 自动 ${m.auto.length} 条 · 旧缓冲 ${m.legacyLines.length} 行 · 额外输入 ${extraCount} 行`,
    '',
    ...m.manual.map((r) => `- [manual] ${r.user ?? r.text ?? ''}`),
    ...recentAuto(m.auto).map((r) => `- [auto ${String(r.sessionId || '').slice(0, 12)}${r.seq ? '#' + r.seq : ''}] ${clip(r.user ?? r.text ?? '', AUTO_FIELD_MAX)}${r.assistant ? ' | ' + clip(r.assistant, AUTO_FIELD_MAX) : ''}`),
    ...m.legacyLines.slice(0, 30).map((l) => `- [legacy] ${l}`.slice(0, 300)),
    ...m.extras.flatMap((x) => x.lines.slice(0, 30).map((l) => `- [extra:${x.file}] ${l}`.slice(0, 300))),
  ]
  return {
    ok: true,
    digest,
    counts: { manual: m.manual.length, auto: m.auto.length, legacy: m.legacyLines.length, extra: extraCount },
    materials: lines.join(String.fromCharCode(10)),
    l0: m.l0,
  }
}

export const L1_LIMIT = 1800
/** 喂给 LLM 的素材上限：最多最近 50 轮；每轮 user/assistant 各自保留到 1800 字符（不再按整行 300 截断）。 */
export const AUTO_TURNS_MAX = 50
export const AUTO_FIELD_MAX = 1800

function clip(s, n) {
  const t = String(s ?? '')
  return t.length > n ? t.slice(0, n) + '…' : t
}

function recentAuto(auto) {
  const list = [...auto].sort((a, b) => {
    const ta = String(a.ts || '')
    const tb = String(b.ts || '')
    if (ta !== tb) return ta < tb ? -1 : 1
    return Number(a.seq || 0) - Number(b.seq || 0)
  })
  return list.slice(-AUTO_TURNS_MAX)
}

/** 把整理结论追加到 L2 的「## 自动整理」节：无则新建，有则并入，绝不依赖固定节标题白名单。 */
export function appendToAutoSection(text, bullets) {
  const NL = String.fromCharCode(10)
  const TAB = String.fromCharCode(9)
  const block = bullets.map((x) => '- ' + x).join(NL)
  const re = new RegExp('^##[' + TAB + ' ]*自动整理[^' + NL + ']*' + NL, 'm')
  const m = re.exec(text)
  if (!m) return text.trimEnd() + NL + NL + '## 自动整理' + NL + block + NL
  const startAt = m.index + m[0].length
  const rest = text.slice(startAt)
  const nextH = new RegExp('^##[' + TAB + ' ]', 'm').exec(rest)
  const at = nextH ? startAt + nextH.index : text.length
  const head = text.slice(0, at).trimEnd()
  const tail = text.slice(at).trimEnd()
  return head + NL + block + NL + (tail ? NL + tail : '') + NL
}

export function l2Sections(root, cfg = {}) {
  const P = memPaths(root, cfg)
  const text = readIf(P.l2) || ''
  const { lines, sections } = listSections(text)
  return sections.map((s) => ({
    title: s.title,
    body: lines.slice(s.start + 1, s.end).join(String.fromCharCode(10)).trim(),
  }))
}

function effectiveBytes(text) {
  return byteLen(String(text || '').replace(/<!--[\s\S]*?-->/g, '').trim())
}

export function commit({ root, cfg = {}, digest = '', l2Append = [], l3Append = [], ops = [], force = false } = {}) {
  const P = memPaths(root, cfg)
  const l1Bytes = byteLen(readIf(P.l1) || '') + byteLen(readIf(P.globalL1) || '')
  if (l1Bytes > L1_LIMIT) {
    throw new Error(`L1+GLOBAL ${l1Bytes}B 超 ${L1_LIMIT}B 预算：请先把低频条目下沉到 L2（人工编辑或整理提案），不要截断。`)
  }
  const release = acquireLock(P.lock)
  try {
    const p = prep(root, cfg)
    if (!digest || digest !== p.digest) {
      throw new Error('digest 不匹配：整理期间缓冲有新变化，请重新 memory_triage(mode="prep")')
    }
    const s = stamp()
    const oldL2 = readIf(P.l2) || '# L2' + String.fromCharCode(10)
    let newL2 = oldL2
    const l3 = [...l3Append]
    let applied = []
    if (Array.isArray(ops) && ops.length) {
      const r = applyOps(newL2, ops)
      newL2 = r.text
      applied = r.applied
      l3.push(...archiveEntries(s, r.archived))
    }
    if (l2Append.length) newL2 = appendToAutoSection(newL2, l2Append)
    if (newL2 !== oldL2 && !force) {
      const before = effectiveBytes(oldL2)
      const after = effectiveBytes(newL2)
      if (before > 0 && after < before * 0.8 && before - after >= 1024) {
        throw new Error(`熔断：本次整理使 L2 有效字节 ${before} → ${after}（-${Math.round((1 - after / before) * 100)}%，超过 20%）。已拒绝落盘，L2 原封未动；确需大删请显式传 force:true。`)
      }
    }
    // ops 合法性、锚点与体积熔断全部通过后才落快照：无效整理不产生废快照。
    const backup = snapshotBackup(P.dir, P.backups, s)
    // 先 L3：淘汰条目必须先成功进档，才允许改 L2。
    if (l3.length) {
      const cur = readIf(P.l3) || '# L3\n'
      writeAtomic(P.l3, cur.trimEnd() + `\n\n## 自动整理 ${s}\n` + l3.map((x) => `- ${x}`).join('\n') + '\n')
    }
    if (newL2 !== oldL2) writeAtomic(P.l2, newL2)
    const archived = archiveBuffers(P.dir, P.applied, s)
    const archivedExtras = []
    for (const x of loadExtraInputs(root, cfg)) {
      const f = path.isAbsolute(x.file) ? x.file : path.resolve(P.dir, x.file)
      if (!fs.existsSync(f)) continue
      const dest = path.join(P.applied, s, path.basename(f))
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(f, dest)
      fs.writeFileSync(f, '')
      archivedExtras.push(x.file)
    }
    writeAtomic(path.join(P.dir, '.last-dream'), JSON.stringify({
      at: new Date().toISOString(), stamp: backup.stamp, l2: l2Append.length, l3: l3.length, ops: applied.length, archived: archived.moved.length,
    }))
    return { ok: true, stamp: s, archived: archived.moved, truncated: archivedExtras, archivedExtras, backup: backup.dest, l2: l2Append.length, l3: l3.length, applied }
  } finally {
    release()
  }
}

export function writeProposal(root, cfg = {}, p = prep(root, cfg)) {
  const P = memPaths(root, cfg)
  fs.mkdirSync(P.proposals, { recursive: true })
  const file = path.join(P.proposals, `${stamp()}.md`)
  const body = [
    '# 记忆整理提案',
    '',
    `- 生成时间：${new Date().toISOString()}`,
    `- digest：\`${p.digest}\``,
    `- 计数：${JSON.stringify(p.counts)}`,
    '',
    '## 待整理素材',
    '',
    p.materials,
    '',
    '## 建议',
    '',
    '- 复核后调用 `memory_triage(mode="commit", digest="…", l2Append=[…])` 落地；或人工编辑本文件。',
    '- L1 超过 1800B 时请把低频条目下沉到 L2，不要截断。',
    '',
  ].join('\n')
  writeAtomic(file, body)
  return { ok: true, file, digest: p.digest, counts: p.counts, materials: p.materials }
}
