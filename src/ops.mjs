const NL = String.fromCharCode(10)
const CR = String.fromCharCode(13)
const H2 = /^##[ 	]+(.+?)[ 	]*$/

export function splitLines(text) {
  const raw = String(text || '')
  const eol = raw.includes(CR + NL) ? CR + NL : NL
  const lines = raw.split(NL).map((line) => (line.endsWith(CR) ? line.slice(0, -1) : line))
  return { eol, lines }
}

export function listSections(text) {
  const { lines } = splitLines(text)
  const out = []
  for (let i = 0; i < lines.length; i += 1) {
    const m = H2.exec(lines[i])
    if (m) out.push({ title: m[1].trim(), start: i })
  }
  for (let k = 0; k < out.length; k += 1) out[k].end = k + 1 < out.length ? out[k + 1].start : lines.length
  return { lines, sections: out }
}

function findSection(sections, name) {
  const want = String(name || '').trim()
  if (!want) throw new Error('op 缺 section 名')
  const hits = sections.filter((s) => s.title === want)
  if (hits.length === 0) return null
  if (hits.length > 1) throw new Error(`L2 里「## ${want}」出现 ${hits.length} 次，拒绝修改`)
  return hits[0]
}

function matchLines(lines, section, anchor) {
  const a = String(anchor || '').trim()
  if (!a) throw new Error('op 缺 oldAnchor')
  const hits = []
  for (let i = section.start + 1; i < section.end; i += 1) {
    if (lines[i].includes(a)) hits.push(i)
  }
  return hits
}

function requireOne(lines, section, anchor, opName) {
  const hits = matchLines(lines, section, anchor)
  if (hits.length === 0) throw new Error(`${opName}：在「## ${section.title}」找不到锚点「${anchor}」`)
  if (hits.length > 1) throw new Error(`${opName}：「## ${section.title}」里锚点「${anchor}」命中 ${hits.length} 处，拒绝模糊修改`)
  return hits[0]
}

function asBullet(text) {
  const t = String(text || '').trim()
  if (!t) throw new Error('op 缺 text')
  return t.startsWith('- ') ? t : '- ' + t
}

/** 把行数组里 [from,to) 之间空行收一收，避免留下双空行 */
function tidy(lines) {
  const out = []
  for (const line of lines) {
    if (line === '' && out.length && out[out.length - 1] === '') continue
    out.push(line)
  }
  while (out.length && out[0] === '') out.shift()
  while (out.length && out[out.length - 1] === '') out.pop()
  return out
}

function insertAtSectionEnd(lines, section, entryLines) {
  let at = section.end
  // 插在该节最后一个非空行之后
  while (at > section.start + 1 && lines[at - 1] === '') at -= 1
  const before = lines.slice(0, at)
  const after = lines.slice(at)
  return tidy([...before, ...entryLines, '', ...after])
}

export function applyOps(text, ops) {
  if (!Array.isArray(ops) || ops.length === 0) throw new Error('ops 为空')
  const { eol } = splitLines(text)
  let state = listSections(text)
  let lines = state.lines
  const archived = []
  const applied = []

  for (const op of ops) {
    const kind = String(op && op.kind || '').toLowerCase()
    state = listSections(lines.join(NL))
    lines = state.lines.slice()
    if (kind === 'add') {
      const entry = asBullet(op.text)
      const sec = findSection(state.sections, op.section)
      if (sec) lines = insertAtSectionEnd(lines, sec, [entry])
      else lines = tidy([...lines, '', '## ' + String(op.section).trim(), entry, ''])
      applied.push({ kind, section: op.section, text: entry })
    } else if (kind === 'replace') {
      const sec = findSection(state.sections, op.section)
      if (!sec) throw new Error(`replace：L2 里没有「## ${op.section}」，不允许凭空新建`)
      const at = requireOne(lines, sec, op.oldAnchor, 'replace')
      archived.push(lines[at].replace(/^-\s*/, ''))
      lines[at] = asBullet(op.text || op.newText)
      applied.push({ kind, section: op.section, from: op.oldAnchor, text: op.text || op.newText })
    } else if (kind === 'merge') {
      const sec = findSection(state.sections, op.section)
      if (!sec) throw new Error(`merge：L2 里没有「## ${op.section}」，不允许凭空新建`)
      const anchors = Array.isArray(op.oldAnchors) ? op.oldAnchors : []
      if (anchors.length < 2) throw new Error('merge 至少需要 2 个 oldAnchors')
      const idx = anchors.map((a) => requireOne(lines, sec, a, 'merge'))
      const keep = Math.min(...idx)
      const drop = new Set(idx)
      for (const i of idx) archived.push(lines[i].replace(/^-\s*/, ''))
      const kept = []
      lines.forEach((line, i) => {
        if (i === keep) kept.push(asBullet(op.text || op.newText))
        else if (!drop.has(i)) kept.push(line)
      })
      lines = tidy(kept)
      applied.push({ kind, section: op.section, merged: anchors.length, text: op.text || op.newText })
    } else if (kind === 'archive') {
      const sec = findSection(state.sections, op.section)
      if (!sec) throw new Error(`archive：L2 里没有「## ${op.section}」`)
      const at = requireOne(lines, sec, op.oldAnchor, 'archive')
      archived.push(lines[at].replace(/^-\s*/, ''))
      lines = tidy(lines.filter((_, i) => i !== at))
      applied.push({ kind, section: op.section, from: op.oldAnchor })
    } else {
      throw new Error(`未知 op kind: ${kind}`)
    }
  }

  return { text: lines.join(eol) + eol, archived, applied }
}

/** 生成 L3 条目：带来源节名，方便回查 */
export function archiveEntries(stampStr, archived, sectionHint = '') {
  const s = String(stampStr || new Date().toISOString())
  return archived.map((x) => `[${s}]${sectionHint ? ' [' + sectionHint + ']' : ''} ${x}`)
}
