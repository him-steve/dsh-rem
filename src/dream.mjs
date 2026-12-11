/**
 * 智能整理流水线：去噪素材 -> 只取相关的 1~3 个 L2 节 -> 一次轻量 LLM 产出 ops ->
 * 默认写提案，autoApply=true 时直接 commit（缓冲归档到 applied/）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { memPaths, readIf, writeAtomic, stamp, sha256 } from './util.mjs'
import * as triage from './triage.mjs'

export const DEFAULT_CONFIG = {
  autoApply: true,
  autoDreamThreshold: 20,
  autoDreamCooldownMs: 600000,
  model: 'deepseek-chat',
  apiBase: 'https://api.deepseek.com',
  apiKeyEnv: 'DEEPSEEK_API_KEY',
  maxSections: 3,
  sectionChars: 3000,
  materialsChars: 32000,
  timeoutMs: 60000,
}

export function loadConfig(root, cfg = {}) {
  const P = memPaths(root, cfg)
  const file = path.join(P.dir, 'config.json')
  let disk = {}
  try { disk = JSON.parse(readIf(file) || '{}') } catch { disk = {} }
  return { ...DEFAULT_CONFIG, ...disk, ...(cfg || {}) }
}

const STOP = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'token', 'memory', 'https'])

/** 中英混合的粗粒度关键词：2~4 字中文片段 + 英文字母词 */
export function keywords(text) {
  const out = new Set()
  const latin = String(text || '').toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) || []
  for (const w of latin) if (!STOP.has(w)) out.add(w)
  const cjk = String(text || '').match(/[\u4e00-\u9fa5]{2,}/g) || []
  for (const run of cjk) {
    for (let n = 2; n <= 4; n += 1) {
      for (let i = 0; i + n <= run.length; i += 1) out.add(run.slice(i, i + n))
    }
  }
  return [...out]
}

export function pickSections(materials, sections, k = 3) {
  const terms = keywords(materials).slice(0, 400)
  const scored = sections.map((s) => {
    const body = (s.title + ' ' + s.body).toLowerCase()
    let score = 0
    for (const t of terms) if (body.includes(t)) score += 1
    return { ...s, score }
  })
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
}

export function buildPrompt(materials, picked, cfg, allSections = []) {
  const schema = {
    ops: [{
      kind: 'add|replace|merge|archive',
      section: '现有 ## 标题（add 可新建）',
      text: 'add/replace/merge 的新结论（单行，精炼）',
      oldAnchor: 'replace/archive：要覆盖或移除的旧条目原文片段（必须唯一）',
      oldAnchors: 'merge：要合并的 2 条以上旧条目片段',
    }],
  }
  const system = [
    '你是长期记忆整理器。只输出一个 JSON 对象，不要解释、不要 Markdown 代码块。',
    '格式：{"ops":[...]}，ops 只能是 add/replace/merge/archive 四种。',
    '规则：',
    '- 瞬时运行态不等于配置作废：进程未运行、端口未监听、网络临时超时，禁止据此把长期配置（代理端口/设备 IP/脚本路径）replace 或 archive；',
    '- 写进 L2 的条目必须保留原始精确值：命令、端口、路径、版本号、[来源] 一律照抄，禁止 AI 抽象改写或概括成模糊说法；',
    '- 只有明确永久替代证据（如服务已 disabled 且迁往新方案）才允许 replace，且旧条目必须进 L3；',
    '- 已有旧事实被新事实推翻时用 replace（oldAnchor 必须能在该节唯一匹配）；',
    '- 多条零散重复时用 merge；已完结/失效的用 archive（移入 L3）；',
    '- 只有确实没有对应主题节时才用 add 新建，绝不把内容堆进「自动整理」垃圾桶节；',
    '- 禁止把临时核查/审阅文件名、单次对话的字节数/代码块数统计、或瞬时 git commit hash 记入长期知识 L2（这些是过程数据，不是长期知识）；',
    '- 单条结论不超过 80 字，能合并就合并，宁少勿多；没有值得写的就输出 {"ops":[]}。',
    '可用节如下，section 必须原样使用标题：',
    picked.map((s) => '## ' + s.title).join('\n'),
    '全部已有节标题（只列标题，正文只给上面命中的节；新建节前先对照此清单，避免重复建节）：',
    allSections.length ? allSections.map((t) => '## ' + t).join('\n') : '(无)',
    'JSON schema 示例：' + JSON.stringify(schema),
  ].join('\n')
  const user = [
    '待整理素材（手动结论优先，自动轮次是对话摘要）：',
    materials.slice(0, cfg.materialsChars),
    '',
    '相关节原文：',
    ...picked.map((s) => `## ${s.title}\n${s.body.slice(0, cfg.sectionChars)}`),
  ].join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

export function parseOps(text) {
  const raw = String(text || '').replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('LLM 输出里没有 JSON')
  const obj = JSON.parse(raw.slice(start, end + 1))
  const ops = Array.isArray(obj.ops) ? obj.ops : []
  const kinds = new Set(['add', 'replace', 'merge', 'archive'])
  for (const op of ops) {
    if (!op || !kinds.has(String(op.kind))) throw new Error('非法 op: ' + JSON.stringify(op))
    if (!op.section) throw new Error('op 缺 section: ' + JSON.stringify(op))
    if ((op.kind === 'replace' || op.kind === 'archive') && !op.oldAnchor) throw new Error(op.kind + ' 缺 oldAnchor')
    if (op.kind === 'merge' && (!Array.isArray(op.oldAnchors) || op.oldAnchors.length < 2)) throw new Error('merge 缺 oldAnchors')
    const body = op.text || op.newText
    if ((op.kind === 'add' && !op.text) || ((op.kind === 'replace' || op.kind === 'merge') && !body)) throw new Error(op.kind + ' 缺 text/newText')
  }
  return ops
}

/** 给每条 op 附上它在旧 L2 里命中的原文行，供面板「战报」展示红删绿增。 */
export function oldLinesFor(l2text, op) {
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

/** 凭据来源：进程环境变量优先；否则读 DSH 的 ~/.dsh/.credentials.yaml（与 CLI 同一信任边界，不落日志） */
export function resolveApiKey(cfg = {}, env = process.env) {
  const name = (cfg && cfg.apiKeyEnv) || DEFAULT_CONFIG.apiKeyEnv
  const inline = env[name]
  if (inline) return { key: inline, source: 'env' }
  const candidates = []
  if (env.DSH_HOME) candidates.push(path.join(env.DSH_HOME, '.credentials.yaml'))
  candidates.push(path.join(env.USERPROFILE || env.HOME || os.homedir(), '.dsh', '.credentials.yaml'))
  if (env.USERPROFILE) candidates.push(path.join(env.USERPROFILE, '.dsh', '.credentials.yaml'))
  try {
    const file = candidates.find((f) => f && fs.existsSync(f))
    if (!file) return null
    const text = fs.readFileSync(file, 'utf8')
    const lines = text.split(String.fromCharCode(10)).map((l) => l.replace(String.fromCharCode(13), ''))
    const line = lines.find((l) => l.trim().startsWith(name + ':'))
    if (line) {
      const v = line.slice(line.indexOf(':') + 1).trim().replace(/^["']|["']$/g, '')
      if (v) return { key: v, source: 'credentials.yaml' }
    }
  } catch { /* 没有凭据文件就按缺失处理 */ }
  return null
}

export async function callLlm(messages, cfg) {
  const found = (cfg && cfg.apiKey) ? { key: cfg.apiKey, source: 'cfg' } : resolveApiKey(cfg)
  if (!found) throw new Error(`缺 API key：环境变量 ${(cfg && cfg.apiKeyEnv) || DEFAULT_CONFIG.apiKeyEnv} 或 ~/.dsh/.credentials.yaml`)
  const key = found.key
  const base = String(cfg.apiBase).replace(/\/+$/, '')
  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ model: cfg.model, messages, temperature: 0.2, response_format: { type: 'json_object' } }),
    signal: AbortSignal.timeout(Number(cfg && cfg.timeoutMs) || 60000),
  })
  const body = await res.text()
  if (!res.ok) throw new Error(`LLM ${res.status}: ${body.slice(0, 300)}`)
  const data = JSON.parse(body)
  return data?.choices?.[0]?.message?.content || ''
}

