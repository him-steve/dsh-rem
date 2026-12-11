/**
 * dsh-memory-layers — P1 core.
 *
 *  4 model tools : memory_recall / memory_append / memory_status / memory_triage
 *  /memory cmd   : status | recall <q> | dream | backup
 *  guard         : blocks direct model writes to L1
 *  agent/created : per-root L1 system-prompt section + per-session turn collector
 *
 * No `@deepseek-ai/*` imports: plugins symlinked from the workspace cannot resolve
 * the app's internal packages, and `ctx.tools.register()` accepts plain objects.
 */
import fs from 'node:fs'
import path from 'node:path'
import * as mem from './core/mem.mjs'
import { memPaths, readIf, sidFile, appendLine, stamp, mergePluginConfig } from './src/util.mjs'
import { snapshotBackup } from './src/store.mjs'
import { createCollector } from './src/collector.mjs'
import { layerStatus, layerRecall, layerAppend, isL1Write, triage } from './src/api.mjs'
import * as service from './src/service.mjs'
import { createMemoryHandler } from './src/http.mjs'

export const name = 'memory-layers'
export const inject = ['tools', 'systemPrompt', 'subagents', 'commands', 'agents']

let CFG = { dir: 'memory' }
let LAST_CWD = null
const L1_LIMIT = 1800

function cwdOf(exec) {
  try { return exec?.agent?.session?.header?.cwd || null } catch { return null }
}

function rootOf(args, exec) {
  if (typeof args?.root === 'string' && args.root.trim()) return path.resolve(args.root.trim())
  const cwd = cwdOf(exec)
  return cwd ? path.resolve(cwd) : null
}

/** 幂等补骨架：首次装插件、首次工具调用、首次面板 status 都会走到这里。 */
function warm(root) {
  try { service.ensureMemoryInit(root, CFG) } catch { /* skeleton best-effort */ }
  // 上次「一键提炼」被关窗口/崩溃打断：挂载时静默续跑（锁忙时自动跳过）。
  try { service.resumeOnboardIfNeeded(root, CFG) } catch { /* resume best-effort */ }
}

const defineTool = (definition) => ({
  output: {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  },
  ...definition,
})

const recallTool = defineTool({
  name: 'memory_recall',
  description: '从记忆里查相关内容。默认 scope="hot"：查 L2/L3 的索引与节 + 当前会话缓冲；scope="raw" 才检索 L3_RAW 原文（限 2.5KB，带 file:line）。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '关键词，可多个用空格分隔' },
      scope: { type: 'string', enum: ['hot', 'raw'], description: 'hot=默认热记忆；raw=只在需要翻历史原文时用' },
      limit: { type: 'number', description: '最多返回多少段，默认 40' },
    },
    required: ['query'],
  },
  async execute(args, exec) {
    const root = rootOf(args, exec)
    if (!root) return '无法确定工作区：请在参数里显式传 root（绝对路径）。'
    warm(root)
    const result = layerRecall({ root, cfg: CFG, query: String(args.query || ''), scope: args.scope === 'raw' ? 'raw' : 'hot', limit: Number(args.limit) || 40 })
    return JSON.stringify(result, null, 2)
  },
})

const appendTool = defineTool({
  name: 'memory_append',
  description: '把一条已经提炼好的结论写进记忆缓冲（origin=manual）。只记长期结论，不记过程；写 L2/L3 前去重。硬准则：进程未运行、端口未监听、网络临时超时是「瞬时运行态」，禁止据此判定长期配置（代理端口/设备 IP/脚本路径）过期；只有明确永久替代证据（服务已 disabled 且迁往新方案）才可写「已废弃」。',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '一句话结论，越精炼越好' },
      tags: { type: 'array', items: { type: 'string' }, description: '可选标签' },
    },
    required: ['text'],
  },
  async execute(args, exec) {
    const root = rootOf(args, exec)
    if (!root) return '无法确定工作区：请在参数里显式传 root（绝对路径）。'
    warm(root)
    return JSON.stringify(layerAppend({ root, cfg: CFG, text: String(args.text || ''), tags: Array.isArray(args.tags) ? args.tags : [] }), null, 2)
  },
})

const statusTool = defineTool({
  name: 'memory_status',
  description: '看记忆系统状态：各层字节、L1 是否超 1800B、缓冲里手动/自动各几条、有没有待审提案。不读正文。',
  parameters: { type: 'object', properties: {} },
  async execute(_args, exec) {
    const root = rootOf({}, exec)
    if (!root) return '无法确定工作区。'
    warm(root)
    return JSON.stringify(layerStatus(root, CFG), null, 2)
  },
})

