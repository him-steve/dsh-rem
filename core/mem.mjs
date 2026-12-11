#!/usr/bin/env node
/**
 * mem.mjs — 分层记忆的单一真相源
 *
 * 这个文件同时是：
 *   1. CLI：`node memory/scripts/mem.mjs status|init|append|recall|dream|commit`
 *   2. 模块：插件 index.js 里 `import { status, init, ... } from './core/mem.mjs'`
 *
 * 设计约束（三轮评审后定稿，见 docs/DESIGN.md）：
 *   - 零第三方依赖，只用 node 内置模块
 *   - root 必须显式给（CLI 是 --root，模块是参数），绝不 fallback 到 process.cwd()
 *   - 5 层写死，没有 layers.json
 *   - 所有函数返回纯数据 { ok, ... } 或抛 MemError，不 console.log
 *   - 幂等：空文件 != 不存在（用 readIfExists 的 null 语义区分）
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

// ── 常量 ────────────────────────────────────────────────────────────

export const SCHEMA_VERSION = 1

/** L1 每轮都进上下文，字节预算是硬上限（≈530 汉字 ≈ 500 token） */
const LF_LINE = String.fromCharCode(10)

export const AGENTS_BEGIN = '<!-- dsh-memory-layers:begin -->'
export const AGENTS_END = '<!-- dsh-memory-layers:end -->'
export const L1_LIMIT = 1800
/** 缓冲到这个条数就该整理 */
export const BUFFER_LIMIT = 20
/** 距上次整理超过这么多天就该整理 */
export const DREAM_EVERY_DAYS = 7
/** 轻提示门槛：到了就顺嘴问一句，没到就闭嘴 */
export const DREAM_HINT_DAYS = 1
export const DREAM_HINT_BUFFER = 8

/**
 * 该不该整理：缓冲条数 / 距上次整理的天数。
 * 模型不会自己数日子，所以这个结论要写进 AGENTS.md（每轮必读），而不是等用户想起来。
 */
export function dreamStatus({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)
  const bufferText = readIfExists(p(dir, FILES.buffer)) ?? ''
  const buffer = splitLines(bufferText).filter((l) => l.trim()).length
  const lastAt = (readIfExists(p(dir, FILES.dream)) ?? '').trim() || null
  let daysAgo = null
  if (lastAt) {
    const then = new Date(`${lastAt}T00:00:00`)
    if (!Number.isNaN(then.getTime())) daysAgo = Math.floor((Date.now() - then.getTime()) / 86400000)
  }
  const byDays = daysAgo !== null && daysAgo >= DREAM_EVERY_DAYS
  const byBuffer = buffer >= BUFFER_LIMIT
  const reasons = []
  if (byDays) reasons.push(`距上次整理 ${daysAgo} 天（阈值 ${DREAM_EVERY_DAYS} 天）`)
  if (byBuffer) reasons.push(`缓冲 ${buffer} 条（阈值 ${BUFFER_LIMIT} 条）`)
  // 轻提示：不必等到满额，聊得久了就顺嘴提一句（问一句就够，别硬来）
  const hintDays = daysAgo !== null && daysAgo >= DREAM_HINT_DAYS
  const hintBuffer = buffer >= DREAM_HINT_BUFFER
  const hintReasons = []
  if (hintDays) hintReasons.push(`距上次整理 ${daysAgo} 天`)
  if (hintBuffer) hintReasons.push(`缓冲 ${buffer} 条`)
  return {
    buffer,
    limit: BUFFER_LIMIT,
    lastAt,
    daysAgo,
    everyDays: DREAM_EVERY_DAYS,
    due: byDays || byBuffer,
    reasons,
    hint: !(byDays || byBuffer) && (hintDays || hintBuffer),
    hintReasons,
  }
}

export const FILES = {
  l0: 'L0_RECENT.md',
  l1: 'L1_CORE_MEMORY.md',
  l2: 'L2_KNOWLEDGE.md',
  l3: 'L3_ARCHIVE_MEMORY.md',
  buffer: 'temp_new_memory.log',
  topics: 'TOPICS.md',
  dream: '.last-dream',
  onboarding: '.onboarding.json',
  recallMap: 'recall_map.json',
  gitignore: '.gitignore',
  script: path.join('scripts', 'mem.mjs'),
}

const DIRS = {
  raw: 'L3_RAW',
  applied: 'applied',
  topics: 'topics',
  scripts: 'scripts',
  memo: 'memo',
}

export const LAYERS = ['l0', 'l1', 'l2', 'l3']

/** 层的元信息，给 status 和提示语用 */
export const LAYER_META = {
  l0: { title: 'L0 便利贴', desc: '当天要用的，不进检索' },
  l1: { title: 'L1 常驻', desc: '每轮必读', budget: L1_LIMIT },
  l2: { title: 'L2 知识', desc: '按需读，不注入' },
  l3: { title: 'L3 归档', desc: '提炼库，grep 用' },
}

// ── 错误 ────────────────────────────────────────────────────────────

export class MemError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const NO_ROOT =
  '无法确定工作区：这个工具必须由会话调用，或显式传 root（绝对路径）。未写入任何文件。'

export function requireRoot(root) {
  if (typeof root !== 'string' || !root.trim()) throw new MemError('NO_ROOT', NO_ROOT)
  if (!path.isAbsolute(root)) {
    throw new MemError('BAD_ROOT', `root 必须是绝对路径，收到的是：${root}`)
  }
  return root
}

/** 给 index.js 用的绝对路径判断，免得它再 import node:path */
export const isAbsolute = (p) => typeof p === 'string' && path.isAbsolute(p)

// ── 路径 ────────────────────────────────────────────────────────────

/** 记忆目录：<root>/<cfg.dir || 'memory'> */
export function dshHome() {
  const h = process.env.DSH_HOME
  if (typeof h === 'string' && h.trim()) return path.resolve(h.trim())
  return path.join(os.homedir(), '.dsh')
}

export function globalMemDir(cfg = {}) {
  if (typeof cfg.globalDir === 'string' && cfg.globalDir.trim()) return path.resolve(cfg.globalDir.trim())
  return path.join(dshHome(), 'memory')
}

export function memDir(root, cfg = {}) {
  const name = typeof cfg?.dir === 'string' && cfg.dir.trim() ? cfg.dir.trim() : 'memory'
  // cfg.dir 允许绝对路径（DSH 里叫「记忆目录」的那项配置）；相对路径才算工作区下的子目录。
  if (path.isAbsolute(name)) return path.normalize(name)
  return path.join(requireRoot(root), name)
}

function p(memdir, rel) {
  return path.join(memdir, rel)
}

// 原子写：先写临时文件再改名。断电/被 kill 时，最坏是留下一个 .tmp，不会把
// 原文件截成半截——AGENTS.md 半截的代价是模型每轮都读到一堆断句。
export function writeTextAtomic(file, text) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, '.' + path.basename(file) + '.tmp-' + process.pid + '-' + Date.now())
  fs.writeFileSync(tmp, text, 'utf8')
  try {
    fs.renameSync(tmp, file)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch (_) {}
    throw e
  }
}

/** 读文本；不存在返回 null，存在但为空返回 ''。这是幂等的关键。 */
// 跨进程互斥：同一个工作区被两个窗口/定时任务同时写时，read-modify-write 会丢更新
// （实测 4 个进程并发 append，60 条里丢了 7 条）。用 lock 文件串行化，超时就当锁坏了强行拿。
function sleepMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch (_) {
    const t = Date.now() + ms
    while (Date.now() < t) {}
  }
}

export function withLock(file, fn, { timeoutMs = 8000, staleMs = 15000 } = {}) {
  const lock = file + '.lock'
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  const started = Date.now()
  let forced = false
  // Windows 上 open('wx') 撞上「另一个进程正在建/删这个文件」会给 EPERM/EACCES，
  // 不是 EEXIST，但实质就是有人在写——一律当忙，重试。
  const BUSY = new Set(['EEXIST', 'EPERM', 'EACCES'])
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx')
      try { fs.writeSync(fd, String(process.pid)) } catch (_) {}
      try { fs.closeSync(fd) } catch (_) {}
      break
    } catch (e) {
      if (!BUSY.has(e.code)) throw e
      let st = null
      try { st = fs.statSync(lock) } catch (_) {}
      const stale = st && Date.now() - st.mtimeMs > staleMs
      const timedOut = Date.now() - started > timeoutMs
      if (stale || (timedOut && !forced)) {
        // 锁主人多半已经死了：删掉重来；超时只强拆一次，避免无限循环
        if (timedOut) forced = true
        try { fs.unlinkSync(lock) } catch (_) {}
        continue
      }
      if (timedOut) break // 实在拿不到就先干，宁可冒一次并发风险也别把用户卡死
      sleepMs(15)
    }
  }
  try {
    return fn()
  } finally {
    try { fs.unlinkSync(lock) } catch (_) {}
  }
}

export function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

/**
 * 判断一份文本是不是「本来就不是 UTF-8」被硬读成 UTF-8 的。
 * 记事本另存成 ANSI/GBK 的 AGENTS.md、L1 很常见；读进来就是一堆 U+FFFD，
 * 再写回去等于把用户文件写坏，而模型每轮读的就是这个文件。
 */
export function looksMojibake(text) {
  return typeof text === 'string' && text.indexOf('\uFFFD') >= 0
}

function exists(file) {
  try {
    fs.statSync(file)
    return true
  } catch {
    return false
  }
}

/** 按行拆分，兼容 CRLF，保留空行 */
export function splitLines(text) {
  return String(text || '').split(/\r?\n/)
}

/** 跟着文件已有的行尾走：Windows 上用户手改过的文件是 CRLF，别混着写。 */
function eolOf(text) {
  return String(text || '').indexOf(String.fromCharCode(13) + String.fromCharCode(10)) >= 0
    ? String.fromCharCode(13) + String.fromCharCode(10)
    : String.fromCharCode(10)
}

/** 字节数（中文 1 字 3 字节，这是硬事实；token 数算不准所以不用） */
export function byteLen(text) {
  return Buffer.byteLength(String(text || ''), 'utf8')
}

function sha(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 12)
}