export async function dream({ root, cfg = {}, llm = callLlm, force = false } = {}) {
  const P = memPaths(root, cfg)
  const c = loadConfig(root, cfg)
  const autoApply = force || c.autoApply === true
  const p = triage.prep(root, cfg)
  const empty = p.counts.manual === 0 && p.counts.auto === 0 && p.counts.legacy === 0 && p.counts.extra === 0
  if (empty) return { ok: true, ops: [], counts: p.counts, consumed: 0, note: '缓冲为空，跳过' }

  const sections = triage.l2Sections(root, cfg)
  const picked = pickSections(p.materials, sections, c.maxSections)
  const messages = buildPrompt(p.materials, picked.length ? picked : sections.slice(0, 1), c, sections.map((s) => s.title))
  const text = await llm(messages, c)
  const ops = parseOps(text)
  // 战报用的「红删」原文：在落盘前按旧 L2 计算，避免 commit 后锚点已消失。
  const oldL2 = readIf(P.l2) || ''
  const opsOut = ops.map((op) => ({ ...op, oldLines: oldLinesFor(oldL2, op) }))
  const consumed = p.counts.manual + p.counts.auto

  const s = stamp()
  fs.mkdirSync(P.proposals, { recursive: true })
  const jsonFile = path.join(P.proposals, s + '.json')
  const mdFile = path.join(P.proposals, s + '.md')
  const head = [
    '# 记忆整理提案（智能 ops）',
    '',
    `- 时间：${new Date().toISOString()}`,
    `- digest：\`${p.digest}\``,
    `- 素材：${JSON.stringify(p.counts)}`,
    `- 命中节：${picked.map((x) => x.title).join('、') || '(无)'}`,
    `- autoApply：${autoApply}`,
    '',
    '```json',
    JSON.stringify({ ops }, null, 2),
    '```',
    '',
  ].join('\n')
  writeAtomic(jsonFile, JSON.stringify({ stamp: s, digest: p.digest, ops: opsOut, picked: picked.map((x) => x.title), counts: p.counts, consumed }, null, 2))
  writeAtomic(mdFile, head)

  let committed = null
  // autoApply 为真时，即使 LLM 合法返回 ops: [] 也必须消费缓冲：否则同一批闲聊素材
  // 会一直留在缓冲里反复触发 LLM（空转循环）。commit 在空 ops 时不改 L2/L3，只归档缓冲。
  if (autoApply) {
    committed = triage.commit({ root, cfg, digest: p.digest, ops })
    writeAtomic(path.join(P.dir, '.last-dream'), JSON.stringify({
      at: new Date().toISOString(), stamp: path.basename(committed.backup), mode: 'dream-run', ops: ops.length, applied: committed.applied.length,
      archived: committed.archived.length, backup: committed.backup,
    }))
  }
  return { ok: true, stamp: s, digest: p.digest, ops: opsOut, picked: picked.map((x) => x.title), proposal: mdFile, counts: p.counts, consumed, committed }
}

export { memPaths, sha256 }
