import fs from 'node:fs'
import path from 'node:path'
import { byteLen } from './util.mjs'
import { userText, assistantText, redact, truncate } from './filter.mjs'

export const TURN_MIN_BYTES = 30
export const USER_MAX = 300
export const ASSIST_MAX = 1200

/**
 * Merge one turn's multiple assistant texts, keeping the FINAL answer intact first.
 * Steps are taken newest-first; earlier (transitional) steps only fill leftover room.
 */
export function mergeAssistant(steps) {
  const out = []
  let used = 0
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const room = ASSIST_MAX - used
    if (room <= 0) break
    const part = truncate(String(steps[i] || '').trim(), room)
    if (!part) continue
    out.unshift(part)
    used += byteLen(part)
  }
  return out.join('\n')
}

export function makeTurnRecord({ sessionId, seq, turn, user, assistant }) {
  return {
    ts: new Date().toISOString(),
    sessionId,
    seq,
    turn,
    origin: 'auto_turn',
    dedupeKey: `${sessionId}:${seq}`,
    user: redact(truncate(user, USER_MAX)),
    assistant: redact(truncate(assistant, ASSIST_MAX)),
  }
}

/**
 * Per-agent turn collector. Emits one record per turn/end.
 * Cursor (`lastSeq`) is persisted so resume/fork never re-writes inherited events.
 * `rawFile`：同一轮过滤+脱敏后的完整 user/assistant 原文，按会话追加到 L3_RAW（只增不删，
 * 不受 300/1200 截断影响），供 recall(scope="raw") 兜底回溯。
 */
export function createCollector({ sessionId, firstLiveSeq = 0, statePath, write, rawFile = null }) {
  let lastSeq = 0
  if (statePath) {
    try { lastSeq = Number(JSON.parse(fs.readFileSync(statePath, 'utf8')).lastSeq) || 0 } catch { /* fresh */ }
  }
  let seen = lastSeq
  const floor = Math.max(Number(firstLiveSeq) || 0, lastSeq + 1)
  let turn = 0
  let users = []
  let assistants = []
  let rawUsers = []
  let rawAssistants = []
  let wrote = 0

  const flushRaw = (turnNo, at) => {
    if (!rawFile) return
    const user = rawUsers.join('\n').trim()
    const assistant = rawAssistants.join('\n').trim()
    if (!user && !assistant) return
    try {
      fs.mkdirSync(path.dirname(rawFile), { recursive: true })
      fs.appendFileSync(
        rawFile,
        `## ${at} turn=${turnNo}\n\n` +
          (user ? `### user\n${user}\n\n` : '') +
          (assistant ? `### assistant\n${assistant}\n\n` : ''),
      )
    } catch { /* best-effort：归档失败不影响缓冲主流程 */ }
  }

  const persist = () => {
    if (!statePath) return
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true })
      fs.writeFileSync(statePath, JSON.stringify({ lastSeq }))
    } catch { /* state is advisory; dedupeKey still guards */ }
  }

  const onEvent = (event) => {
    const seq = Number(event?.seq) || 0
    if (!seq || seq < floor || seq <= seen) return
    const type = event?.type || event?.kind
    const data = event?.data ?? {}
    seen = seq
    if (type === 'turn/start') {
      turn = Number(data.turn) || turn + 1
      return
    }
    if (type === 'user/message') {
      const text = userText(event)
      if (text) { users.push(text); rawUsers.push(redact(text)) }
      return
    }
    if (type === 'assistant/message') {
      const text = assistantText(event)
      if (text) { assistants.push(text); rawAssistants.push(redact(text)) }
      return
    }
    if (type === 'turn/end') {
      const record = makeTurnRecord({ sessionId, seq, turn, user: users.join('\n'), assistant: mergeAssistant(assistants) })
      flushRaw(turn, record.ts)
      users = []
      assistants = []
      rawUsers = []
      rawAssistants = []
      if (byteLen(record.user) + byteLen(record.assistant) >= TURN_MIN_BYTES) {
        write(record)
        wrote += 1
      }
      lastSeq = seq
      persist()
    }
  }

  return {
    onEvent,
    get cursor() { return lastSeq },
    get written() { return wrote },
  }
}