const triageTool = defineTool({
  name: 'memory_triage',
  description: '整理记忆。mode="prep" 汇总缓冲/manual/memo 并给出 digest 和素材；mode="commit" 需把 digest 原样传回：先 sha256 快照，再把淘汰条目归档进 L3，最后才更新 L2 并原子归档缓冲。硬准则：瞬时运行态（进程没开/端口没监听/临时超时）不等于配置作废，禁止据此 replace/archive 长期配置。单次让 L2 有效字节减少 >20% 且减少量 ≥1KB 会熔断拒绝（防整章误删；确需大删再传 force:true）。',
  parameters: {
    type: 'object',
    properties: {
      mode: { type: 'string', enum: ['prep', 'commit'] },
      digest: { type: 'string', description: 'commit 时必填：prep 返回的 digest' },
      l2Append: { type: 'array', items: { type: 'string' }, description: 'commit 时要写入 L2 的条目' },
      l3Append: { type: 'array', items: { type: 'string' }, description: 'commit 时要写入 L3 的条目' },
      force: { type: 'boolean', description: '仅当确知要大删时传 true，绕过 20% 体积骤降熔断' },
    },
    required: ['mode'],
  },
  async execute(args, exec) {
    const root = rootOf(args, exec)
    if (!root) return '无法确定工作区。'
    warm(root)
    if (args.mode === 'commit') {
      try {
        const result = triage.commit({ root, cfg: CFG, digest: String(args.digest || ''), l2Append: Array.isArray(args.l2Append) ? args.l2Append : [], l3Append: Array.isArray(args.l3Append) ? args.l3Append : [], force: args.force === true })
        return JSON.stringify(result, null, 2)
      } catch (err) {
        return JSON.stringify({ ok: false, error: String((err && err.message) || err) }, null, 2)
      }
    }
    const prep = triage.prep(root, CFG)
    if (prep.counts && prep.counts.manual === 0 && prep.counts.auto === 0 && prep.counts.legacy === 0 && prep.counts.extra === 0) {
      return JSON.stringify({ ...prep, note: '缓冲为空，无需整理' }, null, 2)
    }
    return JSON.stringify(prep, null, 2)
  },
})

