// P4 前端契约回归：/memory-api/* 的真实 HTTP 返回必须与 client.js 解包一致。
// 关键回归：sections / proposals 曾被路由二次包裹成 {ok,sections:{ok,sections:[]}}，
// 导致前端 (sections||[]).filter is not a function。本测试直接打真实 HTTP。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { createMemoryHandler } from '../src/http.mjs'

// 固定走无凭据降级，避免真实网络与费用（dream 路由同理由此可测）
const SAVED_ENV = { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY, DSH_HOME: process.env.DSH_HOME, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
delete process.env.DEEPSEEK_API_KEY
process.env.DSH_HOME = '/nonexistent-dsh'
process.env.USERPROFILE = '/nonexistent-user'
process.env.HOME = '/nonexistent-user'
process.on('exit', () => { for (const k of Object.keys(SAVED_ENV)) { if (SAVED_ENV[k] === undefined) delete process.env[k]; else process.env[k] = SAVED_ENV[k] } })

let pass = 0, failn = 0
const ok = (n, c, e) => { if (c) { pass += 1; console.log('  PASS ' + n) } else { failn += 1; console.log('  FAIL ' + n + (e ? ' :: ' + e : '')) } }

// 与 client.js 中 listOf 完全一致的解包规则
const listOf = (v, key) => Array.isArray(v) ? v : (v && Array.isArray(v[key]) ? v[key] : (v && Array.isArray(v.items) ? v.items : []))

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mem-http-'))
  const dir = path.join(root, 'memory')
  for (const d of ['buffer', 'proposals', 'backups']) fs.mkdirSync(path.join(dir, d), { recursive: true })
  fs.writeFileSync(path.join(dir, 'L1_CORE_MEMORY.md'), '# L1\n- 规矩\n')
  fs.writeFileSync(path.join(dir, 'GLOBAL_L1_CORE.md'), '# G\n- 全局\n')
  fs.writeFileSync(path.join(dir, 'L2_KNOWLEDGE.md'), '# L2\n\n## 甲\n- a1\n\n## 乙\n- b1\n')
  fs.writeFileSync(path.join(dir, 'L3_ARCHIVE_MEMORY.md'), '# L3\n')
  fs.writeFileSync(path.join(dir, 'buffer', 's1.jsonl'), JSON.stringify({ origin: 'manual', text: '手动结论', ts: '2026-12-11T00:00:00Z' }) + '\n')
  return { root, dir }
}