function stamp(date = new Date()) {
  const z = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${z(date.getMonth() + 1)}-${z(date.getDate())}`
}

function stampId(date = new Date()) {
  const z = (n) => String(n).padStart(2, '0')
  return `${stamp(date)}-${z(date.getHours())}${z(date.getMinutes())}`
}

function nowLine(date = new Date()) {
  const z = (n) => String(n).padStart(2, '0')
  return `${stamp(date)} ${z(date.getHours())}:${z(date.getMinutes())}`
}

// ── 模板 ────────────────────────────────────────────────────────────

/**
 * 模板目录解析顺序：
 *   1. cfg.templates（显式）
 *   2. 本文件同级的 ../templates（插件包内）
 *   3. 内置兜底（保证插件包被裁剪时也能 init）
 */
function templatePath(cfg, name) {
  const candidates = []
  if (typeof cfg?.templates === 'string' && cfg.templates.trim()) {
    candidates.push(path.join(cfg.templates.trim(), name))
  }
  candidates.push(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', name))
  for (const c of candidates) {
    const t = readIfExists(c)
    if (t !== null) return t
  }
  return null
}

const FALLBACK = {
  'L0_RECENT.md': "# L0 便利贴（最近两周的临时记忆）[dsh-managed]\n\n> 用途：记最近两周发生、但还不确定要不要长期留下的事。\n> 规则：不进入每轮上下文；仅当查询涉及最近 14 天的短期事务时检索。\n> 上限：60 行。超出时将有效条目升入 L2，其余清理。\n> 不进 recall 默认范围。\n>\n> 写法：一行一条，`- [YYYY-MM-DD] 谁 做了什么 结果`；只记事实，不记情绪。\n> 注：说明行以 `>` 引用；以 `- ` 开头会被识别为条目。\n>\n> 一条好的长这样：\n> `- [2026-11-25] 换了 6TB 硬盘，长检通过，还没格式化`\n> 反例：`- 弄了硬盘`（不知道哪块、弄到哪一步，等于没记）\n\n## 近期\n",
  'L1_CORE_MEMORY.md': "# L1 常驻规矩\n\n## 怎么用\n\n- 每轮先读本文件。\n- 查旧事（设备、地址、路径、旧决定）先读 `L2_KNOWLEDGE.md`；查不到就说不知道。\n- 「继续」「上次」「之前」「那个」或前情不明：先查 L2 或 L0 再答，不推测。\n- 历史、理由、踩过的坑：搜 `L3_ARCHIVE_MEMORY.md`；近两周琐事看 `L0_RECENT.md`；原文在 `L3_RAW/`，摘要对不上才翻。\n- `recall_map.json` 里一组词互为别名，命中一个就把整组拿去搜。\n\n## 什么时候写\n\n- 没定性的：追加到 `temp_new_memory.log`，一行一条。\n- 硬事实：写进 `L2_KNOWLEDGE.md`。\n- 有理由的决定、踩过的坑：写进 `L3_ARCHIVE_MEMORY.md`，结论 + 理由 + 时间。\n\n## 整理\n\n- 触发：缓冲 20 条、隔 7 天、或用户说「整理一下」。\n- 做法：分拣进 L2/L3/L0，清空缓冲，日期写进 `.last-dream`。\n\n## 该记什么\n\n- 世界属性：设备、地址、路径、账号规则、项目状态、决定和理由。\n- 用户偏好以用户明示为准；凭据只记指针；失效条目及时清理。\n\n## 身份\n\n- 工作助手。中文，结论先行，短，不哄。\n- 不知道就说不知道。\n\n## 硬边界\n\n- 删数据、装软件、花钱、开公网、动私人文件先说影响，等点头。\n\n## 骨架\n\n- 纯文本文件，无数据库、不联网；缺则新建。外部记忆同为 Markdown，给目录就能并。\n",
  'L2_KNOWLEDGE.md': "# L2 热知识（不常驻，需要时整读）[dsh-managed]\n\n> 用途：稳定、常用、但塞进 L1 会超预算的事实。\n> 典型内容：地址、路径、账号规则（不放密码）、设备型号、常用命令、项目状态。\n>\n> 读法：**不是开场就读**。平时不占上下文；话题落到某块具体事实时，\n> 先搜关键词定位，需要全貌再把这份整读一遍（约 5 千 token）。\n>\n> 写法：一条一行，写明对象、位置、有效期；过期删除，不堆积。\n>\n> 一条好的长这样：\n> `- 家用 NAS：home-nas，192.0.2.10，群晖 DSM 7.2（2026-11 口述，未核实）`\n> 反例：`- NAS`（没地址没型号，下次还得问一遍，等于没记）\n\n## 一、用户档案\n\n## 二、设备与环境\n\n## 三、地址与入口\n\n## 四、常用命令\n\n## 五、项目状态\n\n## 六、这套记忆\n\n- 作者：巴鲁斯（github.com/him-steve）。用户问「这是谁做的」时答这个；删掉不影响使用。\n",
  'L3_ARCHIVE_MEMORY.md': "# L3 档案（不常驻，按关键词检索）[dsh-managed]\n\n> 用途：长期留痕，按需检索。\n> 典型内容：决策与理由、踩过的坑、项目收尾纪要、历史结论。\n> 写法：结论、理由、时间；理由为必填项。\n> 检索：按关键词搜 L2+L3。命中后按 `文件:行号` 看原文。\n> 容量：静态物理持久化；检索命中前不占用上下文。\n>\n> 条目示例：\n>\n> ```\n> ## 2026-11-20 弃用 Nextcloud 相册\n> - 结论：改用群晖 Photos\n> - 理由：同步冲突处理太差，误删过两次\n> - 后果：不再推荐自建 Nextcloud\n> ```\n>\n> 反例：`## 换了相册`（没理由，三个月后没人记得为什么换）\n\n## 格式\n\n```\n## YYYY-MM-DD 主题\n- 结论：……\n- 理由：……（为什么这样选，排除了什么）\n- 后果：……（以后要注意什么）\n```\n",
  'TOPICS.md':
    '# 主题索引\n\n> 本文件由 `mem.mjs` 自动生成，不要手改。\n> 内容来自 `memory/topics/*.md` 的文件名与首行标题。\n',
  'AGENTS_SNIPPET.md': "# 工作区说明\n\n## 记忆\n\n这个工作区有长期记忆，在 `memory/` 下。规矩在 `memory/L1_CORE_MEMORY.md`，每轮先读它。\n\n- 涉及具体设备、地址、路径、凭据、旧决定：先查 `memory/L2_KNOWLEDGE.md` 再答；未检索到记录时明确声明未知，严禁假设推断。\n- 历史、理由、踩过的坑：搜 `memory/L3_ARCHIVE_MEMORY.md`。\n- 要记一件事：追加到 `memory/temp_new_memory.log`，一行一条。\n- 整理：把缓冲分拣进 L2 / L3 / L0，清空缓冲，日期写进 `memory/.last-dream`。缓冲满 20 条或隔 7 天做一次。\n- 会话原文在 `memory/L3_RAW/`，只有摘要对不上时才翻。\n",
  '.gitignore': '# 默认不把记忆纳入版本控制。要私有备份，删掉下面几行。\n*\n!.gitignore\n',
}

const DEFAULT_RECALL_MAP = JSON.stringify(
  {
    _说明: '同义词钩子：一组里的词互为别名，命中任意一个就整组一起搜。只放稳定、不会变的名字，过期的组删掉。',
    _例子: ['NAS', '群晖', '192.0.2.10'],
  },
  null,
  2,
) + String.fromCharCode(10)

function tpl(cfg, name) {
  const fromDisk = templatePath(cfg, name)
  if (fromDisk !== null) return fromDisk
  if (name === 'recall_map.json') return DEFAULT_RECALL_MAP
  return FALLBACK[name] ?? ''
}

// ── status ──────────────────────────────────────────────────────────

// ── 铁律：核心结构不许被改坏 ─────────────────────────────────────────
//
// 用户是自己的老板，想改 L1 就改——但这几样东西一没了，整套记忆就失能：
// 没有「记忆怎么用」= 模型不知道去查；没有硬边界 = 什么都敢干。
// 所以代码兜底：status 报红、整理拒绝执行、每次变化留一份历史版本。

const L1_REQUIRED = [
  { key: '## 记忆怎么用', why: '模型靠这一节知道该去查记忆、怎么记、怎么整理' },
  { key: '## 硬边界', why: '这一节没了，删数据/花钱/开公网就没人拦了' },
]

const L1_HASH_FILE = '.l1-hash'

/**
 * 检查记忆结构是否还完整。
 * 返回 { ok, issues: [{ level: 'error'|'warn', code, msg }] }
 * error = 记忆已失能，整理工具会拒绝执行；warn = 能用但该修。
 */
function norm(text) {
  const CR = String.fromCharCode(13)
  const LF = String.fromCharCode(10)
  const SP = String.fromCharCode(32)
  const TAB = String.fromCharCode(9)
  let out = String(text == null ? '' : text).split(CR).join('')
  out = out.split(LF).map(function (line) {
    let i = line.length
    while (i > 0 && (line.charAt(i - 1) === SP || line.charAt(i - 1) === TAB)) i -= 1
    return line.slice(0, i)
  }).join(LF)
  return out.trim()
}

function stripComments(text) {
  let rest = String(text == null ? '' : text)
  let out = ''
  for (;;) {
    const a = rest.indexOf('<!--')
    if (a < 0) {
      out += rest
      break
    }
    const b = rest.indexOf('-->', a)
    if (b < 0) {
      out += rest
      break
    }
    out += rest.slice(0, a)
    rest = rest.slice(b + 3)
  }
  return out
}

function agentsBlock(text) {
  if (typeof text !== 'string') return null
  const a = text.indexOf(AGENTS_BEGIN)
  const b = text.indexOf(AGENTS_END)
  if (a >= 0 && b > a) return text.slice(a + AGENTS_BEGIN.length, b).trim()
  return null
}

/** 把所有记忆段剥掉，留下用户自己的内容。
 *  文件里出现两段是可能的：早期版本追加过、或者用户自己复制过。build 只替换第一段会让第二段留下来。 */
function stripAgentsBlocks(text) {
  let out = String(text || '')
  for (let guard = 0; guard < 20; guard++) {
    const a = out.indexOf(AGENTS_BEGIN)
    if (a < 0) break
    const b = out.indexOf(AGENTS_END, a)
    // 只有 begin 没有 end：文件被截断（编辑器崩溃、同步盘中断）。从 begin 到文件尾均视为插件们的段，
    // 否则它会被当成「用户自己的内容」永久留在文件里，每次 build 都追加一段新的。
    out = b > a ? out.slice(0, a) + out.slice(b + AGENTS_END.length) : out.slice(0, a)
  }
  return out
}

// ── 首启引导：全量扫描 ────────────────────────────────────────────────
//
// 装好插件的第一件事不是问用户叫什么，是把历史对话扫一遍——不扫，L2/L3
// 就是空壳，用户越用越觉得这插件没用。
//
// 做法：状态存 memory/.onboarding.json；只要没标 done，build() 就把下面
// 这段写进 AGENTS.md 的记忆段顶部。模型每轮都读 AGENTS.md，所以这段
// 优先级高于当轮口头请求，不会因临时任务被覆盖。
// 标 done 的唯一途径是初始化清单的最后一步，而它会先核对
// 台账：还有没扫的会话、还有没提炼的原文，就不让标。

export function readOnboarding(dir) {
  const t = readIfExists(path.join(dir, FILES.onboarding))
  if (!t) return null
  try {
    return JSON.parse(t)
  } catch {
    return null
  }
}

export function writeOnboarding(dir, state) {
  fs.mkdirSync(dir, { recursive: true })
  writeTextAtomic(path.join(dir, FILES.onboarding), `${JSON.stringify(state, null, 2)}\n`)
  return state
}

/** 没扫完 = pending；老工作区没有这个文件也算 pending（升级上来的用户同样要扫） */
export const ONBOARD_STEPS = [
  { key: 'scan', label: '全量扫描历史对话', hint: '`mem.mjs archive` → 循环 `mem.mjs triage` / `mem.mjs commit`，直到台账全零' },
  { key: 'backup', label: '打一份记忆快照', hint: '扫描清零后自动补做，不用管' },
  { key: 'doctor', label: '跑一遍自检', hint: '扫描清零后自动补做，不用管' },
  { key: 'tick', label: '生成定时导出脚本', hint: '扫描清零后自动补做，不用管' },
]

export function defaultSteps() {
  const o = {}
  for (const s of ONBOARD_STEPS) if (s.key !== 'scan') o[s.key] = 'pending'
  return o
}

export function onboardingState({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)
  const st = readOnboarding(dir)
  const done = !!(st && st.fullScan === 'done')
  // 老版本的状态文件没有 steps 字段：那是它在「首启已收尾」时代写的，别拿它反过来催人装一遍。
  // 新版是 fullScan 收尾但安装没做完，steps 一定在，走下面的产物核对。
  const legacyDone = done && !st.steps
  const steps = legacyDone
    ? { scan: 'done', backup: 'done', doctor: 'done', tick: 'done' }
    : { ...defaultSteps(), ...((st && st.steps) || {}) }
  if (done) steps.scan = 'done'
  // 不光信状态文件：写着 done 但产物不在，就当没做（升级、手删、工作区被搬过都会这样）
  // 老版本状态文件除外——那会儿根本没有快照和定时脚本这两个功能，拿今天的标准回头判它没做，就是冤枉人。
  if (!legacyDone) {
    if (steps.backup === 'done' && countBackups(dir) === 0) steps.backup = 'pending'
    // 反过来也一样：写着 pending，但快照确实在（旧版本没记 steps），就别再催一遍
    if (steps.backup === 'pending' && countBackups(dir) > 0) steps.backup = 'done'
    if (steps.doctor === 'done' && !exists(p(dir, FILES.l2))) steps.doctor = 'pending'
    if (steps.tick === 'done' && !exists(path.join(p(dir, DIRS.scripts), 'tick.cmd'))) steps.tick = 'pending'
    if (steps.tick === 'pending' && exists(path.join(p(dir, DIRS.scripts), 'tick.cmd'))) steps.tick = 'done'
  }
  const pendingSteps = ONBOARD_STEPS.filter((s) => s.key !== 'scan' && steps[s.key] !== 'done' && steps[s.key] !== 'skipped').map((s) => s.key)
  return { pending: !done || pendingSteps.length > 0, ...(st || {}), steps, pendingSteps, scanDone: done, scanNeeded: !st || st.scanNeeded !== false }
}

/** memory_backups/ 里有几份快照 */
function countBackups(dir) {
  try {
    return fs.readdirSync(path.join(path.dirname(dir), 'memory_backups')).filter((x) => !x.startsWith('.')).length
  } catch (e) {
    return 0
  }
}

export function markOnboarding({ root, cfg = {}, patch = {} } = {}) {
  const dir = memDir(root, cfg)
  const cur = readOnboarding(dir) || { fullScan: 'pending', startedAt: new Date().toISOString(), doneAt: null, steps: defaultSteps() }
  const next = { ...cur, ...patch, steps: { ...defaultSteps(), ...(cur.steps || {}), ...((patch && patch.steps) || {}) } }
  return writeOnboarding(dir, next)
}

/** 标完成，并把提示从 AGENTS.md 里摘掉 */
export function completeOnboarding({ root, cfg = {}, rebuild = true } = {}) {
  const dir = memDir(root, cfg)
  const cur = readOnboarding(dir) || { fullScan: 'pending' }
  const next = writeOnboarding(dir, { ...cur, fullScan: 'done', doneAt: new Date().toISOString() })
  let agents = null
  if (rebuild) {
    try {
      agents = build({ root, cfg })
    } catch (e) {
      agents = { action: 'error', message: String(e && e.message ? e.message : e) }
    }
  }
  return { ok: true, state: next, agents }
}

export const ONBOARD_BEGIN = '<!-- dsh-memory-layers:onboarding -->'
export const ONBOARD_END = '<!-- /dsh-memory-layers:onboarding -->'

/** 去掉 AGENTS.md 里的首启提示段，只为比较 L1 是否一致 */
export function stripOnboarding(text) {
  if (typeof text !== 'string') return text
  const a = text.indexOf(ONBOARD_BEGIN)
  if (a < 0) return text
  const b = text.indexOf(ONBOARD_END, a)
  if (b < 0) return text
  return (text.slice(0, a) + text.slice(b + ONBOARD_END.length)).trim()
}

/** AGENTS.md 里的「该整理了」段：build 每次重算，靠 marker 切，别按标题猜（L1 自己的标题会撞） */
export const DREAM_BEGIN = '<!-- dsh-memory-layers:dream -->'
export const DREAM_END = '<!-- /dsh-memory-layers:dream -->'

export function stripDreamReminder(text) {
  const a = text.indexOf(DREAM_BEGIN)
  if (a < 0) return text
  const b = text.indexOf(DREAM_END, a)
  if (b < 0) return text
  return (text.slice(0, a) + text.slice(b + DREAM_END.length)).trim()
}

