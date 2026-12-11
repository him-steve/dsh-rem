// 造「老用户迁移」现场：空 DSH_HOME 里放 3 个 48 小时前的合成会话
import fs from 'node:fs'
import path from 'node:path'

export function seedOldSessions(home, n = 3, wsRoot = null) {
  // 方案 A：扫描默认只看当前工作区自己的会话目录，所以造数据时要按工作区编码目录放
  const enc = wsRoot ? '--' + wsRoot.replace(/[\\/:]/g, '-') + '--' : '--ws-old--'
  const base = path.join(home, 'sessions', enc)
  const t = (Date.now() - 48 * 3600 * 1000) / 1000
  for (let i = 0; i < n; i++) {
    const sid = 'sess-' + i
    const d = path.join(base, sid)
    fs.mkdirSync(d, { recursive: true })
    const lines = [
      JSON.stringify({ type: 'session', id: sid, createdAt: 1700000000000 }),
      JSON.stringify({ type: 'user/message', seq: 1, time: 1700000000000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '老对话 ' + i + '：之前问过路由器的事' }] } }),
      JSON.stringify({ type: 'assistant/message', seq: 2, time: 1700000001000, data: { message: { content: [{ type: 'text', text: '答：换成 192.0.2.1。' }] } } }),
    ]
    const f = path.join(d, sid + '.jsonl')
    fs.writeFileSync(f, lines.join('\n') + '\n')
    try { fs.utimesSync(f, t, t) } catch {}
  }
  return path.join(home, 'sessions')
}