async function main() {
  const { root } = fixture()
  const handler = createMemoryHandler({ root, cfg: { dir: 'memory' } })
  const server = http.createServer(handler)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = 'http://127.0.0.1:' + server.address().port + '/memory-api/'
  const get = async (p) => { const r = await fetch(base + p); return { code: r.status, json: await r.json() } }
  const post = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { code: r.status, json: await r.json() }
  }

  console.log('[1] 列表路由不得二次包裹，解包后必须是数组')
  {
    const s = await get('sections')
    ok('sections 200', s.code === 200)
    ok('sections.sections 是数组（未被二次包裹）', Array.isArray(s.json.sections)
      && !(s.json.sections && !Array.isArray(s.json.sections) && typeof s.json.sections === 'object' && 'sections' in s.json.sections),
      JSON.stringify(s.json).slice(0, 120))
    ok('sections 解包后有 2 节', listOf(s.json, 'sections').length === 2)

    const b = await get('buffer')
    ok('buffer.records 是数组', Array.isArray(b.json.records), JSON.stringify(b.json).slice(0, 120))
    ok('buffer 解包后 1 条', listOf(b.json, 'records').length === 1)

    const p = await get('proposals')
    ok('proposals 顶层或字段为数组', Array.isArray(p.json) || Array.isArray(p.json.proposals), JSON.stringify(p.json).slice(0, 120))
    ok('proposals 解包为数组', Array.isArray(listOf(p.json, 'proposals')))

    const bk = await get('backups')
    ok('backups 解包为数组', Array.isArray(listOf(bk.json, 'backups')), JSON.stringify(bk.json).slice(0, 120))

    const rc = await get('recall?q=没有的词')
    ok('recall.hits 是数组', Array.isArray(rc.json.hits), JSON.stringify(rc.json).slice(0, 120))
  }

  console.log('[2] status / l1 结构')
  {
    const st = await get('status')
    ok('status.l1.budget 是数字', typeof st.json.l1?.budget === 'number')
    ok('status.buffer.total 是数字', typeof st.json.buffer?.total === 'number')
    const l1 = await get('l1')
    ok('l1 返回文本', typeof l1.json.text === 'string' || typeof l1.json.content === 'string', JSON.stringify(l1.json).slice(0, 120))
  }

  console.log('[3] 写操作走同一通道')
  {
    const w = await post('l1', { which: 'l1', text: '# L1\n- 新规矩\n', force: true })
    ok('写 L1 成功', w.code === 200 && w.json.ok !== false, JSON.stringify(w.json).slice(0, 120))
    const a = await post('append', { text: '新结论', tags: ['t'] })
    ok('append 成功', a.code === 200 && a.json.ok !== false, JSON.stringify(a.json).slice(0, 120))
    const b2 = await get('buffer')
    ok('buffer 增至 2 条', listOf(b2.json, 'records').length === 2)
    const id = listOf(b2.json, 'records').find((r) => String(r.preview || '').includes('新结论'))?.id
    ok('新记录带稳定 id', typeof id === 'string' && id.length > 0)
    const d = await post('buffer/delete', { id })
    ok('按 id 删除成功', d.code === 200 && d.json.ok !== false, JSON.stringify(d.json).slice(0, 120))
    const b3 = await get('buffer')
    ok('删除后剩 1 条', listOf(b3.json, 'records').length === 1)
  }

  console.log('[4] 未知路由 404')
  {
    const n = await get('nope')
    ok('404', n.code === 404 && n.json.ok === false)
  }

  console.log('[5] POST dream：无凭据降级不 500，按钮链路有反馈')
  {
    const d = await post('dream', {})
    ok('dream 200', d.code === 200, JSON.stringify(d.json).slice(0, 120))
    ok('dream.ops 是数组', Array.isArray(d.json.ops))
    ok('dream 无凭据时给出人话提示', String(d.json.note || '').includes('无 LLM 凭据'))
  }

  console.log('[6] POST dream：异步 LLM Promise 必须被 await（真实返回 ops 与 committed）')
  {
    const stub = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => { body += d })
      req.on('end', () => {
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ ops: [{ kind: 'add', section: '甲', text: 'LLM 结论：异步路径已落盘' }] }) } }],
          }))
        }, 150)
      })
    })
    await new Promise((r) => stub.listen(0, '127.0.0.1', r))
    const f2 = fixture()
    const h2 = createMemoryHandler({ root: f2.root, cfg: { dir: 'memory', apiKey: 'stub-key', apiBase: 'http://127.0.0.1:' + stub.address().port, model: 'deepseek-chat' } })
    const s2 = http.createServer(h2)
    await new Promise((r) => s2.listen(0, '127.0.0.1', r))
    const base2 = 'http://127.0.0.1:' + s2.address().port + '/memory-api/'
    const t0 = Date.now()
    const rr = await fetch(base2 + 'dream', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    const dj = await rr.json()
    const elapsed = Date.now() - t0
    ok('dream 响应耗时 ≥100ms（确实等了 LLM）', elapsed >= 100, elapsed + 'ms')
    ok('dream.ops 为数组且 1 条（不是 {}）', Array.isArray(dj.ops) && dj.ops.length === 1, JSON.stringify(dj).slice(0, 160))
    ok('dream.committed 是对象（已落盘）', dj.committed && typeof dj.committed === 'object')
    ok('L2 已写入 LLM 结论', fs.readFileSync(path.join(f2.root, 'memory', 'L2_KNOWLEDGE.md'), 'utf8').includes('LLM 结论：异步路径已落盘'))
    s2.close()
    stub.close()
  }

  server.close()
  console.log('\n合计 ' + pass + ' 通过，' + failn + ' 失败')
  if (failn > 0) process.exitCode = 1
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
