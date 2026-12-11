// 会话原文归档：把 ~/.dsh/sessions 的 .zstd 解成可读 Markdown 落进 L3_RAW/
// 这是 memory/ 这套系统里 conv_export.py 的等价物，零依赖（node:zlib 自带 zstd）
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

export const TOOL_ARG_CAP = 160
const RE_SYS = /<system-reminder>[\s\S]*?<\/system-reminder>/g

/** 去掉注入的系统提醒块，压掉多余空行 */
export function cleanUserText(t) {
  return String(t || '')
    .replace(RE_SYS, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function fmtTs(ms) {
  const d = new Date(Number(ms) || 0)
  const p = (n) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  )
}

export const ZSTD_MAGIC = 0xfd2fb528

/**
 * 扫出所有完整的 zstd 帧边界。
 * DSH 的会话日志是「一个事件一批、压一帧、追加」，文件里有几十上百帧，
 * node 的 zstdDecompressSync 只解第一帧，所以必须先切帧再逐个解。
 * 逻辑照抄 dsh-session-persistence-jsonl/lib/index.js 的 scanZstdFrames()。
 */
export function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) break
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) break
    offset += 4
    if (offset === buffer.length) break
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 24) !== 0) break
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 32) !== 0
    const checksum = (descriptor & 4) !== 0
    const dictionaryFlag = descriptor & 3
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) break
    offset += remainingHeaderBytes

    let complete = true
    for (;;) {
      if (buffer.length - offset < 3) {
        complete = false
        break
      }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 3
      const blockSize = blockHeader >>> 3
      if (blockType === 3) {
        complete = false
        break
      }
      const payloadBytes = blockType === 1 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) {
        complete = false
        break
      }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (!complete) break
    if (checksum) {
      if (buffer.length - offset < 4) break
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return frames
}