export function apply(ctx, config) {
  // 白名单透传：dir/workspace/extraInputs/autoApply/autoDreamThreshold/
  // autoDreamCooldownMs/apiBase/model/apiKeyEnv；未知旧键（archiveEveryHours 等）忽略。
  CFG = mergePluginConfig(config, CFG)
  // ── guard: no direct model writes to L1 ──────────────────────────────
  ctx.effect(() => ctx.tools.guard((exec) => {
    const root = cwdOf(exec)
    if (!root) return undefined
    const hit = isL1Write(exec.name, exec.arguments, root, CFG)
    if (!hit) return undefined
    const name = path.basename(hit)
    if (/^L[23]_/.test(name) || /buffer/i.test(name)) {
      return `拦截：禁止直接用文件工具编辑 ${name}。请用 memory_append 记录差异，再走 memory_triage / dream 管道（带快照备份与 L3 归档）更新。`
    }
    return `拦截：${name} 只能通过 memory_triage 走整理流程，禁止模型直接覆写 L1。`
  }))

  // ── 4 tools ─────────────────────────────────────────────────────────
  for (const tool of [recallTool, appendTool, statusTool, triageTool]) {
    ctx.effect(() => ctx.tools.register(tool))
  }

  // ── /memory command ────────────────────────────────────────────────
  ctx.effect(() => ctx.commands.register({
    name: 'memory',
    description: '记忆系统：status / recall <词> / dream / backup',
    input: { hint: 'status | recall <query> | dream | backup' },
    handler: (invocation) => {
      const cwd = invocation?.agent?.session?.header?.cwd
      if (!cwd) return { kind: 'error', text: '无法确定工作区。' }
      const [sub, ...rest] = String(invocation.rawInput || '').trim().split(/\s+/)
      const query = rest.join(' ')
      try {
        if (sub === 'status') return { kind: 'success', text: JSON.stringify(layerStatus(cwd, CFG), null, 2) }
        if (sub === 'recall') return { kind: 'success', text: JSON.stringify(layerRecall({ root: cwd, cfg: CFG, query, scope: 'hot' }), null, 2) }
        if (sub === 'dream') {
          const p = triage.writeProposal(cwd, CFG)
          return { kind: 'success', text: `整理提案已生成：${p.file}` }
        }
        if (sub === 'backup') {
          const PP = memPaths(cwd, CFG)
          const r = snapshotBackup(PP.dir, PP.backups, stamp())
          return { kind: 'success', text: `快照完成：${r.dest}（${r.files} 个文件，含 MANIFEST.sha256）` }
        }
        return { kind: 'error', text: '用法：/memory status | recall <词> | dream | backup' }
      } catch (err) {
        return { kind: 'error', text: String((err && err.message) || err) }
      }
    },
  }))

  // ── per-agent wiring ────────────────────────────────────────────────
  ctx.on('agent/created', (event) => {
    const agent = (event && event.agent) ? event.agent : event
    let wired = false
    let syncRoot = () => {}
    const wire = () => {
      if (wired) return
      wired = true
      const session = agent?.session
      const cwd = session?.header?.cwd
      if (cwd) LAST_CWD = path.resolve(cwd)
      if (!cwd) return
      warm(cwd)
      const P = memPaths(cwd, CFG)
      const NL = String.fromCharCode(10, 10)
      const readL1 = () => [readIf(P.globalL1), readIf(P.l1)].filter(Boolean).join(NL)
      const sidOf = (x) => (x && x.session && x.session.id) || null
      // 影子内核：机器架构约束隐式常驻（不可见、不占用户 L1 预算）
      const KERNEL_RULES = [
        '[Memory Substrate Kernel]',
        '- 路由: L1(用户偏好) | L2(长期知识) | L3(历史归档) | L3_RAW(原文).',
        '- 护栏: 瞬时不可达≠配置失效; 淘汰旧事须先归档L3再局部改L2; 严禁整文件覆写L2; 未检出则声明未知不推测.',
      ].join('\n')
      let section = null
      const syncSection = () => {
        let text = ''
        try { text = readL1() } catch { return }
        // 影子内核：机器架构约束隐式常驻（不可见，也不写进用户 L1 文件）
        if (text) text = `${KERNEL_RULES}\n\n${text}`
        if (section !== null && section.text === text) return
        if (section && typeof section.dispose === 'function') { try { section.dispose() } catch { /* disposed */ } }
        section = { text, dispose: null }
        if (text) {
          const bytes = Buffer.byteLength(text, 'utf8')
          if (bytes > L1_LIMIT) ctx.logger?.warn?.(`memory L1+GLOBAL ${bytes}B over ${L1_LIMIT}B`)
          section.dispose = agent.ctx.systemPrompt.section({ name: 'memory-l1', order: 5, text })
        }
      }
      const isRootNow = () => { try { return ctx.subagents.rootOf(agent) === agent } catch { return false } }
      syncRoot = () => { if (isRootNow()) syncSection() }
      const sid = session?.id
      if (!sid) return
      const collector = createCollector({
        sessionId: sid,
        firstLiveSeq: Number(session?.firstLiveSeq) || 0,
        statePath: path.join(P.state, `${sidFile(sid)}.json`),
        rawFile: path.join(P.raw, `${sidFile(sid)}.md`),
        write: (record) => {
          appendLine(path.join(P.buffer, `${sidFile(sid)}.jsonl`), record)
          try { service.maybeAutoDream(cwd, CFG) } catch (err) { ctx.logger?.warn?.('memory auto-dream: ' + String((err && err.message) || err)) }
        },
      })
      agent.ctx.on('session/event', (session) => {
        try {
          const log = (session && session.log) || []
          for (const ev of log) {
            if (ev && ev.type === 'user/message') syncRoot()
            if (ev && typeof ev.seq === 'number') collector.onEvent(ev)
          }
        } catch (err) { ctx.logger?.warn?.(`memory collector: ${String((err && err.message) || err)}`) }
      })
    }
    if (agent?.session) { wire(); return }
    ctx.on('agent/pre-step', (e) => {
      const a = (e && e.agent) ? e.agent : e
      if (a === agent || (a && agent && a.id === agent.id)) { wire(); syncRoot() }
    })
  })

  // ── HTTP routes for the P4 UI (loopback host; same-origin fetch) ─────
  // 只暴露记忆系统的固定操作，不接受任意路径/任意文件读写。
  try {
    ctx.inject(['webServer'], (c) => {
      const ws = c.webServer
      if (!ws || typeof ws.register !== 'function') return
      const routeRoot = () => {
        if (CFG.workspace) return path.resolve(CFG.workspace)
        if (CFG.dir && path.isAbsolute(CFG.dir)) return path.dirname(CFG.dir)
        if (LAST_CWD) return LAST_CWD
        return process.cwd()
      }
      c.effect(() => ws.register({
        kind: 'prefix',
        path: '/memory-api',
        handler: createMemoryHandler({ root: routeRoot, cfg: CFG }),
      }))
    })
  } catch (err) {
    try { ctx.logger?.warn?.('memory http routes: ' + String((err && err.message) || err)) } catch { /* no logger */ }
  }
}