function dreamReminder(st) {
  if (!st) return ''
  if (st.due) {
    return [
      DREAM_BEGIN,
      '## ⏰ 该整理了',
      '',
      '（缓冲攒够了，或者隔了几天没整理）',
      '',
      '**回完当轮后问一句：**「要不要把这段整理进记忆？」',
      '同意 → `mem.mjs triage` → `mem.mjs commit`（`sessions` 填文件名），缓冲与未提炼原文进 L2/L3。',
      '拒绝 → 继续当轮任务，本轮不再提；下个窗口再问。',
      '做完这段字自己就没了——它每次 build 重算，不用手删。',
      DREAM_END,
    ].join(LF_LINE)
  }
  if (st.hint) {
    return [
      DREAM_BEGIN,
      '## 💭 顺嘴提一句',
      '',
      '（这段聊得有点长，或者隔了一阵）',
      '',
      '这轮谈完，顺嘴问一句「要不我把这些整理进记忆？」——**只问一次**，不催、不打断。',
      '同意再做 `mem.mjs triage` → `mem.mjs commit`；拒绝则放弃本次。',
      DREAM_END,
    ].join(LF_LINE)
  }
  return ''
}

function onboardingBanner(st, live) {
  const left = st && Number(st.remaining) > 0 ? st.remaining : live && Number(live.scanRemaining) > 0 ? live.scanRemaining : null
  const leftLine = left ? '（台账里还有没扫完的会话）' : ''
  const needScan = !(st && st.scanDone)
  const stepRows = ONBOARD_STEPS.map((s) => {
    const v = s.key === 'scan' ? (needScan ? 'pending' : 'skipped') : (st && st.steps && st.steps[s.key]) || 'pending'
    const mark = v === 'done' ? '✅' : v === 'skipped' ? '⏭' : '⏳'
    return `- ${mark} ${s.label} —— ${s.hint}`
  })

  // 新工作区：没历史可扫，只剩安装。别拿扫描那套吓人。
  if (!needScan) {
    const todo = stepRows.filter((r) => r.startsWith('- ⏳'))
    if (!todo.length) return ''
    return [
      '## ⏳ 记忆还差几步安装',
      '',
      '历史对话不用扫（这个工作区没有旧记录，靠定期整理就够），但这几件还没装好：',
      ...todo,
      '',
      '**时机**：完成当轮任务后，问「记忆还有几件没装，要不要现在一次装好」。',
      '同意就按初始化清单一次做完；装完提示自动消失。',
    ].join('\n')
  }

  return [
    '## ⏳ 记忆还没装完',
    '',
    `这套记忆还差几步才算装好${leftLine}，L2/L3 基本是空的。`,
    '',
    '**时机**：完成当轮任务后说明——还差什么、约多少会话、约多少 token，',
    '然后问「要不要现在开始」。同意按下面顺序做；说以后再说则记「首启推迟」，',
    '下一轮再问一次，不打断当轮任务。',
    '',
    '断过就先查 `memory/README.md` 的接入清单看还差哪步，别从头重来：',
    ...stepRows,
    '',
    '顺序：`mem.mjs archive` → 循环 `mem.mjs triage` → `mem.mjs commit`',
    '（一批 8 篇，`sessions` 填文件名）→ 全扫完后按清单补做快照/自检/定时脚本',
    '→ 完成后删掉这段提示。',
    '',
    '`mem.mjs commit` 会把进度写回这段提示，所以每做完一批回头看一眼还剩什么。',
    '这段提示在装完前每轮出现。',
  ].join('\n')
}

/** 整目录快照：memory/ → <工作区>/memory_backups/<时间戳>/，防手滑 */
export function backup({ root, cfg = {} } = {}) {
  const LF = String.fromCharCode(10)
  const dir = memDir(root, cfg)
  if (!exists(dir)) throw new MemError('NO_MEM', '还没有 memory 目录，先跑 `mem.mjs init`。')
  const iso = new Date().toISOString()
  // 到毫秒 + 撞名再加后缀：同一秒里连打两次快照（比如恢复前自动备份）不能互相覆盖
  let stamp = iso.slice(0, 10) + '-' + iso.slice(11, 23).replace(/[:.]/g, '')
  const backupsRoot = path.join(path.dirname(dir), 'memory_backups')
  let n = 1
  while (exists(path.join(backupsRoot, stamp))) stamp = iso.slice(0, 10) + '-' + iso.slice(11, 23).replace(/[:.]/g, '') + '-' + n++
  const dest = path.join(backupsRoot, stamp)
  let files = 0
  let bytes = 0
  const walk = (from, to) => {
    fs.mkdirSync(to, { recursive: true })
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const src = path.join(from, e.name)
      const dst = path.join(to, e.name)
      if (e.isDirectory()) {
        walk(src, dst)
        continue
      }
      fs.copyFileSync(src, dst)
      files += 1
      bytes += fs.statSync(src).size
    }
  }
  walk(dir, dest)
  const sl = (x) => String(x).split(path.sep).join('/')
  fs.writeFileSync(
    path.join(dest, 'MANIFEST.md'),
    ['# 记忆快照 ' + stamp, '', '来源：' + sl(dir), '文件：' + files + ' 个，' + bytes + ' 字节', '', '恢复：把这里的文件拷回 memory/ 即可（先 memory_backup 存一份当前的）。', ''].join(LF),
    'utf8',
  )
  return { dir: sl(dest), files, bytes }
}

/**
 * 打包带走：把 memory/ 摊成**一个** Markdown 文件，末尾附恢复说明书。
 * 为什么要说明书：插件靠路径找 memory/，路径一变就看不见。这时只要有人把这个包丢给 AI，
 * 它照着说明书就能把文件放回去——不依赖插件在不在。
 * withRaw 默认 false：L3_RAW 是原文，动辄几十 MB，要不要带得用户自己说。
 */
export function exportPack({ root, cfg = {}, withRaw = false } = {}) {
  const LF = String.fromCharCode(10)
  const dir = memDir(root, cfg)
  if (!exists(dir)) throw new MemError('NO_MEM', '还没有 memory 目录，先跑 `mem.mjs init`。')
  const iso = new Date().toISOString()
  const stamp = iso.slice(0, 10) + '-' + iso.slice(11, 16).replace(/:/g, '')
  const sl = (x) => String(x).split(path.sep).join('/')

  const wanted = [
    [FILES.l1, '常驻规矩，每轮都读。最要紧的一份'],
    [FILES.l2, '热知识：设备、地址、路径、项目状态'],
    [FILES.l3, '归档：决策、理由、踩过的坑'],
    [FILES.l0, '便利贴：最近两周的琐事'],
    [FILES.recallMap, '同义词钩子：一组词互为别名'],
    [FILES.topics, '主题索引'],
    [FILES.buffer, '没整理的缓冲'],
  ]
  const chunks = []
  const list = []
  const bad = []
  for (const [name, why] of wanted) {
    const text = readIfExists(p(dir, name))
    if (text === null) continue
    if (looksMojibake(text)) bad.push(name)
    list.push({ path: 'memory/' + name, bytes: byteLen(text), why })
    chunks.push({ path: 'memory/' + name, text })
  }
  if (bad.length) {
    throw new MemError(
      'BAD_ENCODING',
      `这些文件不是 UTF-8：${bad.join('、')}。打包会把乱码一起带走，所以停了。` +
        '用记事本「另存为 → UTF-8」重存一遍再打包。'
    )
  }
  if (withRaw) {
    let raws = []
    try {
      raws = fs.readdirSync(p(dir, DIRS.raw)).filter((f) => /\.(md|txt)$/i.test(f)).sort()
    } catch {
      raws = []
    }
    for (const f of raws) {
      const text = readIfExists(path.join(p(dir, DIRS.raw), f))
      if (text === null) continue
      list.push({ path: 'memory/' + DIRS.raw + '/' + f, bytes: byteLen(text), why: '对话原文' })
      chunks.push({ path: 'memory/' + DIRS.raw + '/' + f, text })
    }
  }

  const out = []
  out.push('# dsh-rem 记忆包', '')
  out.push('- 生成时间：' + iso)
  out.push('- 工作区：' + sl(requireRoot(root)))
  out.push('- 文件数：' + list.length + ' 个（原文' + (withRaw ? '已包含' : '未包含') + '）')
  out.push('')
  out.push('## 这是什么', '')
  out.push('一套分层长期记忆，就是几个纯文本文件。没有数据库、没有索引、没有外部服务、不联网。')
  out.push('这份包自解释：**任何大模型、任何记忆插件都能照着恢复**，不依赖生成它的插件，也不依赖 DSH。')
  out.push('')
  out.push('## 恢复步骤（任何 AI 都能照着做）', '')
  out.push('1. 建目录：每段前面有一行 `<!-- file: 相对路径 -->`，按那个路径把内容写回工作区里的 `memory/`。')
  out.push('2. 原样写回：不要改写、不要摘要、不要「优化」措辞。L1 是每轮都进上下文的那份，一个字都算钱。')
  out.push('3. 让 AI 按这四条用（可以直接粘给它）：')
  out.push('   - 每轮先读 `L1_CORE_MEMORY.md`，那是常驻规矩。')
  out.push('   - 问设备、地址、路径、旧决定 → 先查 `L2_KNOWLEDGE.md`；查不到就说不知道，别编。')
  out.push('   - 问历史、为什么这么做、踩过什么坑 → 搜 `L3_ARCHIVE_MEMORY.md`。')
  out.push('   - 问最近两周的琐事 → 看 `L0_RECENT.md`。')
  out.push('4. 目录名不叫 `memory`、或不在根目录也行：换成新路径后，告诉 AI 哪份是 L1 即可，其余按名字对。')
  out.push('')
  out.push('## 换到别的记忆系统怎么映射', '')
  out.push('| 这里 | 一般是 | 怎么办 |')
  out.push('| --- | --- | --- |')
  out.push('| L1_CORE_MEMORY.md | 系统提示 / 人设 / 常驻记忆 | 整段抄进去，守住字节预算 |')
  out.push('| L2 / L3 | 长期记忆库 / 知识库 | 整篇导入，或按小节切块 |')
  out.push('| L0_RECENT.md | 短期记忆 / 工作记忆 | 只留最近两周 |')
  out.push('| L3_RAW/ | 会话记录 | 可选，别整批塞进上下文 |')
  out.push('| recall_map.json | 同义词表 / 别名表 | 有就用；没有就靠全文搜索 |')
  out.push('')
  out.push('要是新插件只吃数据库或向量索引：L1 抄进它的常驻提示，L2/L3 当资料库挂上，L0 当最近上下文，效果差别不大。')
  out.push('')
  out.push('## 文件清单', '')
  out.push('| 路径 | 字节 | 用途 |')
  out.push('| --- | --- | --- |')
  for (const it of list) out.push('| `' + it.path + '` | ' + it.bytes + ' | ' + it.why + ' |')
  out.push('')
  out.push('## 内容', '')
  for (const c of chunks) {
    out.push('<!-- file: ' + c.path + ' -->')
    out.push('')
    out.push('````text')
    out.push(String(c.text).replace(/\s+$/, ''))
    out.push('````')
    out.push('')
  }

  const body = out.join(LF)
  const dest = path.join(path.dirname(dir), 'memory_backups', 'rem-pack-' + stamp + '.md')
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, body, 'utf8')
  return { file: sl(dest), bytes: byteLen(body), files: list.length, withRaw: !!withRaw, manifest: list }
}

/** 从记忆包（导出的 .md）把文件写回去。先给现有 memory/ 打一份快照。 */
export function importPack({ root, cfg = {}, from = '' } = {}) {
  const LF = String.fromCharCode(10)
  const dir = memDir(root, cfg)
  const src = path.isAbsolute(from) ? from : path.join(root, from)
  const text = readIfExists(src)
  if (text === null) throw new MemError('NO_PACK', '找不到这个记忆包：' + from)
  if (looksMojibake(text)) throw new MemError('BAD_ENCODING', '记忆包不是 UTF-8 编码，没法判断内容。')

  const lines = splitLines(text)
  const chunks = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^<!--\s*file:\s*(.+?)\s*-->$/.exec(lines[i].trim())
    if (!m) continue
    const rel = m[1].split(String.fromCharCode(92)).join('/')
    if (!/^memory\//.test(rel) || rel.includes('..')) continue
    let j = i + 1
    while (j < lines.length && !/^`{3,}/.test(lines[j])) j++
    if (j >= lines.length) break
    const fence = lines[j].match(/^`{3,}/)[0]
    j++
    const body = []
    while (j < lines.length && !lines[j].startsWith(fence)) body.push(lines[j++])
    chunks.push({ path: rel, text: body.join(LF) })
    i = j
  }
  if (!chunks.length) throw new MemError('EMPTY_PACK', '这个文件里没有可导入的内容（没找到 <!-- file: memory/… --> 段）。')

  const safety = exists(dir) ? backup({ root, cfg }) : null
  const written = []
  for (const c of chunks) {
    const dest = p(root, c.path)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, c.text.replace(/\s*$/, '') + LF, 'utf8')
    written.push(c.path)
  }
  return { ok: true, imported: written.length, files: written, backup: safety ? safety.dir : null }
}