/** 读一个会话文件：.zstd 按帧逐段解压再拼接 */
export function readSessionRaw(file) {
  const buf = fs.readFileSync(file)
  if (!file.endsWith('.zstd')) return buf.toString('utf8')
  const frames = scanZstdFrames(buf)
  if (!frames.length) return ''
  const parts = []
  for (const f of frames) {
    try {
      parts.push(zlib.zstdDecompressSync(buf.subarray(f.start, f.end)))
    } catch {
      // 单帧损坏不该毁掉整份档案，跳过继续
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

/** 标题、sessionId、创建时间 */
export function sessionMeta(raw, fallbackId) {
  let title = ''
  let sid = fallbackId
  let created = 0
  for (const ln of raw.split('\n')) {
    if (ln.includes('"session/title"')) {
      try {
        const d = JSON.parse(ln).data || {}
        title = String(d.title || '').trim()
      } catch {}
    } else if (ln.startsWith('{"type":"session"')) {
      try {
        const d = JSON.parse(ln)
        sid = d.id || sid
        created = Number(d.createdAt) || 0
      } catch {}
    }
  }
  return { title: title || '(无标题)', sid, created }
}

/**
 * 抽出 seq > afterSeq 的对话块。
 * 只保留 user/message 与 assistant/message 的 text；
 * tool-call 压成一行标记；推理过程（reasoning）天然不在 text 里，不会进来。
 */
export function extractBlocks(raw, afterSeq = 0) {
  const blocks = []
  let maxSeq = afterSeq
  let lastTime = ''
  for (const ln of raw.split('\n')) {
    if (!ln.includes('"user/message"') && !ln.includes('"assistant/message"')) continue
    let r
    try {
      r = JSON.parse(ln)
    } catch {
      continue
    }
    const ty = r.type
    if (ty !== 'user/message' && ty !== 'assistant/message') continue
    const seq = Number(r.seq) || 0
    if (seq <= afterSeq) continue
    const t = Number(r.time) || 0
    const d = r.data || {}
    if (ty === 'user/message') {
      // source.kind 不是 user 的都是 DSH 注入的上下文（runtime-context / time-context /
      // agent-instructions / skill-catalog ...），不是人说的话，一律不进档案
      const kind = d.source && d.source.kind
      if (kind && kind !== 'user') continue
      const parts = (d.content || [])
        .filter((c) => c.type === 'text')
        .map((c) => cleanUserText(c.text))
        .filter(Boolean)
      if (!parts.length) continue
      blocks.push(`### 用户 · ${fmtTs(t)}\n\n${parts.join('\n\n')}\n`)
    } else {
      const msg = d.message || {}
      const chunks = []
      for (const c of msg.content || []) {
        if (c.type === 'text') {
          const x = String(c.text || '').trim()
          if (x) chunks.push(x)
        } else if (c.type === 'tool-call') {
          let a = String(c.arguments ?? '').replace(/\n/g, ' ')
          if (a.length > TOOL_ARG_CAP) a = a.slice(0, TOOL_ARG_CAP) + '…'
          chunks.push(`> 工具 ${c.name || '?'} · ${a}`)
        }
      }
      if (!chunks.length) continue
      blocks.push(`### 我 · ${fmtTs(t)}\n\n${chunks.join('\n\n')}\n`)
    }
    if (seq > maxSeq) maxSeq = seq
    lastTime = fmtTs(t)
  }
  return { blocks, maxSeq, lastTime }
}

/** 台账：memory/.ledger.json，记每个会话已归档到哪个 seq、是否已提炼 */
export const LEDGER_NAME = '.ledger.json'

export function loadLedger(memDir) {
  const f = path.join(memDir, LEDGER_NAME)
  try {
    const d = JSON.parse(fs.readFileSync(f, 'utf8'))
    return { sessions: d.sessions || {} }
  } catch {
    return { sessions: {} }
  }
}

export function saveLedger(memDir, led) {
  fs.writeFileSync(path.join(memDir, LEDGER_NAME), JSON.stringify(led, null, 2), 'utf8')
}

/**
 * 增量归档：只把 seq > 台账记录的部分追加进 L3_RAW/<日期>-<短id>.md。
 * 返回 { files: [...新增/更新的], skipped, total }
 */
export function archiveSessions({ root, sessionsDir, maxSessions = 200, all: allWorkspaces = false }) {
  // 方案 A：默认只扫当前工作区。跨工作区必须显式 all:true——
  // 否则别人的项目对话会被导进这个工作区的 L3_RAW。
  let own = null
  if (!allWorkspaces) {
    own = workspaceSessionsDir(sessionsDir, root)
    if (!own) return { files: [], skipped: 0, total: 0, ledger: 0, remaining: 0, scope: 'workspace', found: false }
  }
  const memDir = path.join(root, 'memory')
  const rawDir = path.join(memDir, 'L3_RAW')
  fs.mkdirSync(rawDir, { recursive: true })
  const led = loadLedger(memDir)
  const all = listSessionFiles(sessionsDir, own) // 已按 mtime 倒序
  const changed = []
  const nowIso = new Date().toISOString()
  let skipped = 0
  let processed = 0

  for (const item of all) {
    if (processed >= maxSessions) break
    const prev0 = led.sessions[item.dirId] || {}
    // 处理过、文件也没再长 → 跳过，不读盘。这是「全量扫描」能推进的关键：
    // 否则每次都被同一批最新会话占满名额，老会话永远排不上（旧版真 bug）。
    if (prev0.archivedAt && item.mtime && item.mtime <= Date.parse(prev0.archivedAt)) {
      skipped++
      continue
    }
    processed++
    let raw
    try {
      raw = readSessionRaw(item.file)
    } catch {
      skipped++
      led.sessions[item.dirId] = { ...prev0, archivedAt: nowIso, skipped: 'unreadable' }
      continue
    }
    if (!raw.includes('"user/message"')) {
      skipped++ // 没有真人发言的会话不归档
      led.sessions[item.dirId] = { ...prev0, archivedAt: nowIso, skipped: 'no-user-message' }
      continue
    }
    const meta = sessionMeta(raw, item.dirId)
    const prev = led.sessions[meta.sid] || prev0
    const afterSeq = Number(prev.lastSeq) || 0
    const { blocks, maxSeq, lastTime } = extractBlocks(raw, afterSeq)
    if (!blocks.length) {
      skipped++
      led.sessions[meta.sid] = { ...prev, lastSeq: maxSeq, lastTime, archivedAt: nowIso, skipped: 'no-new-blocks' }
      continue
    }
    const day = new Date(meta.created || Date.now()).toISOString().slice(0, 10)
    const short = String(meta.sid).replace(/^session-/, '').slice(0, 8)
    const rel = `L3_RAW/${day}-${short}.md`
    const abs = path.join(memDir, rel)
    const isNew = !fs.existsSync(abs)
    const head = isNew
      ? `# ${meta.title}\n\n- session: \`${meta.sid}\`\n- 创建: ${fmtTs(meta.created)}\n- 来源: ${item.workspace}\n\n`
      : ''
    fs.appendFileSync(abs, head + blocks.join('\n') + '\n', 'utf8')
    led.sessions[meta.sid] = {
      ...prev,
      lastSeq: maxSeq,
      lastTime,
      archivedAt: nowIso,
      file: rel,
      title: meta.title,
    }
    changed.push({ sessionId: meta.sid, file: rel, blocks: blocks.length, isNew, title: meta.title })
  }
  saveLedger(memDir, led)
  // remaining：还没进过台账的会话数。0 才算「全量扫描」扫完
  const remaining = all.filter((it) => {
    const e = led.sessions[it.dirId]
    return !(e && e.archivedAt)
  }).length
  return { files: changed, skipped, total: all.length, ledger: Object.keys(led.sessions).length, remaining, scope: allWorkspaces ? 'all' : 'workspace', found: true }
}

/** 只数还剩多少会话没扫（读目录 + 台账，不解压，给首启引导核对用） */
export function scanState({ root, sessionsDir, all: allWorkspaces = false }) {
  const led = loadLedger(path.join(root, 'memory'))
  let own = null
  if (!allWorkspaces) {
    own = workspaceSessionsDir(sessionsDir, root)
    if (!own) return { total: 0, remaining: 0, ledger: Object.keys(led.sessions).length, scope: 'workspace', found: false }
  }
  const all = listSessionFiles(sessionsDir, own)
  const remaining = all.filter((it) => {
    const e = led.sessions[it.dirId]
    return !(e && e.archivedAt)
  }).length
  return { total: all.length, remaining, ledger: Object.keys(led.sessions).length, scope: allWorkspaces ? 'all' : 'workspace', found: true }
}

/**
 * DSH 把每个工作区编码成一个目录名：`<workspace>` -> `--<workspace>--`
 * （盘符和分隔符都换成 `-`，两头各包一对 `-`）。
 * 默认只扫当前工作区，跨工作区要显式 all:true。
 */
export function encodeWorkspace(root) {
  const norm = String(root || '').replace(/[\/]+$/, '')
  // 盘符冒号和两种斜杠都按 DSH 的规矩换成短横线
  return '--' + norm.replace(/[\\/:]/g, '-') + '--'
}

/** 找到某个工作区自己的会话目录；找不到返回 null（宁可不扫，也不误扫别人的） */
export function workspaceSessionsDir(sessionsDir, root) {
  if (!sessionsDir || !root) return null
  const want = encodeWorkspace(root)
  const direct = path.join(sessionsDir, want)
  if (fs.existsSync(direct)) return direct
  let dirs = []
  try {
    dirs = fs.readdirSync(sessionsDir, { withFileTypes: true }).filter((e) => e.isDirectory())
  } catch {
    return null
  }
  for (const d of dirs) {
    const name = String(d.name)
    if (name.replace(/^-+|-+$/g, '') === want.replace(/^-+|-+$/g, '')) return path.join(sessionsDir, name)
  }
  return null
}

/** 扫 sessions 根目录，返回所有会话文件 */
export function listSessionFiles(sessionsDir, onlyWorkspace = null) {
  const out = []
  let workspaces = []
  if (onlyWorkspace) {
    // 方案 A：只扫当前工作区时，sessionsDir 就是那个 --ws-- 目录本身
    workspaces = [{ name: path.basename(onlyWorkspace) }]
  } else {
    try {
      workspaces = fs.readdirSync(sessionsDir, { withFileTypes: true }).filter((e) => e.isDirectory())
    } catch {
      return out
    }
  }
  for (const ws of workspaces) {
    const wsDir = onlyWorkspace || path.join(sessionsDir, ws.name)
    let ids = []
    try {
      ids = fs.readdirSync(wsDir, { withFileTypes: true }).filter((e) => e.isDirectory())
    } catch {
      continue
    }
    for (const id of ids) {
      const dir = path.join(wsDir, id.name)
      let files = []
      try {
        files = fs.readdirSync(dir)
      } catch {
        continue
      }
      const f = files.find((n) => n.endsWith('.jsonl.zstd') || n.endsWith('.jsonl'))
      if (!f) continue
      const full = path.join(dir, f)
      let mtime = 0
      try {
        mtime = fs.statSync(full).mtimeMs
      } catch {}
      out.push({ file: full, dirId: id.name, workspace: ws.name, mtime })
    }
  }
  // 新的在前：这样会话数超过 maxSessions 时，先扫最近聊的，老的一次次往里推也不会被堵死
  out.sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
  return out
}
