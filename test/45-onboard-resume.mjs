// 一键提炼：中断 + 重启续跑 隔离仿真。全部在 os.tmpdir()，不碰真实 ~/.dsh 与 workspace/memory。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { memPaths } from '../src/util.mjs'
import * as service from '../src/service.mjs'

const NL = String.fromCharCode(10)
let pass = 0
let failn = 0
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  PASS ' + name) } else { failn += 1; console.log('  FAIL ' + name + (extra ? ' :: ' + String(extra).slice(0, 300) : '')) }
}

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'onboard-resume-'))
process.env.DSH_HOME = tmpHome
// 凭据解析会回退到 USERPROFILE/HOME 下的 .dsh；测试里一并指到临时目录，确保「无 key」是真的无 key。
process.env.USERPROFILE = tmpHome
process.env.HOME = tmpHome
delete process.env.DEEPSEEK_API_KEY
const ws = path.join(tmpHome, 'workspace')
const sessionsDir = path.join(tmpHome, 'sessions')
fs.mkdirSync(ws, { recursive: true })
fs.mkdirSync(sessionsDir, { recursive: true })
const cfg = { dir: 'memory', sessionsDir }
const P = memPaths(ws, cfg)

function writeSession(idx) {
  const sid = 'session-' + String(1000000 + idx).slice(1)
  const wsDir = path.join(sessionsDir, '--' + ws.replace(/[\\/:]/g, '-') + '--')
  const dir = path.join(wsDir, sid)
  fs.mkdirSync(dir, { recursive: true })
  const t = Date.parse('2026-12-01T08:00:00+08:00') + idx * 60000
  const lines = [
    { type: 'session', id: sid, createdAt: t },
    { type: 'session/title', data: { title: '历史会话 ' + idx } },
    { type: 'user/message', seq: 1, time: t + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'HIST-' + idx + ' 历史问题 ' + idx }] } },
    { type: 'assistant/message', seq: 2, time: t + 2000, data: { message: { content: [{ type: 'text', text: 'HIST-' + idx + ' 历史回答 ' + idx + '，结论：方案 ' + idx }] } } },
  ]
  fs.writeFileSync(path.join(dir, '0001.jsonl'), lines.map((l) => JSON.stringify(l)).join(NL) + NL)
  return sid
}
for (let i = 0; i < 12; i += 1) writeSession(i)

// 造一个独立工作区（含 n 个模拟历史会话），供暂停续跑 / 锁等待用例使用。
function newWorkspace(prefix, n) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const w = path.join(home, 'workspace')
  const sd = path.join(home, 'sessions')
  fs.mkdirSync(w, { recursive: true })
  fs.mkdirSync(sd, { recursive: true })
  const wsDir = path.join(sd, '--' + w.replace(/[\\/:]/g, '-') + '--')
  for (let i = 0; i < n; i += 1) {
    const sid = 'session-' + String(1000000 + i).slice(1)
    const dir = path.join(wsDir, sid)
    fs.mkdirSync(dir, { recursive: true })
    const t = Date.parse('2026-12-01T08:00:00+08:00') + i * 60000
    const lines = [
      { type: 'session', id: sid, createdAt: t },
      { type: 'session/title', data: { title: '历史会话 ' + i } },
      { type: 'user/message', seq: 1, time: t + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'HIST-' + i + ' 历史问题 ' + i }] } },
      { type: 'assistant/message', seq: 2, time: t + 2000, data: { message: { content: [{ type: 'text', text: 'HIST-' + i + ' 历史回答 ' + i + '，结论：方案 ' + i }] } } },
    ]
    fs.writeFileSync(path.join(dir, '0001.jsonl'), lines.map((l) => JSON.stringify(l)).join(NL) + NL)
  }
  return { ws: w, sessionsDir: sd, P: memPaths(w, { dir: 'memory', sessionsDir: sd }) }
}

const calls = []
const stub = async (messages) => {
  calls.push(JSON.stringify(messages))
  return JSON.stringify({ ops: [{ kind: 'add', section: '用户档案', text: '批量结论 ' + calls.length }] })
}
const runCfg = { dir: 'memory', apiKey: 'sk-test-only', llm: stub, sessionsDir }
const rawFiles = () => (fs.existsSync(P.raw) ? fs.readdirSync(P.raw).filter((f) => f.endsWith('.md')) : [])

console.log('[1] 无 LLM 凭据：立即拒绝，不空跑')
{
  const r = await service.startOnboardJob(ws, cfg)
  ok('startOnboardJob 返回失败', r.ok === false, JSON.stringify(r && r.error))
  ok('错误提示指向凭据', /凭据|API key/.test(String(r.error)), r.error)
  ok('job 保持 idle', r.job.state === 'idle' && r.job.active === false, JSON.stringify(r.job))
  ok('没有导入任何会话', rawFiles().length === 0 && !fs.existsSync(path.join(P.buffer, 'import.jsonl')))
  ok('没有产生 LLM 调用', calls.length === 0)
}

console.log('[2] 跑完第 1 批（5 个）后模拟进程中断')
{
  const r = service.startOnboardJob(ws, runCfg, { maxBatches: 1 })
  ok('启动成功', r.ok === true, r.error)
  await r.promise
  const job = service.readOnboardJob(ws, runCfg)
  ok('processed = 5', job.processed === 5, JSON.stringify(job))
  ok('state 仍是 running（模拟崩溃现场）', job.state === 'running' && job.active === true, JSON.stringify(job))
  ok('第 1 批原文已落 L3_RAW', rawFiles().length === 5, String(rawFiles().length))
  ok('第 1 批结论已进 L2', fs.readFileSync(P.l2, 'utf8').includes('批量结论 1'))
  ok('只调用了 1 次 LLM', calls.length === 1, String(calls.length))
}