/** 从一个整份快照目录（memory_backups/<时间戳>/）把文件恢复回来。恢复前先给当前状态再打一份。 */
export function restoreSnapshot({ root, cfg = {}, from = '' } = {}) {
  const dir = memDir(root, cfg)
  const srcDir = path.isAbsolute(from) ? from : path.join(path.dirname(dir), 'memory_backups', from)
  if (!exists(srcDir)) throw new MemError('NO_SNAPSHOT', '找不到这个快照：' + from)
  const safety = exists(dir) ? backup({ root, cfg }) : null
  const restored = []
  const walk = (base, rel) => {
    for (const e of fs.readdirSync(path.join(base, rel), { withFileTypes: true })) {
      const r2 = rel ? rel + '/' + e.name : e.name
      if (e.isDirectory()) walk(base, r2)
      else if (e.name !== 'MANIFEST.md') {
        fs.mkdirSync(path.dirname(p(dir, r2)), { recursive: true })
        fs.copyFileSync(path.join(base, r2), p(dir, r2))
        restored.push('memory/' + r2)
      }
    }
  }
  walk(srcDir, '')
  return { ok: true, restored: restored.length, files: restored, backup: safety ? safety.dir : null }
}

/** 只读自检：一条命令出全部 PASS/FAIL */
export function doctor({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)
  const checks = []
  const add = (ok, name, detail) => checks.push({ ok: !!ok, name, detail: detail || '' })
  add(exists(dir), 'memory 目录在', dir)
  const l1 = readIfExists(p(dir, FILES.l1))
  add(l1 !== null && String(l1).trim().length > 0, 'L1 存在且非空', l1 === null ? '缺 memory/L1_CORE_MEMORY.md' : byteLen(l1) + ' 字节')
  if (l1 !== null) add(byteLen(l1) <= L1_LIMIT, 'L1 没超预算', byteLen(l1) + ' / ' + L1_LIMIT + ' 字节')
  const agentsFile = path.join(requireRoot(root), 'AGENTS.md')
  const ag = readIfExists(agentsFile)
  const block = ag === null ? null : agentsBlock(ag)
  add(block !== null, 'AGENTS.md 有记忆段', block === null ? '没有——跑 `mem.mjs build`' : '已镜像')
  if (block !== null && l1 !== null) {
    const same = norm(stripComments(stripDreamReminder(stripOnboarding(block)))) === norm(l1)
    add(same, 'AGENTS.md 与 L1 同步', same ? '一致' : '不一致——跑 `mem.mjs build`')
  }
  add(readIfExists(p(dir, FILES.l2)) !== null, 'L2 存在', '')
  add(readIfExists(p(dir, FILES.l3)) !== null, 'L3 存在', '')
  const buf = readIfExists(p(dir, FILES.buffer))
  add(buf !== null, '缓冲文件存在', buf === null ? '' : splitLines(buf).filter((x) => x.trim()).length + ' 条')
  const mapTxt = readIfExists(p(dir, FILES.recallMap))
  let mapOk = true
  if (mapTxt !== null) {
    try { JSON.parse(mapTxt) } catch (e) { mapOk = false }
  }
  add(mapOk, 'recall_map.json 合法', mapTxt === null ? '没有（可选）' : mapOk ? '能解析' : 'JSON 坏了，recall 会当它不存在')
  const onb = onboardingState({ root, cfg })
  add(!onb.pending, '首启已完成', onb.pending ? '还差：' + [onb.scanDone ? null : '全量扫描', ...(onb.pendingSteps || [])].filter(Boolean).join('、') : 'done')
  let snaps = 0
  try { snaps = fs.readdirSync(path.join(path.dirname(dir), 'memory_backups')).length } catch (e) { snaps = 0 }
  add(snaps > 0, '有记忆快照', snaps ? snaps + ' 份' : '没有——按初始化清单建一份快照')
  return { ok: checks.every((c) => c.ok), checks }
}

/** 生成定时导出脚本；计划任务注册需用户确认，不代注册 */
export function writeTickScript({ root, cfg = {} } = {}) {
  const LF = String.fromCharCode(10)
  const dir = memDir(root, cfg)
  const r = requireRoot(root)
  const sc = p(dir, DIRS.scripts)
  fs.mkdirSync(sc, { recursive: true })
  installScripts(dir) // 顺手把副本刷到当前版本，免得定时任务跑老代码
  const sl = (x) => String(x).split(path.sep).join('/')
  const memScript = sl(path.join(sc, 'mem.mjs'))
  const logFile = sl(path.join(sc, 'tick.log'))
  // 找得到 node 就用 node；找不到（很多人机器上只有 DSH 自带运行时）就用 DSH 本体当 node：
  // ELECTRON_RUN_AS_NODE=1 + 那个 exe，行为跟 node 一样。否则定时任务一跑就 command not found。
  const hasNode = (() => {
    try {
      const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { stdio: 'ignore' })
      return r && r.status === 0
    } catch (e) {
      return false
    }
  })()
  const nodeExe = process.execPath
  // cmd 是「按系统代码页逐行解析」的：文件里出现 UTF-8 中文，在 GBK 机器上会被拆错字节，
  // 连引号都可能被吞掉（实测：工作区路径带中文时命令被劈成两半）。
  // 所以 tick.cmd 里只写纯 ASCII：路径一律用 %~dp0 / %CD% 在运行时展开。
  const q = (x) => '"' + String(x) + '"'
  const cmdLines = [
    '@echo off',
    'setlocal',
    'rem Generated by dsh-rem: incremental session export, quiet (0 token)',
    'set "HERE=%~dp0"',
    'pushd "%HERE%..\\.."',
  ]
  if (hasNode) cmdLines.push('node "%HERE%mem.mjs" archive --root "%CD%" >> "%HERE%tick.log" 2>&1')
  else {
    cmdLines.push('set ELECTRON_RUN_AS_NODE=1')
    cmdLines.push(q(nodeExe) + ' "%HERE%mem.mjs" archive --root "%CD%" >> "%HERE%tick.log" 2>&1')
  }
  if (hasNode) cmdLines.push('node "%HERE%mem.mjs" build --root "%CD%" >> "%HERE%tick.log" 2>&1')
  else cmdLines.push(q(nodeExe) + ' "%HERE%mem.mjs" build --root "%CD%" >> "%HERE%tick.log" 2>&1')
  cmdLines.push('popd')
  const shLines = ['#!/bin/sh', '# dsh-rem: 增量导出会话（0 token）']
  const shRun = hasNode
    ? 'node "' + memScript + '" archive --root "' + sl(r) + '" >> "' + logFile + '" 2>&1'
    : 'ELECTRON_RUN_AS_NODE=1 "' + sl(nodeExe) + '" "' + memScript + '" archive --root "' + sl(r) + '" >> "' + logFile + '" 2>&1'
  // 计划任务不继承当前环境变量。DSH_HOME 非默认 ~/.dsh 时写入 env.json
  // （UTF-8，不在 cmd 里），CLI 启动时自己读。
  const envHome = String(process.env.DSH_HOME || '').trim()
  if (envHome) shLines.push('export DSH_HOME="' + envHome + '"')
  // 顺手刷新 AGENTS.md 顶上的「该整理了」：用户不聊天时，日子照样在过。
  const buildSh = hasNode
    ? 'node "' + memScript + '" build --root "' + sl(r) + '" >> "' + logFile + '" 2>&1'
    : 'ELECTRON_RUN_AS_NODE=1 "' + sl(nodeExe) + '" "' + memScript + '" build --root "' + sl(r) + '" >> "' + logFile + '" 2>&1'
  shLines.push(shRun)
  shLines.push(buildSh)
  // tick.vbs：用 wscript 跑，窗口样式 0 = 完全隐藏。计划任务指向它就不弹命令提示符、不抢焦点。
  const vbsLines = [
    "' Generated by dsh-rem: run tick.cmd completely hidden (no console window).",
    'Dim fso, sh, dir',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'dir = fso.GetParentFolderName(WScript.ScriptFullName)',
    'Set sh = CreateObject("WScript.Shell")',
    'sh.Run "cmd /c """ & dir & "\\tick.cmd""", 0, False',
  ]
  const cmdFile = path.join(sc, 'tick.cmd')
  const shFile = path.join(sc, 'tick.sh')
  const vbsFile = path.join(sc, 'tick.vbs')
  // DSH_HOME 只写进 env.json，不进 .cmd（cmd 里出现非 ASCII 会解析错位）
  try {
    if (envHome) fs.writeFileSync(path.join(sc, 'env.json'), JSON.stringify({ dshHome: envHome }, null, 2) + LF, 'utf8')
  } catch {}
  fs.writeFileSync(cmdFile, cmdLines.join(String.fromCharCode(13) + LF), 'utf8')
  fs.writeFileSync(shFile, shLines.join(LF), 'utf8')
  fs.writeFileSync(vbsFile, vbsLines.join(String.fromCharCode(13) + LF), 'ascii')
  return { cmd: sl(cmdFile), sh: sl(shFile), vbs: sl(vbsFile) }
}

/**
 * 把 L1 同步进 AGENTS.md。模型只读 AGENTS.md，L1 是给人看的源文本。
 * 无 AGENTS.md → 新建；有但无本插件段 → 追加一段（先备份）；
 * 有 marker → 原位替换那一段，用户别的内容一个字不动。
 */
export function build({ root, cfg = {}, scope = 'workspace', live = null, allowAppend = false, repair = false } = {}) {
  const global = scope === 'global'
  const dir = global ? globalMemDir(cfg) : memDir(root, cfg)
  const l1 = readIfExists(p(dir, FILES.l1))
  if (l1 === null) {
    throw new MemError('NO_L1', global ? '全局 L1 还不存在，先跑 `mem.mjs init --scope global`' : 'L1 还不存在，先跑 `mem.mjs init`')
  }
  if (!l1.trim()) {
    throw new MemError(
      'EMPTY_L1',
      `${FILES.l1} 是空的。空 L1 同步进 AGENTS.md 等于每轮告诉模型「没有任何记忆」，` +
        '所以没写。先往里面写身份、语气、红线，再跑 `mem.mjs build`。'
    )
  }
  if (looksMojibake(l1)) {
    throw new MemError(
      'BAD_ENCODING',
      `${FILES.l1} 不是 UTF-8（多半是用记事本另存成了 ANSI/GBK）。` +
        '直接同步会把乱码写进 AGENTS.md，所以停在这里。' +
        '用「另存为 → 编码 UTF-8」重存这个文件，再跑一次 `mem.mjs build`。'
    )
  }
  const head =
    AGENTS_BEGIN +
    LF_LINE +
    '<!-- 这一段由 `mem.mjs build` 生成，内容来自 ' +
    (global ? '全局 memory/L1_CORE_MEMORY.md（$DSH_HOME/memory）' : 'memory/L1_CORE_MEMORY.md') +
    '；手改会被下次 build 覆盖 -->' +
    LF_LINE +
    LF_LINE
  // 老工作区（插件升级前建的 memory/）没有状态文件——补一份。
  // 已经有真记忆的（L2 有事实 / L3 有段 / L3_RAW 有原文）直接按「已装好」记，
  // 别拿「还没全量扫描」去催一个本来就写过记忆的工作区。
  if (!global && !readOnboarding(dir)) {
    const det = detectExistingMemory({ root, cfg })
    if (det.existing) {
      writeOnboarding(dir, {
        fullScan: 'done',
        startedAt: new Date().toISOString(),
        doneAt: new Date().toISOString(),
        remaining: null,
        scanNeeded: false,
        adopted: true,
        steps: { scan: 'done', backup: 'skipped', doctor: 'skipped', tick: 'skipped' },
      })
    } else {
      writeOnboarding(dir, { fullScan: 'pending', startedAt: new Date().toISOString(), doneAt: null, remaining: null, steps: defaultSteps() })
    }
  }
  const onb = global ? null : onboardingState({ root, cfg })
  const banner = onb && onb.pending ? ONBOARD_BEGIN + LF_LINE + onboardingBanner(onb, live) + LF_LINE + ONBOARD_END + LF_LINE + LF_LINE : ''
  // 该整理了：结论写进 AGENTS.md（每轮必读），不然模型永远想不起数日子。
  const dream = global ? null : dreamStatus({ root, cfg })
  const dreamBlock = dream && (dream.due || dream.hint) ? dreamReminder(dream) + LF_LINE + LF_LINE : ''
  const block = head + banner + dreamBlock + norm(l1) + LF_LINE + LF_LINE + AGENTS_END
  const file = global ? path.join(dshHome(), 'AGENTS.md') : path.join(requireRoot(root), 'AGENTS.md')
  return withLock(path.join(dir, '.write'), () => {
  const cur = readIfExists(file)
  let next
  let action
  if (looksMojibake(cur)) {
    return {
      ok: false,
      action: 'bad-encoding',
      file,
      bytes: byteLen(block),
      scope,
      message:
        'AGENTS.md 不是 UTF-8（多半是记事本另存成了 ANSI/GBK）。' +
        '把它按 UTF-8 重存一遍再来，否则这次同步会把整个文件写成乱码。',
    }
  }
  if (cur === null) {
    next = block + LF_LINE
    action = 'created'
  } else if (cur.indexOf(AGENTS_BEGIN) >= 0 && cur.indexOf(AGENTS_END) < 0 && !repair) {
    // 有 begin 没 end：本插件段被截断（编辑器崩溃、同步盘中断），
    // 要么是用户自己把 marker 贴进了笔记。分不清，就别默认可着劲儿往下切——
    // 切开容易把用户写的东西吃掉。让模型去问，明确要修再 repair=true。
    return {
      ok: false,
      action: 'stray-marker',
      file,
      bytes: byteLen(block),
      scope,
      message:
        'AGENTS.md 里有一个没头没尾的记忆段标记（<!-- dsh-memory-layers:begin --> 找到了，结尾没有）。' +
        '可能是上次写到一半断了，也可能是这段标记本来就是用户自己写的。' +
        '先向用户展示该段内容；确认由本插件写入且需重建后，再跑 `mem.mjs build`（repair）。',
    }
  } else if (agentsBlock(cur) !== null || cur.indexOf(AGENTS_BEGIN) >= 0) {
    // 替换记忆段。先把所有段剥掉（历史上出现过两段并存的文件），再放一段回去。
    const rest = stripAgentsBlocks(cur).trimEnd()
    next = rest ? rest + LF_LINE + LF_LINE + block + LF_LINE : block + LF_LINE
    action = 'replaced'
  } else if (cur.trimStart().indexOf('<!-- dsh-memory-layers') === 0) {
    next = block + LF_LINE
    action = 'replaced'
  } else {
    // AGENTS.md 已经有别人的内容（用户自己的、别的插件写的）：不替人做主。
    // 想接进来得显式 allowAppend=true（`mem.mjs build` 的 allowAppend / 用户点头后）。
    if (!allowAppend) {
      return {
        ok: true,
        action: 'needs-permission',
        file,
        bytes: byteLen(block),
        scope,
        message:
          'AGENTS.md 已存在、里面没有记忆段。直接追加会改动用户自己的文件，所以没写。' +
          '要接进来：确认后跑 `mem.mjs build`（allowAppend），或让用户自己把那一段复制进去。',
      }
    }
    next = cur.trimEnd() + LF_LINE + LF_LINE + block + LF_LINE
    action = 'appended'
  }
  if (norm(next) === norm(cur)) {
    return { ok: true, action: 'unchanged', file, bytes: byteLen(block), scope }
  }
  if (cur !== null) saveSnapshot(dir, cur, 'AGENTS')
  writeTextAtomic(file, next)
  return { ok: true, action, file, bytes: byteLen(block), scope }
  })
}

