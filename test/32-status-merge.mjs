// v0.3：memory_status 不再继承旧 health/onboarding；空 L1 + 空 AGENTS 绿灯；
// 多步工具轮合并时优先保留最终答复。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { layerStatus } from '../src/api.mjs'
import { mergeAssistant, ASSIST_MAX, makeTurnRecord } from '../src/collector.mjs'

let pass = 0, failn = 0
const ok = (n, c, e) => { if (c) { pass += 1; console.log('  PASS ' + n) } else { failn += 1; console.log('  FAIL ' + n + (e ? ' :: ' + e : '')) } }

console.log('[1] 空 L1 + 空 AGENTS：status 绿灯')
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-status-'))
  const P = path.join(root, 'memory')
  for (const d of ['buffer', 'memo', 'applied', 'backups', 'proposals']) fs.mkdirSync(path.join(P, d), { recursive: true })
  fs.writeFileSync(path.join(P, 'L1_CORE_MEMORY.md'), '')
  fs.writeFileSync(path.join(P, 'GLOBAL_L1_CORE.md'), '# GLOBAL\n- 全局\n')
  fs.writeFileSync(path.join(P, 'L0_RECENT.md'), '')
  fs.writeFileSync(path.join(P, 'L2_KNOWLEDGE.md'), '# L2\n')
  fs.writeFileSync(path.join(P, 'L3_ARCHIVE_MEMORY.md'), '# L3\n')
  fs.writeFileSync(path.join(P, 'temp_new_memory.log'), 'a\nb\n\nc\n')
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '')
  fs.writeFileSync(path.join(P, 'buffer', 's.jsonl'),
    JSON.stringify({ seq: 1, origin: 'manual', dedupeKey: 's:1', user: 'x' }) + '\n' +
    JSON.stringify({ seq: 2, origin: 'auto_turn', dedupeKey: 's:2', user: 'y' }) + '\n')
  const st = layerStatus(root)
  ok('health.ok 为 true', st.health.ok === true, JSON.stringify(st.health))
  ok('0 error / 0 warn', st.health.issues.length === 0, JSON.stringify(st.health.issues))
  ok('不再返回 onboarding', !('onboarding' in st))
  ok('不再有旧 L1_SECTION_MISSING/AGENTS_NO_MARKER', !JSON.stringify(st.health.issues).includes('L1_SECTION') && !JSON.stringify(st.health.issues).includes('AGENTS_NO'))
  ok('global 反映注入文件', st.global.injected === true && st.global.bytes > 0, JSON.stringify(st.global))
  ok('L1 0 字节不报错', st.l1.bytes === 0 && st.l1.over === false)
  ok('buffer.legacy 计数=3', st.buffer.legacy === 3, JSON.stringify(st.buffer))
  ok('buffer manual/auto', st.buffer.manual === 1 && st.buffer.auto === 1)
}

console.log('[2] 多步助手文本：最终答复优先')
{
  const finalText = '最终答复'.repeat(70) // 280 字
  const trans = '我先查一下'.repeat(30) // 180 字
  const merged = mergeAssistant([trans, finalText])
  ok('最终答复完整保留', merged.includes(finalText.slice(0, 100)) && merged.endsWith(finalText.slice(-6)))
  ok('总长 ≤ ASSIST_MAX', merged.length <= ASSIST_MAX, `${merged.length} chars`)
  const rec = makeTurnRecord({ sessionId: 's', seq: 9, turn: 1, user: '问题', assistant: merged })
  ok('落盘 assistant ≤ 500 字', rec.assistant.length <= ASSIST_MAX)

  // 过渡语超长时，最终答复仍必须完整
  const longTrans = '过渡'.repeat(400)
  const m2 = mergeAssistant([longTrans, '结论很短'])
  ok('超长过渡语不吞结论', m2.endsWith('结论很短'), m2.slice(-20))
}

console.log(`\n${pass} 通过，${failn} 失败`)
process.exit(failn ? 1 : 0)