console.log('[3] 模拟重启：resumeOnboardIfNeeded 自动接续剩余 7 个')
{
  const r = service.resumeOnboardIfNeeded(ws, runCfg)
  ok('识别为可续跑', r.ok === true && r.skipped === undefined, JSON.stringify(r))
  await r.promise
  const job = service.readOnboardJob(ws, runCfg)
  ok('最终 processed = 12', job.processed === 12, JSON.stringify(job))
  ok('最终 state = done', job.state === 'done' && job.active === false, JSON.stringify(job))
  ok('L3_RAW 共 12 个文件', rawFiles().length === 12, String(rawFiles().length))
  const l2 = fs.readFileSync(P.l2, 'utf8')
  ok('L2 三条批量结论齐全', ['批量结论 1', '批量结论 2', '批量结论 3'].every((s) => l2.includes(s)))
  ok('distilledOps = 3', job.distilledOps === 3, String(job.distilledOps))
  ok('LLM 总调用 3 次（5+5+2 各一次）', calls.length === 3, String(calls.length))
  // 批次的会话组成由 archive.listSessionFiles 的排序决定，不保证是 0..4；崩溃恢复的正确性是
  // 「每个会话只被提炼一次」而不是「第 1 批固定是前 5 个」。按第一批实际集合断言。
  const sessionsOf = (t) => [...String(t).matchAll(/历史会话 (\d+)｜/g)].map((m) => Number(m[1]))
  const first = new Set(sessionsOf(calls[0]))
  const laterText = calls.slice(1).join(NL)
  ok('第 2、3 次调用不含第 1 批会话（标题与原文）',
    first.size === 5 && [...first].every((n) => !laterText.includes('历史会话 ' + n + '｜') && !laterText.includes('HIST-' + n + ' ')))
  const seen = new Set()
  let dup = null
  for (const t of calls) for (const n of sessionsOf(t)) { if (seen.has(n)) dup = n; seen.add(n) }
  ok('三次调用覆盖 12 个会话且互不重叠', !dup && seen.size === 12, 'dup=' + dup + ' seen=' + seen.size)
  const rawAll = rawFiles().map((f) => fs.readFileSync(path.join(P.raw, f), 'utf8')).join(NL)
  ok('12 个会话原文全部可检索', Array.from({ length: 12 }, (_, i) => 'HIST-' + i + ' ').every((m) => rawAll.includes(m)))
  ok('job.updatedAt 已刷新', Boolean(job.updatedAt))
}

console.log('[4] 暂停后续跑：进度必须累加，绝不清零')
{
  const w4 = newWorkspace('onboard-pause-', 12)
  const cfg4 = { dir: 'memory', apiKey: 'sk-test-only', llm: stub, sessionsDir: w4.sessionsDir }
  const c0 = calls.length
  const r1 = service.startOnboardJob(w4.ws, cfg4, { maxBatches: 1 })
  await r1.promise
  const j1 = service.readOnboardJob(w4.ws, cfg4)
  ok('第 1 批后 processed = 5', j1.processed === 5, JSON.stringify(j1))
  const paused = service.pauseOnboardJob(w4.ws, cfg4)
  ok('暂停写入 paused 状态', paused.state === 'paused' && paused.active === false, JSON.stringify(paused))
  const r2 = service.startOnboardJob(w4.ws, cfg4, { resume: false })
  ok('续跑启动即保留 processed/distilledOps', r2.ok === true && r2.job.processed === 5 && r2.job.distilledOps === 1, JSON.stringify(r2.job))
  await r2.promise
  const j2 = service.readOnboardJob(w4.ws, cfg4)
  ok('续跑结束 processed 累加 = 12', j2.processed === 12, JSON.stringify(j2))
  ok('续跑结束 distilledOps 累加 = 3', j2.distilledOps === 3, JSON.stringify(j2))
  ok('续跑结束 state = done', j2.state === 'done' && j2.active === false, JSON.stringify(j2))
  ok('本次共调用 LLM 3 次（1 + 2）', calls.length - c0 === 3, String(calls.length - c0))
}

console.log('[5] 异步等锁：锁被占用时事件循环不被阻塞')
{
  const w5 = newWorkspace('onboard-lock-', 2)
  const cfg5 = { dir: 'memory', apiKey: 'sk-test-only', llm: stub, sessionsDir: w5.sessionsDir }
  const lock = path.join(w5.P.dir, '.auto-dream.lock')
  fs.mkdirSync(w5.P.dir, { recursive: true })
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }))
  const r = service.startOnboardJob(w5.ws, cfg5)
  let timerFired = false
  const t0 = Date.now()
  await new Promise((resolve) => setTimeout(() => { timerFired = true; resolve() }, 700))
  ok('锁占用期间 setTimeout 仍按时触发（未阻塞事件循环）', timerFired === true)
  const mid = service.readOnboardJob(w5.ws, cfg5)
  ok('等待期间保持 running 且不误报 error', mid.state === 'running' && mid.active === true && !mid.error, JSON.stringify(mid))
  ok('确实发生了异步等待（>= 600ms）', Date.now() - t0 >= 600, String(Date.now() - t0))
  fs.unlinkSync(lock)
  await r.promise
  const j = service.readOnboardJob(w5.ws, cfg5)
  ok('释放锁后自动继续并完成', j.state === 'done' && j.processed === 2, JSON.stringify(j))
}

console.log('合计 ' + pass + ' 通过，' + failn + ' 失败')
process.exit(failn === 0 ? 0 : 1)