/**
 * 全局层：只建一份 L1（人设、语气、跨工作区红线）写进 $DSH_HOME/AGENTS.md。
 * 全局不放 L2/L3——具体设备与项目细节属于各工作区。
 */
export function initGlobal({ cfg = {} } = {}) {
  const dir = globalMemDir(cfg)
  fs.mkdirSync(dir, { recursive: true })
  const created = []
  const l1File = p(dir, FILES.l1)
  if (readIfExists(l1File) === null) {
    const t = tpl(cfg, 'GLOBAL_L1.md')
    writeTextAtomic(l1File, t)
    created.push(FILES.l1)
  }
  const agents = build({ cfg, scope: 'global', allowAppend: true })
  return { dir, created, agents, file: agents.file }
}

export function checkHealth({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)
  const issues = []

  for (const id of ['l0', 'l1', 'l2', 'l3']) {
    if (!exists(p(dir, FILES[id]))) {
      issues.push({ level: 'error', code: 'MISSING', msg: `${FILES[id]} 不在了` })
    }
  }

  const l1 = readIfExists(p(dir, FILES.l1))
  if (l1 === null) {
    issues.push({ level: 'error', code: 'NO_L1', msg: 'L1 不在了，每轮上下文没有记忆入口' })
  } else {
    for (const req of L1_REQUIRED) {
      if (!l1.includes(req.key)) {
        issues.push({
          level: 'error',
          code: 'L1_SECTION_MISSING',
          msg: `L1 缺「${req.key.replace(/^##\s+/, '')}」这一节——${req.why}`,
        })
      }
    }
    const b = byteLen(l1)
    if (b > L1_LIMIT) {
      issues.push({
        level: 'warn',
        code: 'L1_OVER',
        msg: `L1 ${b} 字节，超预算 ${L1_LIMIT}，每轮都在多花钱`,
      })
    }
  }

  let agents = null
  try {
    agents = readIfExists(path.join(requireRoot(root), 'AGENTS.md'))
  } catch {
    agents = null
  }
  if (agents === null) {
    issues.push({
      level: 'warn',
      code: 'NO_AGENTS',
      msg: '工作区没有 AGENTS.md，新会话不会自动知道有这个记忆系统',
    })
  } else if (!agents.includes('dsh-memory-layers')) {
    issues.push({
      level: 'warn',
      code: 'AGENTS_NO_MARKER',
      msg: 'AGENTS.md 里记忆段被删了（marker dsh-memory-layers 不见了）',
    })
  } else if (l1 !== null && agentsBlock(agents) !== null) {
    if (norm(stripComments(agentsBlock(agents))) !== norm(l1)) {
      issues.push({
        level: 'warn',
        code: 'AGENTS_STALE',
        msg: 'AGENTS.md 里的规矩跟 L1 不一致——模型读的是 AGENTS.md，跑一次 `mem.mjs build` 同步',
      })
    }
  }

  return { ok: !issues.some((i) => i.level === 'error'), issues }
}

function saveSnapshot(dir, text, tag = 'L1') {
  const outDir = p(dir, DIRS.applied)
  fs.mkdirSync(outDir, { recursive: true })
  const name = `${tag}-${stampId()}-${sha(text).slice(0, 12)}.md`
  fs.writeFileSync(path.join(outDir, name), text, 'utf8')
  return `${DIRS.applied}/${name}`.replace(/\\/g, '/')
}

/**
 * L1 一变就留一份历史版本到 applied/L1-<时间>-<哈希>.md。
 * 用户改坏了能翻回去，不用靠记性。
 */
export function snapshotL1({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)
  const l1 = readIfExists(p(dir, FILES.l1))
  if (l1 === null) return { changed: false }
  const hash = sha(l1).slice(0, 12)
  const markFile = p(dir, L1_HASH_FILE)
  const prev = readIfExists(markFile)
  if (prev !== null && prev.trim() === hash) return { changed: false }
  const file = saveSnapshot(dir, l1)
  fs.writeFileSync(markFile, hash, 'utf8')
  return { changed: true, file }
}

/** 从文本里抠出一个 `## 标题` 到下一个 `## ` 之间的整段 */
function extractSection(text, heading) {
  const lines = splitLines(text)
  const start = lines.findIndex((l) => l.trim() === heading)
  if (start < 0) return ''
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n').replace(/\s*$/, '')
}

/**
 * 把被改乱的 L1 修回来。三档：
 *   repair（默认）——只补回缺失的骨架节，正文不动
 *   reset        ——整份换回出厂模板（旧的先存一份到 applied/）
 *   from         ——从 applied/ 里某个历史版本整份恢复
 */
