/**
 * Event → text extraction for the auto_turn buffer.
 * Two independent filters:
 *   1. provenance: only `source.kind === 'user'` user messages (drops plugin/system injection)
 *   2. content: strip internal wiring blocks (<system-reminder>, <context>, …)
 */

const BLOCK_TAGS = [
  'system-reminder',
  'context',
  'available_skills',
  'skill_content',
  'local-command-caveat',
  'command-name',
  'command-args',
]

const SECRET_PATTERNS = [
  [/sk-[A-Za-z0-9_-]{12,}/g, 'sk-***'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, 'gh-***'],
  [/(Bearer)\s+[A-Za-z0-9._~+/=-]{10,}/gi, '$1 ***'],
  [/((?:password|passwd|token|secret|api[_-]?key|apikey)\s*[:=]\s*)(\S{4,})/gi, '$1***'],
  [/[A-Za-z0-9+/=]{48,}/g, '***'],
]

export function textParts(content) {
  if (typeof content === 'string') return content ? [content] : []
  if (!Array.isArray(content)) return []
  return content
    .filter((p) => p && p.type === 'text' && typeof p.text === 'string' && p.text.trim())
    .map((p) => p.text)
}

export function stripInternal(text) {
  let out = String(text ?? '')
  for (const tag of BLOCK_TAGS) {
    out = out.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, 'gi'), '')
    out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*$`, 'i'), '')
    out = out.replace(new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi'), '')
  }
  // A message that is only an internal tag (already stripped) collapses to ''.
  return out.trim()
}

export function payloadOf(event) {
  const d = event?.data ?? {}
  return d.message ?? d
}

export function userText(event) {
  const d = event?.data ?? {}
  const msg = payloadOf(event)
  const source = d.source ?? msg.source ?? {}
  if (source.kind !== 'user') return ''
  return stripInternal(textParts(msg.content).join('\n'))
}

export function assistantText(event) {
  const msg = payloadOf(event)
  if (msg.role && msg.role !== 'assistant') return ''
  return stripInternal(textParts(msg.content).join('\n'))
}

export function redact(text) {
  let out = String(text ?? '')
  for (const [re, sub] of SECRET_PATTERNS) out = out.replace(re, sub)
  return out
}

/**
 * Collapse only LONG noise fenced blocks, then hard-truncate.
 * Short commands/config/paths are kept verbatim (原意保真).
 */
export const CODE_FOLD_CHARS = 600
export const CODE_FOLD_LINES = 15

export function truncate(text, max) {
  let out = String(text ?? '').replace(/```[\s\S]*?```/g, (m) => {
    const lines = m.split('\n').length
    if (m.length <= CODE_FOLD_CHARS && lines <= CODE_FOLD_LINES) return m
    return '```…（长代码块已折叠，' + m.length + ' 字 / ' + lines + ' 行）```'
  })
  out = out.replace(/\n{3,}/g, '\n\n').trim()
  if (out.length <= max) return out
  return out.slice(0, max - 1) + '…'
}

export function normalizeForDedupe(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
}