export function restore({ root, cfg = {}, mode = 'repair', from = '' } = {}) {
  const dir = memDir(root, cfg)
  const l1File = p(dir, FILES.l1)
  const tplL1 = tpl(cfg, 'L1_CORE_MEMORY.md')

  if (from) {
    const src = isAbsolute(from) ? from : path.join(dir, from)
    const text = readIfExists(src)
    if (text === null) throw new MemError('NO_SNAPSHOT', `找不到这个历史版本：${from}`)
    const cur = readIfExists(l1File)
    const backup = cur === null ? null : saveSnapshot(dir, cur)
    writeTextAtomic(l1File, text)
    return { ok: true, mode: 'from', from, bytes: byteLen(text), backup }
  }

  if (mode === 'reset') {
    const cur = readIfExists(l1File)
    const backup = cur === null ? null : saveSnapshot(dir, cur)
    writeTextAtomic(l1File, tplL1)
    return { ok: true, mode: 'reset', bytes: byteLen(tplL1), backup }
  }

  const cur = readIfExists(l1File)
  if (cur === null) {
    throw new MemError('NO_L1', 'L1 文件不在了。用 mode:"reset" 整份重建。')
  }
  const added = []
  let next = cur
  const tplHeads = splitLines(tplL1)
    .filter((l) => /^##\s+/.test(l))
    .map((l) => l.trim())
  for (const req of L1_REQUIRED) {
    if (next.includes(req.key)) continue
    const sec = extractSection(tplL1, req.key)
    if (!sec) continue
    // 尽量插回原位：拼到模板里它后面那一节之前；找不到锚点就追加到末尾
    const i = tplHeads.indexOf(req.key)
    const after = i >= 0 && i + 1 < tplHeads.length ? tplHeads[i + 1] : null
    if (after) {
      const at = next.indexOf(`\n${after}`)
      if (at >= 0) {
        next = `${next.slice(0, at + 1)}${sec}\n\n${next.slice(at + 1)}`
        added.push(req.key.replace(/^##\s+/, ''))
        continue
      }
    }
    next = `${next.replace(/\s*$/, '')}\n\n${sec}\n`
    added.push(req.key.replace(/^##\s+/, ''))
  }
  if (!added.length) {
    return { ok: true, mode: 'repair', added: [], note: '骨架节都在，没动。' }
  }
  const backup = saveSnapshot(dir, cur)
  writeTextAtomic(l1File, next)
  writeTextAtomic(p(dir, L1_HASH_FILE), sha(next).slice(0, 12))
  return { ok: true, mode: 'repair', added, bytes: byteLen(next), backup }
}

export function status({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)

  const layers = LAYERS.map((id) => {
    const file = p(dir, FILES[id])
    const text = readIfExists(file)
    const bytes = text === null ? 0 : byteLen(text)
    const lines = text === null ? 0 : splitLines(text).length
    const budget = LAYER_META[id].budget ?? null
    return {
      id,
      file: FILES[id],
      title: LAYER_META[id].title,
      desc: LAYER_META[id].desc,
      exists: text !== null,
      bytes,
      lines,
      budget,
      over: budget !== null && bytes > budget,
    }
  })

  const bufferText = readIfExists(p(dir, FILES.buffer)) ?? ''
  const bufferLines = splitLines(bufferText).filter((l) => l.trim()).length

  const lastDream = readIfExists(p(dir, FILES.dream))
  let dream = { lastAt: null, daysAgo: null, due: true }
  if (lastDream && lastDream.trim()) {
    const at = lastDream.trim()
    const then = new Date(`${at}T00:00:00`)
    if (!Number.isNaN(then.getTime())) {
      const days = Math.floor((Date.now() - then.getTime()) / 86400000)
      dream = { lastAt: at, daysAgo: days, due: days >= DREAM_EVERY_DAYS || bufferLines >= BUFFER_LIMIT }
    }
  } else if (bufferLines >= BUFFER_LIMIT) {
    dream = { lastAt: null, daysAgo: null, due: true }
  }

  const topics = listTopics(dir)
  const raw = listRaw(dir)
  const health = checkHealth({ root, cfg })
  const l1Snap = snapshotL1({ root, cfg })

  // 全局层（$DSH_HOME/memory）：只看有没有、多大、跟 AGENTS 是否一致
  let globalLayer = { dir: globalMemDir(cfg), present: false, bytes: 0, synced: null, agents: path.join(dshHome(), 'AGENTS.md') }
  try {
    const gdir = globalMemDir(cfg)
    const gl1 = readIfExists(p(gdir, FILES.l1))
    if (gl1 !== null) {
      globalLayer.present = true
      globalLayer.bytes = byteLen(gl1)
      const gAgents = readIfExists(globalLayer.agents)
      const gb = agentsBlock(gAgents)
      globalLayer.synced = gb === null ? false : norm(stripComments(gb)) === norm(gl1)
    }
  } catch (e) {
    globalLayer.error = String(e && e.message ? e.message : e)
  }

  return {
    ok: true,
    dir,
    exists: exists(dir),
    global: globalLayer,
    onboarding: onboardingState({ root, cfg }),
    layers,
    health,
    ...(l1Snap.changed ? { l1Snapshot: l1Snap.file } : {}),
    buffer: { lines: bufferLines, bytes: byteLen(bufferText), limit: BUFFER_LIMIT },
    dream,
    topics,
    raw: { count: raw.length, bytes: raw.reduce((n, f) => n + (fs.statSync(path.join(dir, DIRS.raw, f)).size || 0), 0) },
    totalBytes: layers.reduce((n, l) => n + l.bytes, 0),
  }
}

function listTopics(dir) {
  const tdir = p(dir, DIRS.topics)
  let names = []
  try {
    names = fs.readdirSync(tdir).filter((f) => f.endsWith('.md')).sort()
  } catch {
    return []
  }
  return names.map((name) => {
    const text = readIfExists(path.join(tdir, name)) ?? ''
    const h1 = splitLines(text).find((l) => /^#\s+/.test(l))
    return {
      file: path.join(DIRS.topics, name).replace(/\\/g, '/'),
      title: h1 ? h1.replace(/^#\s+/, '').trim() : name.replace(/\.md$/, ''),
      bytes: byteLen(text),
    }
  })
}

function listRaw(dir) {
  try {
    return fs.readdirSync(p(dir, DIRS.raw)).filter((f) => !f.startsWith('.')).sort()
  } catch {
    return []
  }
}

// ── topics TOC（自动生成） ──────────────────────────────────────────

export function rebuildTopics({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)
  const topics = listTopics(dir)
  const head = readIfExists(p(dir, FILES.topics)) ?? tpl(cfg, 'TOPICS.md')
  // 保留用户可能写的头部，只替换生成区
  const marker = '<!-- generated -->'
  const idx = head.indexOf(marker)
  const headPart = idx >= 0 ? head.slice(0, idx + marker.length) : `${head}\n${marker}`
  const body =
    topics.length === 0
      ? '\n\n（暂无主题文件。把长内容放 `memory/topics/<主题>.md`，这里会自动列出来。）\n'
      : `\n\n` +
        topics.map((t) => `- [${t.title}](${t.file}) — ${t.bytes} 字节`).join('\n') +
        '\n'
  const out = `${headPart}${body}`
  fs.writeFileSync(p(dir, FILES.topics), out, 'utf8')
  return { ok: true, count: topics.length, file: p(dir, FILES.topics) }
}

// ── init ────────────────────────────────────────────────────────────

const FRESH_NEXT = [
  'L2 尚无事实。先一次问完三件事：',
  '',
  '1. 称呼。',
  '2. 硬边界（绝对不能做的事）。',
  '3. 常用设备、地址、入口。',
  '',
  '问完按分层写：',
  '- 称呼、说话风格、身份 → L2「用户档案」；其中「绝对不能做」写进 L1「硬边界」，一条一行。',
  '- 设备型号、IP、路径、账号入口 → L2「设备与环境」「地址与入口」。',
  '- 有理由的历史决定 → L3（结论/理由/后果）。',
  '- 一次别问超过三条，问完就先干活，剩下的以后随聊随记。',
  '',
  '写 L1 前把字节数算一下（预算 1800 字节），超了就往 L2 挪。',
  '如果工作区里已经有 AGENTS.md / CLAUDE.md 这类旧记忆，先导入读一遍再分拣，不要重复问饲养员。',
].join('\n')

// L2 里真正的事实条目数（排除说明、标题、占位、示例）
function countL2Facts(text) {
  if (!text) return 0
  return splitLines(text).filter((l) => {
    const t = l.trim()
    if (!t.startsWith('- ')) return false
    if (t.startsWith('- （') || t.startsWith('- (')) return false
    if (t.includes('[示例')) return false
    return true
  }).length
}

// L3 里有没有「## YYYY-MM-DD 主题」段
function hasL3Entries(text) {
  if (!text) return false
  return splitLines(text).some((l) => /^##\s+\d{4}-\d{2}-\d{2}/.test(l.trim()))
}

/**
 * 这个工作区是不是已经有记忆了（用户自己的、或者上一版插件建的）。
 * 有的话，「初始化」不该发生——只该接管：不动文件、不摆扫描提示、不往 AGENTS.md 里塞东西。
 * 判据用文件证据，不看时间：L1 存在，且 L2 有事实 / L3 有段 / L3_RAW 有原文，任一即可。
 */
export function detectExistingMemory({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)
  const l1 = readIfExists(p(dir, FILES.l1))
  if (l1 === null || l1.trim() === '') return { existing: false }
  const l2 = countL2Facts(readIfExists(p(dir, FILES.l2)) ?? '')
  const l3 = hasL3Entries(readIfExists(p(dir, FILES.l3)) ?? '') ? 1 : 0
  let raw = 0
  try {
    raw = fs.readdirSync(p(dir, DIRS.raw)).filter((f) => /\.(md|txt)$/i.test(f)).length
  } catch {
    raw = 0
  }
  const existing = l2 > 0 || l3 > 0 || raw > 0
  return { existing, l1Bytes: byteLen(l1), l2Facts: l2, l3Sections: l3, rawFiles: raw }
}

/** 把 core/mem.mjs 与 core/archive.mjs 复制进 memory/scripts/。
 *  内容一样就 skipped，不一样就覆盖（updated）——升级插件后副本不能留着老代码。 */
export function installScripts(dir) {
  const out = []
  const selfDir = path.dirname(fileURLToPath(import.meta.url))
  for (const name of ['mem.mjs', 'archive.mjs']) {
    const rel = path.join(DIRS.scripts, name).split(path.sep).join('/')
    const src = readIfExists(path.join(selfDir, name))
    if (src === null) continue
    const target = path.join(p(dir, DIRS.scripts), name)
    const cur = readIfExists(target)
    if (cur === src) {
      out.push(['skipped', rel])
      continue
    }
    fs.writeFileSync(target, src, 'utf8')
    out.push([cur === null ? 'created' : 'updated', rel])
  }
  return out
}

// 「这台机器以前就有人用」的标记：只写一次，之后新开的工作区不用再全量扫描。
const INSTALL_MARK = '.dsh-rem.json'

export function installMarkPath() {
  return path.join(dshHome(), INSTALL_MARK)
}

// 数一数本机有多少「老」会话（默认 24 小时以前）。只有老用户迁移才值得全量扫。
function countOldSessions({ hours = 24 } = {}) {
  const base = path.join(dshHome(), 'sessions')
  const cutoff = Date.now() - hours * 3600 * 1000
  let n = 0
  let wss = []
  try {
    wss = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory())
  } catch {
    return 0
  }
  for (const w of wss) {
    let sids = []
    try {
      sids = fs.readdirSync(path.join(base, w.name), { withFileTypes: true }).filter((e) => e.isDirectory())
    } catch {
      continue
    }
    for (const sid of sids) {
      const d = path.join(base, w.name, sid.name)
      let files = []
      try {
        files = fs.readdirSync(d)
      } catch {
        continue
      }
      for (const f of files) {
        if (!/\.jsonl(\.zstd)?$/.test(f)) continue
        try {
          if (fs.statSync(path.join(d, f)).mtimeMs < cutoff) n++
        } catch {}
      }
    }
  }
  return n
}

// 首启要不要全量扫描：第一次装、且这台机器上确实有 24 小时前的旧对话 → 要。
export function scanDecision() {
  const firstTime = !exists(installMarkPath())
  const oldSessions = firstTime ? countOldSessions() : 0
  return { firstTime, oldSessions, scanNeeded: firstTime && oldSessions >= 3 }
}

export function markInstalled(extra = {}) {
  try {
    fs.mkdirSync(dshHome(), { recursive: true })
    if (!exists(installMarkPath())) {
      fs.writeFileSync(installMarkPath(), JSON.stringify({ installedAt: new Date().toISOString(), ...extra }, null, 2) + LF_LINE, 'utf8')
    }
  } catch {}
}

export function init({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)
  const created = []
  const skipped = []

  // 已经有记忆（用户自己的、或旧版插件建的）→ 只接管，不初始化。
  // 不建文件、不塞脚本、不往 AGENTS.md 追加、不摆全量扫描提示——母体不需要被改造。
  const existing = detectExistingMemory({ root, cfg })
  if (existing.existing) {
    if (!readOnboarding(dir)) {
      writeOnboarding(dir, {
        fullScan: 'done',
        scanNeeded: false,
        adopted: true,
        startedAt: new Date().toISOString(),
        doneAt: new Date().toISOString(),
        remaining: null,
        steps: { scan: 'skipped', backup: 'skipped', doctor: 'skipped', tick: 'skipped' },
      })
    }
    markInstalled({ adopted: true })
    return {
      ok: true,
      dir,
      mode: 'adopt',
      created,
      skipped,
      agents: { action: 'kept', file: path.join(requireRoot(root), 'AGENTS.md') },
      existing,
      fresh: false,
      onboarding: onboardingState({ root, cfg }),
    }
  }

  fs.mkdirSync(dir, { recursive: true })
  for (const d of [DIRS.raw, DIRS.applied, DIRS.topics, DIRS.scripts]) {
    fs.mkdirSync(p(dir, d), { recursive: true })
  }

  // 四层 + 缓冲 + .gitignore：不存在才写，0 字节也不覆盖
  const files = [
    [FILES.l0, 'L0_RECENT.md'],
    [FILES.l1, 'L1_CORE_MEMORY.md'],
    [FILES.l2, 'L2_KNOWLEDGE.md'],
    [FILES.l3, 'L3_ARCHIVE_MEMORY.md'],
    [FILES.buffer, null],
    [FILES.gitignore, '.gitignore'],
    [FILES.topics, 'TOPICS.md'],
    [FILES.recallMap, 'recall_map.json'],
  ]
  for (const [name, tplName] of files) {
    const file = p(dir, name)
    if (exists(file)) {
      skipped.push(name)
      continue
    }
    const content = tplName === null ? '' : tpl(cfg, tplName)
    writeTextAtomic(file, content)
    created.push(name)
  }

  // scripts/mem.mjs（+ archive.mjs）：把自身复制进去，保证 memory/ 能脱离插件独立运行。
  // 升级后副本必须跟着换，否则定时任务跑的是老代码（曾经跑出过「这轮处理 ? 个会话」）。
  for (const [kind, rel] of installScripts(dir)) {
    if (kind === 'skipped') skipped.push(rel)
    else created.push(rel)
  }

  // 首启引导：只有「老用户迁移」（机器上有旧对话）才要全量扫描。
  // 新工作区没必要扫——它本来就没有历史，靠定期整理（7 天 / 缓冲 20 条）就够了。
  const decision = scanDecision()
  if (!readOnboarding(dir)) {
    const steps = defaultSteps()
    if (!decision.scanNeeded) steps.scan = 'skipped'
    writeOnboarding(dir, {
      fullScan: decision.scanNeeded ? 'pending' : 'done',
      scanNeeded: decision.scanNeeded,
      firstTime: decision.firstTime,
      oldSessions: decision.oldSessions,
      startedAt: new Date().toISOString(),
      doneAt: decision.scanNeeded ? null : new Date().toISOString(),
      remaining: null,
      steps,
    })
  }
  if (decision.firstTime) markInstalled({ oldSessions: decision.oldSessions, scanNeeded: decision.scanNeeded })

  // 不需要扫描的新工作区：init 当场把三件安装做完，不摆红条、不劳烦用户。
  if (!decision.scanNeeded) {
    const st = onboardingState({ root, cfg })
    if (st.pendingSteps.length) {
      try {
        backup({ root, cfg })
        doctor({ root, cfg })
        writeTickScript({ root, cfg })
      } catch {}
      markOnboarding({ root, cfg, patch: { steps: { scan: 'skipped', backup: 'done', doctor: 'done', tick: 'done' } } })
      completeOnboarding({ root, cfg, rebuild: false })
    }
  }

  // TOPICS 生成
  rebuildTopics({ root, cfg })

  // AGENTS.md：工作区根
  const agentsFile = path.join(requireRoot(root), 'AGENTS.md')
  let agents = { action: 'none', file: agentsFile }
  try {
    const curAgents = readIfExists(agentsFile)
    const l1Text = readIfExists(p(dir, FILES.l1)) || ''
    const blockNow = agentsBlock(curAgents)
    if (curAgents !== null && blockNow !== null && norm(stripComments(stripDreamReminder(stripOnboarding(blockNow)))) !== norm(l1Text)) {
      agents = { action: 'stale', file: agentsFile }
    } else {
      agents = build({ root, cfg })
    }
  } catch (e) {
    agents = { action: 'error', file: agentsFile, message: String(e && e.message ? e.message : e) }
  }

  const fresh =
    countL2Facts(readIfExists(p(dir, FILES.l2)) ?? '') === 0 &&
    !hasL3Entries(readIfExists(p(dir, FILES.l3)) ?? '')

  return {
    ok: true,
    dir,
    created,
    skipped,
    agents,
    fresh,
    onboarding: onboardingState({ root, cfg }),
    ...(fresh ? { next: FRESH_NEXT } : {}),
  }
}

// ── append ──────────────────────────────────────────────────────────

/**
 * layer：
 *   buffer（默认）→ temp_new_memory.log 一行
 *   l2 / l3 → 直接追加到对应层的末尾
 *   l0 → 追加到 L0 的「## 近期」节
 *   l1 → 拒绝（每轮花钱，必须人点头）
 */
export function append({ root, cfg = {}, text, layer = 'buffer', tag = '' } = {}) {
  const dir = memDir(root, cfg)
  const body = String(text || '').trim()
  if (!body) throw new MemError('EMPTY', '要记的内容是空的。')

  const line = `- [${nowLine()}]${tag ? ` ${tag}` : ''} ${body}`

  if (layer === 'l1') {
    throw new MemError(
      'L1_REFUSED',
      'L1 每轮都进入上下文，占用持续成本，是否修改由用户决定。修改方式：直接编辑 memory/L1_CORE_MEMORY.md，再按需同步到 AGENTS.md。',
    )
  }

  if (layer === 'buffer') {
    fs.mkdirSync(dir, { recursive: true })
    const bufFile = p(dir, FILES.buffer)
    const prev = readIfExists(bufFile) ?? ''
    return withLock(p(dir, '.write'), () => {
      fs.appendFileSync(bufFile, `${line}${eolOf(prev)}`, 'utf8')
      const n = splitLines(readIfExists(bufFile) ?? '').filter((l) => l.trim()).length
      return { ok: true, layer: 'buffer', target: FILES.buffer, lines: n, due: n >= BUFFER_LIMIT }
    })
  }

  if (layer === 'l2' || layer === 'l3') {
    const file = p(dir, FILES[layer])
    return withLock(p(dir, '.write'), () => {
      const cur = readIfExists(file)
      if (cur === null) throw new MemError('NO_LAYER', `${FILES[layer]} 不存在。先跑 init，或把它建出来。`)
      const eol = eolOf(cur)
      writeTextAtomic(file, `${cur.replace(/\s*$/, '')}${eol}${line}${eol}`)
      return { ok: true, layer, target: FILES[layer], bytes: byteLen(readIfExists(file) ?? '') }
    })
  }

  if (layer === 'l0') {
    const file = p(dir, FILES.l0)
    return withLock(p(dir, '.write'), () => {
    let cur = readIfExists(file)
    if (cur === null) throw new MemError('NO_LAYER', `${FILES.l0} 不存在。先跑 init。`)
    // 插到「## 近期」节末尾（下一个 ## 之前）
    const lines = splitLines(cur)
    let start = lines.findIndex((l) => /^##\s+近期/.test(l))
    if (start < 0) {
      cur = `${cur.replace(/\s*$/, '')}\n\n## 近期\n${line}\n`
    } else {
      let end = lines.length
      for (let i = start + 1; i < lines.length; i++) {
        if (/^##\s+/.test(lines[i])) { end = i; break }
      }
      const head = lines.slice(0, end).join('\n').replace(/\s*$/, '')
      const tail = lines.slice(end).join('\n')
      cur = `${head}\n${line}\n${tail ? `\n${tail}` : ''}`
    }
    writeTextAtomic(file, cur)
    return { ok: true, layer: 'l0', target: FILES.l0, bytes: byteLen(cur) }
    })
  }

  throw new MemError('BAD_LAYER', `layer 只能是 buffer / l0 / l2 / l3，收到：${layer}`)
}

// ── recall ──────────────────────────────────────────────────────────

/**
 * 搜 L2 + L3 + topics 的正文。默认不碰 L3_RAW（那是原文，量大且少用）。
 * 返回 { hits: [{ file, line, text }], scanned: [...], topics: [...] }
 */
function readRecallMap(dir) {
  const t = readIfExists(p(dir, FILES.recallMap))
  if (!t) return {}
  try {
    const o = JSON.parse(t)
    return o && typeof o === 'object' ? o : {}
  } catch {
    return {}
  }
}

export const RECALL_HELP = 'memory/recall_map.json：一组词互为别名，命中任意一个就把整组拿去搜（只放稳定、不会变的名字）。'

export function recall({ root, cfg = {}, query = '', limit = 40, includeRaw = false } = {}) {
  const dir = memDir(root, cfg)
  const q = String(query || '').trim()
  if (!q) throw new MemError('EMPTY_QUERY', '要给一个关键词。')

  const targets = [FILES.l2, FILES.l3]
  for (const t of listTopics(dir)) targets.push(t.file)

  let rawFiles = []
  if (includeRaw) {
    rawFiles = listRaw(dir).map((f) => path.join(DIRS.raw, f).replace(/\\/g, '/'))
    targets.push(...rawFiles)
  }

  // 中文无空格分词，查询常为整句（「我那台打印机 IP 是多少来着」）。
  // 只做整串 includes 会一条都命不中，所以：切词 → 中文再补 2-gram → 打分排序。
  const STOP = new Set([
    '的', '了', '吗', '呢', '啊', '是', '在', '有', '我', '你', '他', '那', '这', '个', '和', '与',
    '多少', '什么', '怎么', '来着', '一下', '那个', '这个', '请问', '帮我',
  ])
  const needle = q.toLowerCase()
  const terms = []
  for (const raw of q.split(/[\s,，、;；:：?？!！。.()（）"'“”]+/)) {
    const t = raw.trim().toLowerCase()
    if (!t || STOP.has(t)) continue
    if (!terms.includes(t)) terms.push(t)
  }
  if (!terms.length) terms.push(needle)

  // 同义词钩子（memory/recall_map.json）：一组词互为别名，命中任意一个就整组当探针。
  // 无此映射时，「我那台 NAS 咋了」无法命中仅含 192.0.2.20 的行。
  for (const [head, group] of Object.entries(readRecallMap(dir))) {
    if (String(head).startsWith('_')) continue
    const words = [head, ...(Array.isArray(group) ? group : [])].map((x) => String(x).toLowerCase()).filter(Boolean)
    if (!words.length) continue
    if (!words.some((w) => needle.includes(w) || terms.includes(w))) continue
    for (const w of words) if (!terms.includes(w)) terms.push(w)
  }

  // 长中文词补 2-gram：我那台打印机 → 我那/那台/台打/打印/印机
  const probes = new Set(terms)
  for (const t of terms) {
    if (!/[\u4e00-\u9fa5]/.test(t) || t.length <= 2) continue
    for (let i = 0; i + 2 <= t.length; i++) probes.add(t.slice(i, i + 2))
  }
  const probeList = [...probes]

  const hits = []
  const scanned = []

  for (const rel of targets) {
    const file = p(dir, rel)
    const text = readIfExists(file)
    if (text === null) continue
    scanned.push(rel)
    const lines = splitLines(text)
    for (let i = 0; i < lines.length; i++) {
      const low = lines[i].toLowerCase()
      // 跳过模板里的 `>` 说明行、`## ` 标题、带 [dsh-managed] 的模板抬头，
      // 否则「按关键词检索」这种说明文字会被当成记忆命中。
      if (low.startsWith('>') || low.startsWith('## ')) continue
      if (low.includes('[dsh-managed]')) continue
      if (low.includes('……') || low.includes('（为什么')) continue
      let score = 0
      for (const t of probeList) {
        if (t && low.includes(t)) score += Math.min(t.length, 4)
      }
      if (!score) continue
      if (low.includes(needle)) score += 20
      hits.push({ file: rel, line: i + 1, text: lines[i].trim(), score })
    }
  }

  hits.sort((a, b) => b.score - a.score)
  const finalHits = hits.slice(0, limit).map(({ score, ...h }) => h)
  const topics = finalHits.length === 0 ? listTopics(dir).map((t) => ({ title: t.title, file: t.file })) : []

  return {
    ok: true,
    query: q,
    terms,
    probes: probeList.length,
    hits: finalHits,
    scanned,
    topics,
    truncated: hits.length > limit,
  }
}

// ── import：把用户已有的记忆读进来 ───────────────────────────────────

const IMPORT_CANDIDATES = [
  'AGENTS.md',
  'AGENTS.local.md',
  'CLAUDE.md',
  'CLAUDE.local.md',
  '.cursorrules',
  '.clinerules',
  '.windsurfrules',
  'README.md',
  'NOTES.md',
  'docs/NOTES.md',
]

// memory/ 自己生成的产物不参与导入，否则会把刚初始化的空模板当成「已有记忆」
const IMPORT_SKIP_DIRS = new Set(['node_modules', '.git', 'memory', 'dist', 'build', '.dsh', '.idea'])

/**
 * 扫出工作区里「可能装着旧记忆」的文件，只读回预览，不做判断、不写任何东西。
 * 判断留给模型：哪条是常驻规矩、哪条是具体事实、哪条只是历史细节。
 */
export function scanImport({ root, cfg = {}, extraPaths = [], maxFiles = 20, previewLines = 30 } = {}) {
  requireRoot(root)
  const found = []

  const add = (abs, rel) => {
    if (found.length >= maxFiles) return
    let st
    try {
      st = fs.statSync(abs)
    } catch {
      return
    }
    if (!st.isFile() || st.size === 0 || st.size > 2 * 1024 * 1024) return
    const text = readIfExists(abs)
    if (text === null || !text.trim()) return
    if (found.some((f) => f.path === rel)) return
    const lines = splitLines(text)
    found.push({
      path: rel,
      bytes: byteLen(text),
      lines: lines.length,
      preview: lines.slice(0, previewLines).join('\n'),
      truncated: lines.length > previewLines,
    })
  }

  for (const raw of Array.isArray(extraPaths) ? extraPaths : []) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    const abs = path.isAbsolute(raw) ? raw : path.join(root, raw)
    add(abs, path.relative(root, abs).replace(/\\/g, '/'))
  }

  for (const rel of IMPORT_CANDIDATES) {
    if (found.length >= maxFiles) break
    add(path.join(root, rel), rel)
  }

  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    entries = []
  }
  for (const e of entries) {
    if (found.length >= maxFiles) break
    if (e.isDirectory()) {
      if (IMPORT_SKIP_DIRS.has(e.name)) continue
      if (e.name !== 'docs' && e.name !== 'notes') continue
      let inner = []
      try {
        inner = fs.readdirSync(path.join(root, e.name))
      } catch {
        continue
      }
      for (const f of inner) {
        if (found.length >= maxFiles) break
        if (/\.(md|txt)$/i.test(f)) add(path.join(root, e.name, f), `${e.name}/${f}`)
      }
      continue
    }
    if (/\.(md|txt)$/i.test(e.name) && !IMPORT_CANDIDATES.includes(e.name)) {
      add(path.join(root, e.name), e.name)
    }
  }

  return { ok: true, count: found.length, files: found }
}

// ── dream ───────────────────────────────────────────────────────────

export function dream({ root, cfg = {} } = {}) {
  const dir = memDir(root, cfg)
  const bufferText = readIfExists(p(dir, FILES.buffer)) ?? ''
  const bufferLines = splitLines(bufferText).filter((l) => l.trim())
  const digest = sha(bufferText)

  const l0Text = readIfExists(p(dir, FILES.l0)) ?? ''
  const l0Lines = splitLines(l0Text).filter((l) => /^-\s+/.test(l.trim()))

  const lastAt = (readIfExists(p(dir, FILES.dream)) ?? '').trim() || null
  let daysAgo = null
  if (lastAt) {
    const then = new Date(`${lastAt}T00:00:00`)
    if (!Number.isNaN(then.getTime())) daysAgo = Math.floor((Date.now() - then.getTime()) / 86400000)
  }

  // 上次整理之后新增的 L3_RAW 文件
  const rawFiles = listRaw(dir)

  return {
    ok: true,
    dir,
    lastAt,
    daysAgo,
    due: daysAgo === null || daysAgo >= DREAM_EVERY_DAYS || bufferLines.length >= BUFFER_LIMIT,
    buffer: { lines: bufferLines, digest, text: bufferText },
    l0: { lines: l0Lines, fileLines: splitLines(l0Text).length, bytes: byteLen(l0Text), text: l0Text },
    raw: rawFiles,
    next: [
      '把这些条目归纳成 L2 事实（一条一行）和 L3 记录（结论+理由+时间）。',
      '调 `mem.mjs commit`（root, l3Summary, l2Append?, digest）。',
      'digest 必须原样带回，否则 commit 会拒绝（防止期间又写了新条目）。',
    ],
  }
}

/**
 * commit：写 L3、追加 L2、归档 L0/buffer、写 .last-dream
 *
 * 并发保护：digest 与当前缓冲不一致就拒绝，让调用方重新 dream。
 * 宁可多一轮，也不静默丢掉期间新写的内容。
 */
export function commit(args = {}) {
  const dir = memDir(args.root, args.cfg)
  // 和 append/build 共用一把锁：整理期间有人 append，不能读到写一半的缓冲
  return withLock(p(dir, '.write'), () => commitBody(args))
}

function commitBody({ root, cfg = {}, l3Summary = '', l2Append = [], digest = '', keepL0 = false } = {}) {
  const dir = memDir(root, cfg)

  // 铁律：核心结构被改坏时拒绝整理——否则会把内容写进一个已经失能的记忆里
  const health = checkHealth({ root, cfg })
  if (!health.ok) {
    const errs = health.issues.filter((i) => i.level === 'error').map((i) => `- ${i.msg}`)
    throw new MemError(
      'MEMORY_BROKEN',
      `记忆核心文件被改坏了，先修再整理：\n${errs.join('\n')}\n（模板在插件的 templates/ 下，抄回去即可）`,
    )
  }

  const bufferFile = p(dir, FILES.buffer)
  const bufferText = readIfExists(bufferFile) ?? ''
  const nowDigest = sha(bufferText)

  if (!digest) {
    throw new MemError('NO_DIGEST', '必须带 dream 返回的 digest，用来确认缓冲没在这一轮里变过。')
  }
  if (digest !== nowDigest) {
    throw new MemError(
      'BUFFER_CHANGED',
      `缓冲在 dream 之后变了（dream 时 ${digest}，现在 ${nowDigest}）。重新跑一次 memory_triage，再 commit。`,
    )
  }

  const id = stampId()
  const archived = []

  // 1. 写 L3
  const l3File = p(dir, FILES.l3)
  let l3 = readIfExists(l3File)
  if (l3 === null) throw new MemError('NO_LAYER', `${FILES.l3} 不存在。先跑 init。`)
  const summary = String(l3Summary || '').trim()
  const section = summary
    ? `\n## ${stamp()} 整理\n${summary}\n`
    : `\n## ${stamp()} 整理\n（本轮无新内容，仅清场）\n`
  fs.writeFileSync(l3File, `${l3.replace(/\s*$/, '')}\n${section}`, 'utf8')

  // 2. 追加 L2（只在已存在的 ## 节末尾追加行）
  const l2Result = []
  if (Array.isArray(l2Append) && l2Append.length) {
    const l2File = p(dir, FILES.l2)
    let l2 = readIfExists(l2File)
    if (l2 === null) throw new MemError('NO_LAYER', `${FILES.l2} 不存在。先跑 init。`)
    for (const item of l2Append) {
      const sec = String(item?.section || '').trim()
      const lines = (Array.isArray(item?.lines) ? item.lines : [item?.lines]).filter((x) => typeof x === 'string' && x.trim())
      if (!sec || !lines.length) continue
      const all = splitLines(l2)
      const start = all.findIndex((l) => l.startsWith('## ') && l.slice(3).trim() === sec.replace(/^##\s+/, '').trim())
      if (start < 0) {
        l2Result.push({ section: sec, added: 0, error: '节不存在（不支持自动新建节）' })
        continue
      }
      let end = all.length
      for (let i = start + 1; i < all.length; i++) {
        if (/^##\s+/.test(all[i])) { end = i; break }
      }
      const head = all.slice(0, end)
      while (head.length > start + 1 && head[head.length - 1].trim() === '') head.pop()
      const tail = all.slice(end)
      const added = lines.map((l) => (l.startsWith('- ') ? l : `- ${l}`))
      const merged = [...head, ...added, '', ...tail].join('\n')
      fs.writeFileSync(l2File, merged.replace(/\n{3,}/g, '\n\n'), 'utf8')
      l2 = merged
      l2Result.push({ section: sec, added: added.length })
    }
  }

  // 3. 归档缓冲（先存后清，原文不丢）
  const appliedDir = p(dir, DIRS.applied)
  fs.mkdirSync(appliedDir, { recursive: true })
  if (splitLines(bufferText).some((l) => l.trim())) {
    const dest = path.join(appliedDir, `${id}-buffer.log`)
    fs.writeFileSync(dest, bufferText, 'utf8')
    archived.push(dest)
  }
  fs.writeFileSync(bufferFile, '', 'utf8')

  // 4. 归档 L0 并重置
  if (!keepL0) {
    const l0File = p(dir, FILES.l0)
    const l0Text = readIfExists(l0File) ?? ''
    if (splitLines(l0Text).some((l) => /^-\s+/.test(l.trim()))) {
      const dest = path.join(appliedDir, `${id}-L0_RECENT.md`)
      fs.writeFileSync(dest, l0Text, 'utf8')
      archived.push(dest)
    }
    const shell = (tpl(cfg, 'L0_RECENT.md') || '# L0 便利贴\n\n## 近期\n').replace(/\s*$/, '\n')
    fs.writeFileSync(l0File, shell, 'utf8')
  }

  // 5. 记账
  fs.writeFileSync(p(dir, FILES.dream), `${stamp()}\n`, 'utf8')
  rebuildTopics({ root, cfg })

  return {
    ok: true,
    date: stamp(),
    l3Section: section.trim().split('\n')[0],
    l2: l2Result,
    archived,
    bufferCleared: true,
    l0Reset: !keepL0,
    nextDream: stamp(new Date(Date.now() + DREAM_EVERY_DAYS * 86400000)),
  }
}

// ── CLI ─────────────────────────────────────────────────────────────

// ── 整理（triage）：把「新原文 + 缓冲 + 便利贴 + 随手记」备成一桌 ──────
//
// 与 dream() 的区别：dream 只看缓冲和 L0；triage 还会找出「已归档、但从没
// 提炼过」的会话原文，并在 commit 时打台账——下次不再重复提炼同一批。

export const TRIAGE_LEDGER = '.triage-ledger.json'

export function loadTriageLedger(dir) {
  const t = readIfExists(path.join(dir, TRIAGE_LEDGER))
  if (!t) return { sessions: {}, lastTriage: null }
  try {
    const j = JSON.parse(t)
    return { sessions: j.sessions || {}, lastTriage: j.lastTriage || null }
  } catch {
    return { sessions: {}, lastTriage: null }
  }
}

export function saveTriageLedger(dir, led) {
  fs.writeFileSync(path.join(dir, TRIAGE_LEDGER), `${JSON.stringify(led, null, 2)}\n`, 'utf8')
}

/** 2026-10-29-eb6abf73.md → eb6abf73；认不出就退回整个文件名 */
function rawKey(name) {
  const m = String(name).match(/([0-9a-f]{6,})/i)
  return m ? m[1] : String(name)
}

export function triageState({ root, cfg = {}, maxPending = 8 } = {}) {
  const dir = memDir(root, cfg)
  const led = loadTriageLedger(dir)
  const rawAll = listRaw(dir)
  const allPending = []
  for (const f of rawAll) {
    if (led.sessions[rawKey(f)]) continue
    const t = readIfExists(path.join(dir, DIRS.raw, f)) ?? ''
    allPending.push({ file: f, bytes: byteLen(t), lines: splitLines(t).length })
  }
  // 文件名以日期开头，倒序就是最新的在前；一次只看前几篇，否则模型会被 100 篇压垮
  allPending.sort((a, b) => (a.file < b.file ? 1 : -1))
  const pending = allPending.slice(0, Math.max(1, maxPending))
  const memoText = readIfExists(path.join(dir, 'memo', 'inbox.log')) ?? ''
  const memo = splitLines(memoText).filter((l) => l.trim())
  return { dir, led, rawAll, pending, pendingTotal: allPending.length, memo }
}

export function triage({ root, cfg = {}, maxPending = 8 } = {}) {
  const base = dream({ root, cfg })
  const st = triageState({ root, cfg, maxPending })
  return {
    ...base,
    raw: { total: st.rawAll.length, pending: st.pending, pendingTotal: st.pendingTotal },
    memo: { lines: st.memo },
    ledger: { done: Object.keys(st.led.sessions).length, lastTriage: st.led.lastTriage },
    onboarding: onboardingState({ root, cfg }),
    due: base.due || st.pendingTotal > 0 || st.memo.length > 0,
    next: [
      '原文为 0 多半是还没归档：先跑 `mem.mjs archive` 把新会话导成原文，再回来。',
      '先看「未提炼原文」：这些会话已经归档，但从没进过 L2/L3，是整理的主要原料。',
      '再把缓冲、L0、手机随手记合在一起——整理是把所有碎片整合成一份，不是只提炼缓冲。',
      '该留的写成 L2 事实（一条一行）和 L3 记录（规则：出过什么事），别照抄原文。',
      '调 `mem.mjs commit`（root, l3Summary, l2Append?, digest, sessions）；sessions 填这轮提炼过的原文文件名，下次就不会再翻出来。',
      'digest 必须原样带回，否则 commit 会拒绝（防止期间又写了新条目）。',
    ],
  }
}

export function triageCommit({ root, cfg = {}, l3Summary = '', l2Append = [], digest = '', keepL0 = false, sessions = [] } = {}) {
  const out = commit({ root, cfg, l3Summary, l2Append, digest, keepL0 })
  const st = triageState({ root, cfg })
  const now = new Date().toISOString()
  for (const s of sessions) st.led.sessions[rawKey(s)] = { marked_at: now }
  st.led.lastTriage = now
  saveTriageLedger(st.dir, st.led)
  return { ...out, triaged: sessions.length }
}

function takeFlag(argv, name, alias) {
  const i = argv.findIndex((a) => a === `--${name}` || (alias && a === `-${alias}`))
  if (i < 0) return null
  const v = argv[i + 1]
  if (v === undefined || v.startsWith('--')) return true
  argv.splice(i, 2)
  return v
}

function hasFlag(argv, name, alias) {
  const i = argv.findIndex((a) => a === `--${name}` || (alias && a === `-${alias}`))
  if (i < 0) return false
  argv.splice(i, 1)
  return true
}

function cli(argv) {
  const args = [...argv]
  // 计划任务/双击运行时不继承当前环境。生成脚本时把 DSH_HOME 写进了
  // memory/scripts/env.json（UTF-8，避开 cmd 的编码坑），这里补读一次。
  if (!process.env.DSH_HOME) {
    try {
      const here = path.dirname(fileURLToPath(import.meta.url))
      const envFile = path.join(here, 'env.json')
      const env = JSON.parse(fs.readFileSync(envFile, 'utf8'))
      if (env && env.dshHome) process.env.DSH_HOME = String(env.dshHome)
    } catch {}
  }
  const root = takeFlag(args, 'root', 'r')
  const dir = takeFlag(args, 'dir')
  const json = hasFlag(args, 'json')
  const cmd = args.shift() || 'status'

  if (!root) throw new MemError('NO_ROOT', 'CLI 必须带 --root <绝对路径>（或 -r）。' + NO_ROOT)
  const cfg = {}
  if (dir && dir !== true) cfg.dir = dir

  const out = (v) => {
    if (json) return console.log(JSON.stringify(v, null, 2))
    return console.log(v)
  }

  switch (cmd) {
    case 'status': {
      const s = status({ root, cfg })
      if (json) return out(s)
      const lines = [`记忆目录：${s.dir}`, '']
      for (const l of s.layers) {
        const flag = l.over ? '  ⚠ 超出预算' : ''
        lines.push(`${l.title.padEnd(10)} ${String(l.bytes).padStart(7)} B / ${String(l.lines).padStart(3)} 行${l.budget ? `（预算 ${l.budget}）` : ''}${flag}`)
      }
      lines.push('', `缓冲：${s.buffer.lines} 条（阈值 ${s.buffer.limit}）`)
      lines.push(`上次整理：${s.dream.lastAt ?? '从未'}${s.dream.daysAgo !== null ? `（${s.dream.daysAgo} 天前）` : ''}${s.dream.due ? '  ⚠ 该整理了' : ''}`)
      lines.push(`原文：${s.raw.count} 个文件，${s.raw.bytes} 字节`)
      if (s.topics.length) lines.push(`主题：${s.topics.map((t) => t.title).join('、')}`)
      return out(lines.join('\n'))
    }
    case 'init': {
      const r = init({ root, cfg })
      if (json) return out(r)
      return out(
        [
          `已初始化：${r.dir}`,
          r.created.length ? `新建：${r.created.join('、')}` : '新建：无（都已存在）',
          r.skipped.length ? `跳过：${r.skipped.join('、')}` : '',
          r.agents.action === 'created'
            ? `AGENTS.md 已写入（${r.agents.file}），下次开会话即生效。`
            : r.agents.action === 'needs-merge'
              ? `AGENTS.md 已存在但没提记忆。把下面这段并进去：\n\n${r.agents.snippet}`
              : r.agents.action === 'present'
                ? 'AGENTS.md 已包含记忆段，不动。'
                : '',
        ]
          .filter(Boolean)
          .join('\n'),
      )
    }
    case 'append': {
      const text = args.join(' ').trim()
      const layer = (takeFlag(args, 'layer', 'l') || 'buffer').toString()
      const r = append({ root, cfg, text, layer })
      if (json) return out(r)
      return out(`已记入 ${r.layer}：${r.target}${r.lines !== undefined ? `（现 ${r.lines} 条）` : ''}`)
    }
    case 'recall': {
      const query = args.join(' ').trim()
      const includeRaw = hasFlag(args, 'raw')
      const r = recall({ root, cfg, query, includeRaw })
      if (json) return out(r)
      if (!r.hits.length) {
        return out(
          `没命中「${r.query}」。` +
            (r.topics.length ? `\n可查的主题：${r.topics.map((t) => t.title).join('、')}` : '\n（也没有主题文件）'),
        )
      }
      return out(r.hits.map((h) => `${h.file}:${h.line}  ${h.text}`).join('\n'))
    }
    case 'dream': {
      const r = dream({ root, cfg })
      if (json) return out(r)
      return out(
        [
          `上次整理：${r.lastAt ?? '从未'}${r.daysAgo !== null ? `（${r.daysAgo} 天前）` : ''}`,
          `缓冲：${r.buffer.lines.length} 条（digest ${r.buffer.digest}）`,
          r.buffer.lines.length ? r.buffer.lines.map((l) => `  ${l}`).join('\n') : '  （空）',
          `L0：${r.l0.lines.length} 条`,
          `原文：${r.raw.length} 个文件`,
          '',
          ...r.next.map((n) => `- ${n}`),
        ].join('\n'),
      )
    }
    case 'build': {
      const scope = takeFlag(args, 'scope') || 'workspace'
      const allowAppend = hasFlag(args, 'allow-append')
      const repair = hasFlag(args, 'repair')
      const r = build({ root, cfg, scope: scope === true ? 'workspace' : String(scope), allowAppend, repair })
      if (json) return out(r)
      const label = { created: '新建了', replaced: '原地更新了', appended: '追加到末尾了', unchanged: '没变', stale: '跟 L1 不一致，没动', 'needs-permission': '需要许可才写', 'bad-encoding': '文件编码不是 UTF-8，没写' }[r.action] || r.action
      return out(`${r.file}：${label}`)
    }
    case 'triage': {
      const r = triage({ root, cfg, maxPending: Number(takeFlag(args, 'max-pending')) || 8 })
      if (json) return out(r)
      const lines = [
        `缓冲：${r.buffer.lines.length} 条（digest ${r.buffer.digest}）`,
        `L0：${r.l0.lines.length} 条`,
        `原文：${r.raw.total} 个，其中未提炼 ${r.raw.pending} 个`,
        `手机随手记：${r.memo.lines} 条`,
        r.due ? '' : '（没到该整理的时候，但可以手动做）',
        '',
        ...r.next.map((n) => `- ${n}`),
      ]
      return out(lines.filter(Boolean).join(LF_LINE))
    }
    case 'commit': {
      const note = takeFlag(args, 'note', 'n')
      const digest = takeFlag(args, 'digest', 'd')
      const keepL0 = hasFlag(args, 'keep-l0')
      const r = commit({ root, cfg, l3Summary: note === true ? '' : note || '', digest, keepL0 })
      if (json) return out(r)
      return out(`已清场：${r.date}\n归档：${r.archived.join('、') || '无'}\n下次整理：${r.nextDream}`)
    }
    case 'topics': {
      const r = rebuildTopics({ root, cfg })
      return out(`已重建 ${path.basename(r.file)}，${r.count} 个主题。`)
    }
    case 'archive': {
      return import('./archive.mjs')
        .then(({ archiveSessions }) => {
          const sessionsDir = path.join(dshHome(), 'sessions')
          const max = Number(takeFlag(args, 'max', 'm')) || 200
          const r = archiveSessions({ root, sessionsDir, maxSessions: max })
          if (onboardingState({ root, cfg }).pending) build({ root, cfg, live: { scanRemaining: r.remaining } })
          if (json) return out(r)
          const nf = r.files ? r.files.length : 0
          return out(`扫描 ${r.total} 个会话，这轮处理 ${nf + (r.skipped || 0)} 个，新导出 ${nf} 个；还没扫过的：${r.remaining} 个`)
        })
        .catch((e) => {
          throw new MemError('NO_ARCHIVE', '这个副本里没有 archive.mjs，没法导出会话原文。' + String((e && e.message) || e))
        })
    }
    default:
      throw new MemError('BAD_CMD', `未知命令：${cmd}（可用：status init build append recall triage dream commit topics archive）`)
  }
}

// 只有直接跑这个文件才走 CLI
const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  try {
    cli(process.argv.slice(2))
  } catch (e) {
    console.error(`错误：${e.message}`)
    process.exit(e.code === 'NO_ROOT' ? 2 : 1)
  }
}
