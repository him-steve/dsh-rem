// dsh-memory-layers · P5 client (DeepSeek Harness Web GUI)
//
// 极简中控台 + 二级档案视图。默认只看得到：状态一句话、万能搜索、4 个按钮。
// 所有明细（L2 卡片墙 / 提案 Diff / 缓冲流水 / 设置）收进二级视图。
// 禁止 backdrop-filter 与常驻循环动画；只用实底色、1px 细线、留白。
// [dsh-managed] 2026-12-11 P5

window.__ModuleLoader__.load({
  id: 'dsh-rem',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const C = {
      panel: 'rgba(14,18,28,.97)',
      surface: 'rgba(22,27,38,.72)',
      surface2: 'rgba(30,37,51,.55)',
      line: 'rgba(125,211,252,.14)',
      line2: 'rgba(255,255,255,.07)',
      fg: '#e6edf7',
      fg2: 'rgba(230,237,247,.62)',
      fg3: 'rgba(230,237,247,.38)',
      accent: '#7dd3fc',
      green: '#4fd1c5',
      amber: '#f6ad55',
      red: '#fc8181',
      violet: '#b794f4',
      mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    }

    const CSS = `
.ml5-scroll::-webkit-scrollbar { width: 8px; height: 8px }
.ml5-scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,.14); border-radius: 8px }
.ml5-cap { cursor: pointer; transition: border-color .15s, background .15s; }
.ml5-cap:hover { border-color: rgba(125,211,252,.45) !important; background: rgba(125,211,252,.07) !important; }
.ml5-btn { transition: border-color .15s, background .15s; cursor: pointer; }
.ml5-btn:hover { border-color: rgba(125,211,252,.4) !important; background: rgba(125,211,252,.06) !important; }
.ml5-tab { transition: background .15s, color .15s; cursor: pointer; }
.ml5-tab:hover { background: rgba(255,255,255,.05) !important; }
.ml5-ghost { cursor: pointer; opacity: .55; transition: opacity .15s, color .15s; }
.ml5-ghost:hover { opacity: 1; color: #e6edf7 !important; }
.ml5-md ul { margin: 4px 0; padding-left: 16px; }
.ml5-md li { margin: 1px 0; }
.ml5-md code { font-family: ${C.mono}; font-size: 11px; padding: 0 4px; border-radius: 4px; background: rgba(255,255,255,.08); color: #9ae6b4; }
.ml5-md table { border-collapse: collapse; margin: 4px 0; font-size: 11.5px; }
.ml5-md th, .ml5-md td { border: 1px solid rgba(255,255,255,.12); padding: 2px 8px; text-align: left; }
.ml5-md th { background: rgba(255,255,255,.05); color: rgba(230,237,247,.8); }
`

    // ── transport ──────────────────────────────────────────────────────
    async function api(path, opts) {
      const init = Object.assign({ headers: { 'content-type': 'application/json' } }, opts || {})
      if (init.body && typeof init.body !== 'string') init.body = JSON.stringify(init.body)
      const res = await fetch('/memory-api/' + path, init)
      let data = null
      try { data = await res.json() } catch { data = null }
      if (!res.ok || (data && data.ok === false)) throw new Error((data && data.error) || ('HTTP ' + res.status))
      return data
    }

    const bytes = (n) => (n >= 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B')
    const clamp = (s, n) => (String(s || '').length > n ? String(s).slice(0, n) + '…' : String(s || ''))
    const listOf = (v, key) => (Array.isArray(v) ? v : (v && Array.isArray(v[key]) ? v[key] : (v && Array.isArray(v.items) ? v.items : [])))
    const NL = String.fromCharCode(10)

    function fmtShort(iso) {
      if (!iso) return ''
      const d = new Date(iso)
      if (isNaN(d.getTime())) return ''
      const now = new Date()
      const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
      if (d.toDateString() === now.toDateString()) return '今天 ' + hm
      return (d.getMonth() + 1) + '-' + String(d.getDate()).padStart(2, '0') + ' ' + hm
    }

    // ── hud store (capsule → overlay) ──────────────────────────────────
    const hud = {
      open: false,
      subs: new Set(),
      set(v) { this.open = !!v; for (const fn of this.subs) { try { fn() } catch { /* noop */ } } },
    }
    function useHud() {
      const [, bump] = useState(0)
      useEffect(() => {
        const fn = () => bump((x) => x + 1)
        hud.subs.add(fn)
        return () => hud.subs.delete(fn)
      }, [])
      return hud
    }

    function useStatus(active = true) {
      const [st, setSt] = useState(null)
      const [err, setErr] = useState('')
      const load = useCallback(async () => {
        try { const v = await api('status'); setSt(v); setErr('') } catch (e) { setErr(String((e && e.message) || e)) }
      }, [])
      useEffect(() => {
        load()
        if (!active) return undefined
        const t = setInterval(load, 45000)
        return () => clearInterval(t)
      }, [load, active])
      return { st, err, reload: load }
    }

    function ErrorBoundary({ children }) {
      const [err, setErr] = useState(null)
      useEffect(() => {
        const on = (e) => {
          const raw = String((e && e.message) || (e && e.error && e.error.message) || '')
          // ResizeObserver loop 是浏览器布局抖动告警，不代表面板出错，忽略以免误报。
          if (!raw || /ResizeObserver loop|Script error\.?/i.test(raw)) return
          setErr(raw)
        }
        window.addEventListener('error', on)
        return () => window.removeEventListener('error', on)
      }, [])
      if (err) return h('div', { style: { padding: 14, color: C.red, fontSize: 12 } }, '记忆面板异常：' + err)
      return children
    }

    function Toast({ toast }) {
      if (!toast) return null
      const color = toast.kind === 'error' ? C.red : C.green
      return h('div', { style: { position: 'absolute', left: '50%', bottom: 18, transform: 'translateX(-50%)', padding: '8px 14px', borderRadius: 10, fontSize: 12, color, background: 'rgba(14,18,28,.98)', border: '1px solid ' + color + '55', boxShadow: '0 8px 24px rgba(0,0,0,.4)', maxWidth: '86%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, toast.t)
    }

    // ── shared bits ────────────────────────────────────────────────────
    const card = { background: C.surface, border: '1px solid ' + C.line2, borderRadius: 14 }
    const btn = (color) => ({ cursor: 'pointer', padding: '6px 12px', borderRadius: 9, fontSize: 12, color, background: color + '12', border: '1px solid ' + color + '40' })
    const inputStyle = { width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 10, border: '1px solid ' + C.line2, background: 'rgba(0,0,0,.22)', color: C.fg, fontSize: 13, outline: 'none' }

    function KindBadge({ kind }) {
      const map = { REPLACE: C.amber, ADD: C.green, MERGE: C.accent, ARCHIVE: C.violet, 知识: C.accent, 档案: C.fg2, 原文: C.amber, 对话: C.green }
      return h('span', { style: { fontSize: 10.5, padding: '1px 6px', borderRadius: 5, color: map[kind] || C.fg2, border: '1px solid ' + (map[kind] || C.fg3) + '55' } }, kind)
    }

    function Capsule() {
      const { st } = useStatus(true)
      const hd = useHud()
      const over = !!(st && st.l1 && st.l1.over)
      const title = st
        ? '缓冲 ' + (st.bufferTotal || 0) + ' 条 · 提案 ' + (st.proposalsCount || 0) + ' 个 · 指令空间 ' + (st.l1 ? st.l1.budget : 0) + '/' + (st.l1 ? st.l1.limit : 1800) + ' B'
        : '记忆系统'
      return h('button', {
        className: 'ml5-cap', title, onClick: () => hd.set(true),
        style: { display: 'flex', alignItems: 'center', gap: 7, padding: '7px 12px', borderRadius: 10, cursor: 'pointer', background: 'rgba(255,255,255,.02)', border: '1px solid ' + C.line2, color: C.fg },
      }, h('span', { style: { color: over ? C.amber : C.green, fontSize: 13, lineHeight: 1 } }, '●'), h('span', { style: { fontSize: 12.5, letterSpacing: '.01em' } }, '记忆在线'))
    }

    function Overlay() {
      const hd = useHud()
      useEffect(() => {
        if (!hd.open) return undefined
        const onKey = (e) => { if (e.key === 'Escape') hd.set(false) }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [hd.open])
      if (!hd.open) return null
      return h('div', {
        style: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 2147482990, background: 'rgba(2,6,14,.45)' },
        onClick: () => hd.set(false),
      },
      h('div', {
        style: { position: 'absolute', top: 46, right: 0, bottom: 0, zIndex: 2147483000, width: 520, maxWidth: '94vw', background: C.panel, borderLeft: '1px solid rgba(125,211,252,.22)', boxShadow: '-20px 0 48px rgba(0,0,0,.45)', display: 'flex', flexDirection: 'column' },
        onClick: (e) => e.stopPropagation(),
      },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '12px 18px 10px', borderBottom: '1px solid ' + C.line2 } },
        h('button', {
          className: 'ml5-ghost', title: '关闭（Esc）', onClick: () => hd.set(false),
          style: { background: 'none', border: '1px solid ' + C.line2, borderRadius: 8, padding: '2px 8px', fontSize: 14, color: C.fg2, lineHeight: 1.3, cursor: 'pointer' },
        }, '✕'),
        h('div', { style: { fontSize: 13.5, color: C.fg } }, '记忆面板')),
      h(ConsoleShell, { embedded: false })))
    }

    function Panel(props) {
      const hd = useHud()
      return h('div', { style: Object.assign({ height: '100%', minHeight: 420, overflow: 'hidden' }, card) },
        h(ConsoleShell, { embedded: true }))
    }

    // ── shell ──────────────────────────────────────────────────────────
    function ConsoleShell({ embedded }) {
      const { st, err, reload } = useStatus(true)
      const [view, setView] = useState('home')
      const [toast, setToast] = useState(null)
      const say = useCallback((t, kind) => {
        setToast({ t, kind: kind || 'ok', at: Date.now() })
        setTimeout(() => setToast(null), 3200)
      }, [])
      let body
      if (err && !st) body = h('div', { style: { padding: 24, color: C.red, fontSize: 12.5 } }, '连不上记忆服务：' + err)
      else if (!st) body = h('div', { style: { padding: 24, color: C.fg3, fontSize: 12.5 } }, '加载中…')
      else if (view === 'home') body = h(Home, { st, reload, say, onOpen: setView, embedded })
      else if (view === 'l1') body = h(L1Editor, { say, onBack: () => setView('home') })
      else body = h(Advanced, { section: view, st, reload, say, onBack: () => setView('home'), onSection: setView })
      return h('div', { style: { position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: embedded ? 'rgba(12,15,23,.86)' : 'transparent' } },
        h('div', { className: 'ml5-scroll', style: { flex: 1, overflow: 'auto', minHeight: 0 } }, body),
        h(Toast, { toast }))
    }

    // ── 本次整理战报 ───────────────────────────────────────────────────
    const OP_LABEL = { add: '新增', replace: '替换', merge: '合并', archive: '归档' }

    function DreamReport({ report, onClose }) {
      const ops = report.ops || []
      const counts = report.counts || {}
      const countText = [['manual', '手动'], ['auto', '自动'], ['legacy', '旧缓冲'], ['extra', '额外']]
        .filter(([k]) => Number(counts[k] || 0) > 0)
        .map(([k, label]) => label + ' ' + counts[k]).join(' · ')
      return h('div', { style: Object.assign({}, card, { padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }) },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('div', { style: { fontSize: 12.5, color: C.fg, fontWeight: 600 } }, '🧾 本次整理战报'),
          h('div', { style: { fontSize: 10.5, color: C.fg3 } }, fmtShort(report.at)),
          h('div', { style: { flex: 1 } }),
          h('button', { className: 'ml5-ghost', onClick: onClose, title: '关闭战报', style: { background: 'none', border: 'none', color: C.fg3, fontSize: 13, padding: '2px 4px', cursor: 'pointer' } }, '✕')),
        h('div', { style: { fontSize: 11.5, color: C.fg2 } },
          report.consumed > 0
            ? '消化 ' + report.consumed + ' 条对话素材' + (countText ? '（' + countText + '）' : '')
            : (report.note || '没有待消化素材')),
        ops.length === 0
          ? h('div', { style: { fontSize: 12, color: C.fg3, padding: '2px 0' } },
              report.consumed > 0 ? '已深度分析 ' + report.consumed + ' 条素材，无新长期结论需写入' : '本次没有可整理的内容')
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              ops.map((op, i) => h('div', { key: i, style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 8px', borderRadius: 8, background: 'rgba(255,255,255,.025)', border: '1px solid ' + C.line } },
                h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                  h('span', { style: { fontSize: 10.5, color: C.accent, border: '1px solid ' + C.line2, borderRadius: 5, padding: '0 5px' } }, OP_LABEL[op.kind] || op.kind),
                  h('span', { style: { fontSize: 11, color: C.fg3 } }, op.section || '')),
                (op.oldLines || []).map((l, j) => h('div', { key: 'o' + j, style: { fontSize: 11.5, color: C.red, textDecoration: 'line-through', wordBreak: 'break-word' } }, '− ' + l)),
                h('div', { style: { fontSize: 11.5, color: C.green, wordBreak: 'break-word' } }, '+ ' + (op.text || '')))),
              h('div', { style: { fontSize: 10.5, color: C.fg3 } },
                report.committed
                  ? '已自动落盘（快照 ' + (String(report.committed.backup || '').split(/[\\/]/).pop() || '') + '）'
                  : '未落盘：生成提案待确认')),
      )
    }

    // ── home ───────────────────────────────────────────────────────────
    function Home({ st, reload, say, onOpen, embedded }) {
      const [q, setQ] = useState('')
      const [hits, setHits] = useState(null)
      const [searching, setSearching] = useState(false)
      const [confirmUndo, setConfirmUndo] = useState(false)
      const [busy, setBusy] = useState('')
      const [report, setReport] = useState(null)
      const [onboard, setOnboard] = useState(null)
      useEffect(() => {
        let alive = true
        api('onboard').then((r) => { if (alive) setOnboard(r) }).catch(() => {})
        return () => { alive = false }
      }, [])
      const l1 = st.l1 || {}
      const limit = l1.limit || 1800
      const used = l1.budget || 0
      const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100))
      const total = st.bufferTotal || 0
      const threshold = (st.autoDream && st.autoDream.threshold) || 20
      const lastAt = st.lastDreamAt
      const sentence = lastAt ? '已默默记住 ' + total + ' 段对话 · 上次整理：' + fmtShort(lastAt) : '已默默记住 ' + total + ' 段对话 · 攒够 ' + threshold + ' 条自动整理'

      const runSearch = async () => {
        const query = q.trim()
        if (!query) { setHits(null); return }
        setSearching(true)
        try { setHits(listOf(await api('search?q=' + encodeURIComponent(query)), 'hits')) } catch (e) { say(String((e && e.message) || e), 'error') }
        setSearching(false)
      }
      const act = async (name, fn) => {
        setBusy(name)
        try { const r = await fn(); await reload(); return r } catch (e) { say(String((e && e.message) || e), 'error') } finally { setBusy('') }
      }

      const runOnboard = async () => {
        const r = await act('onboard', () => api('onboard', { method: 'POST', body: { maxSessions: 5 } }))
        if (r) {
          setOnboard((prev) => Object.assign({}, prev || {}, r))
          say('已导入 ' + r.imported + ' 个历史会话' + (r.remaining ? '，剩余 ' + r.remaining + ' 个' : '，历史会话已全部导入'))
        }
      }

      const job = (onboard && onboard.job) || null
      const jobRunning = Boolean(job && job.active && job.state === 'running')
      const jobError = Boolean(job && job.state === 'error')
      const onboardRemaining = Number(onboard && onboard.remaining) || 0
      const prevJob = useRef(null)
      useEffect(() => {
        if (!jobRunning) return undefined
        const t = setInterval(() => { api('onboard').then((r) => setOnboard(r)).catch(() => {}) }, 2000)
        return () => clearInterval(t)
      }, [jobRunning])
      useEffect(() => {
        const s = job && job.state
        const was = prevJob.current
        prevJob.current = s
        if (was === 'running' && s === 'done') {
          say('历史提炼完成：共 ' + (job.processed || 0) + ' 个会话，沉淀 ' + (job.distilledOps || 0) + ' 条结论', 'ok')
          reload()
        }
      }, [job && job.state])

      const runAuto = async () => {
        const r = await act('auto', () => api('onboard', { method: 'POST', body: { mode: 'auto', batchSize: 5 } }))
        if (r) {
          setOnboard((prev) => Object.assign({}, prev || {}, { job: r.job }))
          if (!r.ok) say(r.error || '启动失败', 'error')
          else say('已开始后台分批提炼；关掉窗口或重启也会断点续跑', 'ok')
        }
      }
      const runPause = async () => {
        const r = await act('pause', () => api('onboard', { method: 'POST', body: { mode: 'pause' } }))
        if (r) {
          setOnboard((prev) => Object.assign({}, prev || {}, { job: r.job }))
          say('已暂停；当前批落盘后停止', 'ok')
        }
      }

      const bigBtn = (key, icon, title, sub, onClick, disabled) => h('button', {
        key, className: 'ml5-btn', onClick: disabled ? undefined : onClick,
        style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, padding: '16px 16px 14px', borderRadius: 14, textAlign: 'left', border: '1px solid ' + C.line2, background: disabled ? 'rgba(255,255,255,.015)' : C.surface, opacity: disabled ? 0.45 : 1, cursor: disabled ? 'default' : 'pointer', minHeight: 92 },
      }, h('div', { style: { fontSize: 18, lineHeight: 1 } }, icon), h('div', { style: { fontSize: 13.5, color: C.fg } }, title), h('div', { style: { fontSize: 11.5, color: C.fg3 } }, sub))

      return h('div', { style: { padding: embedded ? '20px 20px 22px' : '6px 18px 22px', display: 'flex', flexDirection: 'column', gap: 16 } },
        // 顶部氛围区
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: C.fg2 } },
            h('span', { style: { color: C.green, fontSize: 12 } }, '●'),
            h('span', null, st.autoDreamEnabled ? '记忆引擎运行中 · 自动整理已开启' : '记忆引擎运行中 · 手动模式')),
          h('div', { style: { fontSize: 15, color: C.fg, letterSpacing: '.01em' } }, sentence),
          h('div', { title: used + ' / ' + limit + ' B', style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 2 } },
            h('div', { style: { flex: 1, height: 3, borderRadius: 3, background: 'rgba(255,255,255,.08)', overflow: 'hidden' } },
              h('div', { style: { width: pct + '%', height: '100%', background: pct >= 100 ? C.amber : C.accent, borderRadius: 3 } })),
            h('span', { style: { fontSize: 11, color: C.fg3, whiteSpace: 'nowrap' } }, '我的指令空间 ' + pct + '%'))),

        // 万能搜索
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          h('input', {
            value: q, placeholder: '搜一搜 AI 记住了什么（知识、档案、对话原文）...',
            onChange: (e) => setQ(e.target.value), onKeyDown: (e) => { if (e.key === 'Enter') runSearch() },
            style: Object.assign({}, inputStyle, { padding: '13px 14px', fontSize: 13.5, borderRadius: 12 }),
          }),
          hits === null ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            searching ? h('div', { style: { fontSize: 12, color: C.fg3 } }, '搜索中…') : null,
            hits.length === 0 ? h('div', { style: { fontSize: 12, color: C.fg3, padding: '4px 2px' } }, '没有找到相关内容') :
              hits.slice(0, 8).map((x, i) => h('div', { key: i, style: Object.assign({}, card, { padding: '9px 12px', display: 'flex', gap: 8, alignItems: 'flex-start' }) },
                h(KindBadge, { kind: x.kind || '档案' }),
                h('div', { style: { flex: 1, minWidth: 0 } },
                  h('div', { style: { fontSize: 12, color: C.fg, whiteSpace: 'normal', wordBreak: 'break-word' } }, clamp(x.text || '', 200)),
                  h('div', { style: { fontSize: 10.5, color: C.fg3, marginTop: 2, fontFamily: C.mono } }, (x.file || '') + (x.line ? ':' + x.line : ''))))))),

        // 4 个功能按钮
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 } },
          bigBtn('l1', '✏️', '我的核心指令', used + ' / ' + limit + ' B', () => onOpen('l1')),
          bigBtn('dream', '⚡', '立即整理一次', busy === 'dream' ? '整理中…' : (total ? total + ' 条待消化' : '暂无新内容'), async () => {
            const r = await act('dream', () => api('dream', { method: 'POST', body: {} }))
            if (r) {
              const ops = Array.isArray(r.ops) ? r.ops : []
              const counts = r.counts || {}
              const consumed = Number.isFinite(Number(r.consumed)) ? Number(r.consumed) : (Number(counts.manual || 0) + Number(counts.auto || 0))
              setReport({ at: Date.now(), ops, counts, consumed, committed: r.committed || null, note: r.note || '' })
              const n = ops.length
              say(r.note || (n === 0 ? '已分析：没有新的长期结论' : (r.committed ? '已整理：' + n + ' 条结论' : '已生成提案：' + n + ' 条，待确认')))
            }
          }, busy === 'dream'),
          bigBtn('undo', '↩', '撤销上次改动', !st.hasUndoableBackup ? '没有可撤销的快照' : (confirmUndo ? '再点一次确认撤销' : '回到上一次整理前'), async () => {
            if (!st.hasUndoableBackup) return
            if (!confirmUndo) { setConfirmUndo(true); setTimeout(() => setConfirmUndo(false), 4000); return }
            setConfirmUndo(false)
            const r = await act('undo', () => api('undo-last', { method: 'POST', body: {} }))
            if (r) say('已撤销 ' + r.undoOf)
          }, !st.hasUndoableBackup),
          bigBtn('backup', '💾', '立即快照备份', (st.backupsCount || 0) + ' 个快照', async () => {
            const r = await act('backup', () => api('backup', { method: 'POST', body: {} }))
            if (r) say('快照完成：' + r.stamp)
          })),

        // 冷启动：后台提炼中 / 中断可续 / 待导入（全部完成后整块隐藏）
        jobRunning
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '11px 12px', borderRadius: 10, background: 'rgba(183,148,244,.06)', border: '1px solid rgba(183,148,244,.25)', fontSize: 12, color: C.fg2 } },
            h('div', null, '正在后台分批提炼：' + (job.processed || 0) + ' / ' + (job.total || onboardRemaining) + ' 个会话 · 已沉淀 ' + (job.distilledOps || 0) + ' 条结论'),
            h('div', { style: { height: 4, borderRadius: 4, background: 'rgba(255,255,255,.08)', overflow: 'hidden' } },
              h('div', { style: { width: Math.min(100, Math.round(((job.processed || 0) / Math.max(1, job.total || onboardRemaining || 1)) * 100)) + '%', height: '100%', background: C.violet, borderRadius: 4 } })),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
              h('span', { style: { flex: 1, fontSize: 11.5, color: C.fg3 } }, '关掉窗口或重启也会断点续传'),
              h('button', {
                className: 'ml5-btn', disabled: busy === 'pause', onClick: busy === 'pause' ? undefined : runPause,
                style: { padding: '5px 10px', borderRadius: 8, border: '1px solid rgba(255,255,255,.15)', background: 'rgba(255,255,255,.04)', color: C.fg2, fontSize: 11.5, opacity: busy === 'pause' ? 0.6 : 1 },
              }, busy === 'pause' ? '暂停中…' : '暂停')))
          : (jobError || (job && job.state === 'paused'))
            ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 10, background: 'rgba(246,173,85,.06)', border: '1px solid rgba(246,173,85,.25)', fontSize: 12, color: C.amber } },
              h('span', { style: { flex: 1, whiteSpace: 'normal', wordBreak: 'break-word' } }, jobError ? '提炼中断：' + (job.error || '未知错误') : '已暂停：' + (job.processed || 0) + ' / ' + (job.total || 0) + ' 个会话，已沉淀 ' + (job.distilledOps || 0) + ' 条'),
              h('button', {
                className: 'ml5-btn', disabled: busy === 'auto', onClick: busy === 'auto' ? undefined : runAuto,
                style: { padding: '5px 10px', borderRadius: 8, border: '1px solid rgba(246,173,85,.35)', background: 'rgba(246,173,85,.10)', color: C.amber, fontSize: 11.5, whiteSpace: 'nowrap', opacity: busy === 'auto' ? 0.6 : 1 },
              }, busy === 'auto' ? '启动中…' : '继续未完成整理'))
            : (onboardRemaining > 0
              ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px', borderRadius: 10, background: 'rgba(183,148,244,.06)', border: '1px solid rgba(183,148,244,.25)', fontSize: 12, color: C.fg2, flexWrap: 'wrap' } },
                h('span', { style: { flex: 1, minWidth: 160 } }, '发现 ' + onboardRemaining + ' 个历史会话还没导入（分批提炼，不占对话上下文）'),
                h('button', {
                  className: 'ml5-btn', disabled: busy === 'auto', onClick: busy === 'auto' ? undefined : runAuto,
                  style: { padding: '6px 10px', borderRadius: 8, border: '1px solid rgba(183,148,244,.45)', background: 'rgba(183,148,244,.16)', color: C.violet, fontSize: 12, whiteSpace: 'nowrap', opacity: busy === 'auto' ? 0.6 : 1 },
                }, busy === 'auto' ? '启动中…' : '✨ 一键提炼全部历史（' + onboardRemaining + ' 个会话）'),
                h('button', {
                  className: 'ml5-btn', disabled: busy === 'onboard', onClick: busy === 'onboard' ? undefined : runOnboard,
                  style: { padding: '6px 10px', borderRadius: 8, border: '1px solid rgba(255,255,255,.14)', background: 'rgba(255,255,255,.03)', color: C.fg2, fontSize: 11.5, whiteSpace: 'nowrap', opacity: busy === 'onboard' ? 0.6 : 1 },
                }, busy === 'onboard' ? '导入中…' : '只导 5 个'))
              : null),

        // 本次整理战报：常驻到手动关闭，不靠 3 秒 Toast
        report ? h(DreamReport, { report, onClose: () => setReport(null) }) : null,

        // 仅手动模式 + 有待审提案时才提示
        (!st.autoDreamEnabled && (st.proposalsCount || 0) > 0)
          ? h('button', { className: 'ml5-btn', onClick: () => onOpen('changes'), style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderRadius: 10, background: 'rgba(246,173,85,.06)', border: '1px solid rgba(246,173,85,.25)', color: C.amber, fontSize: 12 } },
            h('span', null, '有 ' + st.proposalsCount + ' 条待确认更改'), h('span', { style: { opacity: .8 } }, '查看 ›'))
          : null,

        // 底部入口
        h('button', { className: 'ml5-ghost', onClick: () => onOpen('knowledge'), style: { alignSelf: 'flex-start', background: 'none', border: 'none', color: C.fg3, fontSize: 12, padding: '4px 0' } },
          '📂 查看全部底层档案与高级设置 ›'))
    }

    // ── advanced ───────────────────────────────────────────────────────
    const TABS = [['knowledge', '知识库'], ['changes', '待审与变更'], ['buffer', '缓冲流水'], ['settings', '高级设置']]

    function Advanced({ section, st, reload, say, onBack, onSection }) {
      const tabs = TABS.map(([key, label]) => h('button', {
        key, className: 'ml5-tab', onClick: () => onSection(key),
        style: { flex: '1 1 0', padding: '8px 6px', borderRadius: 9, fontSize: 12, color: section === key ? C.fg : C.fg3, background: section === key ? 'rgba(125,211,252,.10)' : 'transparent', border: '1px solid ' + (section === key ? 'rgba(125,211,252,.35)' : 'transparent') },
      }, label))
      const title = { knowledge: '全部知识库', changes: '待审与变更记录', buffer: '缓冲流水明细', settings: '高级设置' }[section] || ''
      return h('div', { style: { padding: '16px 18px 20px', display: 'flex', flexDirection: 'column', gap: 12 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
          h('button', { className: 'ml5-ghost', onClick: onBack, style: { background: 'none', border: 'none', color: C.fg3, fontSize: 12 } }, '‹ 返回极简主页'),
          h('div', { style: { fontSize: 13.5, color: C.fg } }, title)),
        h('div', { style: { display: 'flex', gap: 6 } }, tabs),
        section === 'knowledge' ? h(Knowledge, { st, say, reload })
          : section === 'changes' ? h(Changes, { st, say, reload })
            : section === 'buffer' ? h(BufferView, { say, reload })
              : h(Settings, { st, say, reload }))
    }

    function Markdown({ text }) {
      const lines = String(text || '').split(NL)
      const out = []
      let i = 0
      const inline = (s) => {
        const parts = String(s).split(/(`[^`]*`|\*\*[^*]+\*\*)/g).filter((x) => x !== '')
        return parts.map((p, k) => {
          if (p.startsWith('`') && p.endsWith('`')) return h('code', { key: k }, p.slice(1, -1))
          if (p.startsWith('**') && p.endsWith('**')) return h('strong', { key: k }, p.slice(2, -2))
          return h('span', { key: k }, p)
        })
      }
      while (i < lines.length) {
        const line = lines[i]
        if (!line.trim()) { i += 1; continue }
        if (/^#{1,4}\s/.test(line)) { out.push(h('div', { key: i, style: { fontSize: 12.5, color: C.fg2, margin: '6px 0 2px', fontWeight: 600 } }, inline(line.replace(/^#{1,4}\s*/, '')))); i += 1; continue }
        if (line.trim().startsWith('|')) {
          const rows = []
          while (i < lines.length && lines[i].trim().startsWith('|')) { rows.push(lines[i]); i += 1 }
          const cells = rows.map((r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim()))
          const head = cells[0] || []
          const body = cells.filter((r, k) => k > 0 && !r.every((c) => /^:?-{2,}:?$/.test(c)))
          out.push(h('table', { key: 't' + i },
            h('thead', null, h('tr', null, head.map((c, k) => h('th', { key: k }, inline(c))))),
            h('tbody', null, body.map((r, k) => h('tr', { key: k }, r.map((c, j) => h('td', { key: j }, inline(c))))))))
          continue
        }
        if (/^\s*[-*]\s/.test(line)) {
          const items = []
          while (i < lines.length && /^\s*[-*]\s/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*]\s/, '')); i += 1 }
          out.push(h('ul', { key: 'u' + i }, items.map((t, k) => h('li', { key: k }, inline(t)))))
          continue
        }
        out.push(h('div', { key: i, style: { fontSize: 12, color: C.fg2, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, inline(line)))
        i += 1
      }
      return h('div', { className: 'ml5-md' }, out)
    }

    function Knowledge({ st, say, reload }) {
      const [secs, setSecs] = useState([])
      const [open, setOpen] = useState({})
      const [busy, setBusy] = useState('')
      const load = useCallback(async () => {
        try { setSecs(listOf(await api('sections'), 'sections')) } catch (e) { say(String((e && e.message) || e), 'error') }
      }, [say])
      useEffect(() => { load() }, [load])
      const archive = async (title, line) => {
        setBusy(title + '|' + line)
        try {
          await api('archive-l2', { method: 'POST', body: { section: title, anchor: String(line).replace(/^-\s*/, '') } })
          say('已移入 L3 档案')
          await Promise.all([load(), reload()])
        } catch (e) { say(String((e && e.message) || e), 'error') }
        setBusy('')
      }
      if (!secs.length) return h('div', { style: { fontSize: 12, color: C.fg3 } }, 'L2 暂无内容')
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        secs.map((s) => {
          const isOpen = !!open[s.title]
          const preview = (String(s.body || '').split(NL).find((l) => l.trim()) || '').replace(/^[-*]\s*/, '')
          return h('div', { key: s.title, style: Object.assign({}, card, { padding: '10px 12px' }) },
            h('div', { onClick: () => setOpen({ ...open, [s.title]: !isOpen }), style: { display: 'flex', alignItems: 'baseline', gap: 8, cursor: 'pointer' } },
              h('div', { style: { fontSize: 13, color: C.fg } }, s.title),
              h('div', { style: { fontSize: 10.5, color: C.fg3 } }, (s.lines || 0) + ' 行'),
              h('div', { style: { flex: 1, minWidth: 0, fontSize: 11, color: C.fg3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, isOpen ? '' : clamp(preview, 60)),
              h('div', { style: { fontSize: 10.5, color: C.fg3 } }, isOpen ? '▾' : '▸')),
            isOpen ? h('div', { style: { marginTop: 10, borderTop: '1px solid ' + C.line2, paddingTop: 8 } },
              String(s.body || '').split(NL).map((line, k) => (line.trim() ? h('div', { key: k, style: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '2px 0' } },
                h('div', { style: { flex: 1, minWidth: 0 } }, h(Markdown, { text: line })),
                h('button', { className: 'ml5-ghost', title: '移入 L3 档案（可撤销）', onClick: () => archive(s.title, line), style: { background: 'none', border: 'none', fontSize: 11, color: C.fg3 } }, busy === s.title + '|' + line ? '…' : '✕')) : null)),
              h('button', { className: 'ml5-ghost', onClick: () => archive(s.title, preview), style: { background: 'none', border: '1px solid ' + C.line2, borderRadius: 8, padding: '3px 8px', fontSize: 10.5, color: C.fg3, marginTop: 6 } }, '归档首行')) : null)
        }))
    }

    function OpRow({ op }) {
      const kind = String(op.kind || '').toUpperCase()
      return h('div', { style: { padding: '7px 0', borderTop: '1px solid ' + C.line2 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 } },
          h(KindBadge, { kind }),
          h('span', { style: { fontSize: 11, color: C.fg3 } }, '§ ' + (op.section || ''))),
        (op.oldLines || []).map((l, k) => h('div', { key: 'o' + k, style: { fontSize: 11.5, color: C.red, background: 'rgba(252,129,129,.08)', borderLeft: '2px solid rgba(252,129,129,.5)', padding: '3px 8px', margin: '2px 0', textDecoration: 'line-through' } }, l)),
        (kind === 'ADD' || kind === 'REPLACE' || kind === 'MERGE') && op.text
          ? h('div', { style: { fontSize: 11.5, color: C.green, background: 'rgba(104,211,145,.09)', borderLeft: '2px solid rgba(104,211,145,.5)', padding: '3px 8px', margin: '2px 0' } }, op.text)
          : null)
    }

    function ProposalCard({ p, say, reload }) {
      const [busy, setBusy] = useState('')
      const run = async (fn, msg) => {
        setBusy('x')
        try { await fn(); say(msg); await reload() } catch (e) { say(String((e && e.message) || e), 'error') }
        setBusy('')
      }
      return h('div', { style: Object.assign({}, card, { padding: '12px 13px' }) },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('div', { style: { fontSize: 12, color: C.fg } }, '待审提案'),
          h('div', { style: { flex: 1, minWidth: 0, fontSize: 10.5, color: C.fg3, fontFamily: C.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p.name),
          p.digest ? h('div', { style: { fontSize: 10, color: C.fg3, fontFamily: C.mono } }, String(p.digest).slice(0, 8)) : null),
        h('div', { style: { fontSize: 10.5, color: C.fg3, margin: '4px 0 2px' } }, '红 = 将被替换/移出的旧行，绿 = 写入的新行'),
        (p.ops || []).length ? (p.ops || []).map((op, i) => h(OpRow, { key: i, op })) : h('div', { style: { fontSize: 11.5, color: C.fg3, padding: '6px 0' } }, '（这条提案没有结构化 ops，只能看素材摘要）'),
        h('div', { style: { display: 'flex', gap: 8, marginTop: 9 } },
          h('button', { className: 'ml5-btn', disabled: busy === 'x', onClick: () => run(() => api('proposals/apply', { method: 'POST', body: { file: p.name } }), '已落盘'), style: btn(C.green) }, '✓ 批准落盘'),
          h('button', { className: 'ml5-btn', disabled: busy === 'x', onClick: () => run(() => api('proposals/discard', { method: 'POST', body: { name: p.name } }), '已丢弃提案'), style: btn(C.red) }, '✕ 丢弃提案')))
    }

    function Changes({ st, say, reload }) {
      const [confirm, setConfirm] = useState('')
      const proposals = listOf(st.proposals, 'proposals')
      const backups = listOf(st.backups, 'backups')
      const restore = async (name) => {
        if (confirm !== name) { setConfirm(name); setTimeout(() => setConfirm(''), 4000); return }
        try { await api('restore', { method: 'POST', body: { stamp: name } }); say('已回滚到 ' + name); await reload() } catch (e) { say(String((e && e.message) || e), 'error') }
        setConfirm('')
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h('div', { style: { fontSize: 12, color: C.fg2 } }, proposals.length ? '待审提案（' + proposals.length + '）' : '暂无待审提案'),
        proposals.map((p, i) => h(ProposalCard, { key: i, p, say, reload })),
        h('div', { style: { fontSize: 12, color: C.fg2, marginTop: 6 } }, '时光机 · 快照（' + backups.length + '）'),
        backups.slice(0, 12).map((b) => h('div', { key: b.stamp, style: Object.assign({}, card, { padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 10 }) },
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontSize: 11.5, color: C.fg, fontFamily: C.mono } }, b.stamp),
            h('div', { style: { fontSize: 10.5, color: C.fg3 } }, b.files + ' 个文件 · ' + bytes(b.bytes))),
          h('button', { className: 'ml5-btn', onClick: () => restore(b.stamp), style: btn(confirm === b.stamp ? C.amber : C.fg3) }, confirm === b.stamp ? '确认回滚' : '回滚'))))
    }

    function BufferView({ say, reload }) {
      const [rows, setRows] = useState([])
      const [text, setText] = useState('')
      const [busy, setBusy] = useState('')
      const load = useCallback(async () => {
        try { setRows(listOf(await api('buffer'), 'records')) } catch (e) { say(String((e && e.message) || e), 'error') }
      }, [say])
      useEffect(() => { load() }, [load])
      const del = async (id) => {
        setBusy(id)
        try { await api('buffer/delete', { method: 'POST', body: { id } }); say('已删除缓冲记录'); await Promise.all([load(), reload()]) } catch (e) { say(String((e && e.message) || e), 'error') }
        setBusy('')
      }
      const append = async () => {
        const t = text.trim()
        if (!t) return
        try { await api('append', { method: 'POST', body: { text: t } }); setText(''); say('已记一条手动结论'); await Promise.all([load(), reload()]) } catch (e) { say(String((e && e.message) || e), 'error') }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('textarea', { value: text, onChange: (e) => setText(e.target.value), placeholder: '手动记一条值得长期记住的结论…', rows: 2, style: Object.assign({}, inputStyle, { resize: 'vertical', fontFamily: 'inherit' }) }),
        h('button', { className: 'ml5-btn', onClick: append, style: Object.assign(btn(C.accent), { alignSelf: 'flex-start' }) }, '记一条'),
        rows.length === 0 ? h('div', { style: { fontSize: 12, color: C.fg3, marginTop: 6 } }, '缓冲是空的') : rows.map((r) => h('div', { key: r.id, style: Object.assign({}, card, { padding: '8px 12px', display: 'flex', gap: 8, alignItems: 'flex-start' }) },
          h(KindBadge, { kind: r.origin === 'manual' ? '手记' : '自动' }),
          h('div', { style: { flex: 1, minWidth: 0, fontSize: 11.5, color: C.fg2, whiteSpace: 'normal', wordBreak: 'break-word' } }, clamp(r.preview, 180)),
          h('button', { className: 'ml5-ghost', onClick: () => del(r.id), style: { background: 'none', border: 'none', fontSize: 11, color: C.fg3 } }, busy === r.id ? '…' : '✕'))))
    }

    function Settings({ st, say, reload }) {
      const [threshold, setThreshold] = useState(String((st.autoDream && st.autoDream.threshold) || 20))
      const toggle = async () => {
        try { await api('config', { method: 'POST', body: { autoApply: !st.autoDreamEnabled } }); say(!st.autoDreamEnabled ? '已切回全自动整理' : '已切换为手动确认'); await reload() } catch (e) { say(String((e && e.message) || e), 'error') }
      }
      const saveThreshold = async () => {
        try { await api('config', { method: 'POST', body: { autoDreamThreshold: Number(threshold) } }); say('阈值已保存'); await reload() } catch (e) { say(String((e && e.message) || e), 'error') }
      }
      const exportAgents = async () => {
        try { const r = await api('export-agents', { method: 'POST', body: {} }); say('已导出：' + r.file) } catch (e) { say(String((e && e.message) || e), 'error') }
      }
      const row = (label, node) => h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 0', borderBottom: '1px solid ' + C.line2 } },
        h('div', { style: { fontSize: 12, color: C.fg2 } }, label), node)
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        row('全自动整理', h('button', { className: 'ml5-btn', onClick: toggle, style: btn(st.autoDreamEnabled ? C.green : C.fg3) }, st.autoDreamEnabled ? '已开启（点此切手动）' : '手动模式（点此开自动）')),
        row('自动整理阈值', h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h('input', { value: threshold, onChange: (e) => setThreshold(e.target.value.replace(/[^0-9]/g, '')), style: { width: 64, padding: '5px 8px', borderRadius: 8, border: '1px solid ' + C.line2, background: 'rgba(0,0,0,.22)', color: C.fg, fontSize: 12 } }),
          h('button', { className: 'ml5-btn', onClick: saveThreshold, style: btn(C.accent) }, '保存'))),
        row('导出手册', h('button', { className: 'ml5-btn', onClick: exportAgents, style: btn(C.fg3) }, '导出 AGENTS.md')),
        row('L1 / GLOBAL', h('span', { style: { fontSize: 11.5, color: C.fg3, fontFamily: C.mono } }, (st.l1 ? st.l1.bytes : 0) + ' / ' + (st.l1 ? st.l1.globalBytes : 0) + ' B')),
        row('L2 / L3', h('span', { style: { fontSize: 11.5, color: C.fg3, fontFamily: C.mono } }, bytes((st.l2 && st.l2.bytes) || 0) + ' / ' + bytes((st.l3 && st.l3.bytes) || 0))),
        row('额外输入', h('span', { style: { fontSize: 11.5, color: C.fg3 } }, (st.extras || []).length ? (st.extras || []).map((x) => x.file + '(' + x.lines + ')').join('、') : '无')),
        row('记忆目录', h('span', { style: { fontSize: 10.5, color: C.fg3, fontFamily: C.mono, maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, st.dir || '')))
    }

    function L1Editor({ say, onBack }) {
      const [which, setWhich] = useState('l1')
      const [text, setText] = useState('')
      const [force, setForce] = useState(false)
      useEffect(() => {
        api('l1?which=' + which).then((r) => setText(r.text || '')).catch((e) => say(String((e && e.message) || e), 'error'))
      }, [which, say])
      const save = async () => {
        try { const r = await api('l1', { method: 'POST', body: { which, text, force } }); say('已保存 ' + r.bytes + ' B' + (r.over ? '（仍超预算）' : '')) } catch (e) { say(String((e && e.message) || e), 'error') }
      }
      return h('div', { style: { padding: '16px 18px 20px', display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
          h('button', { className: 'ml5-ghost', onClick: onBack, style: { background: 'none', border: 'none', color: C.fg3, fontSize: 12 } }, '‹ 返回极简主页'),
          h('div', { style: { fontSize: 13.5, color: C.fg } }, '我的核心指令')),
        h('div', { style: { display: 'flex', gap: 6 } },
          ['l1', 'global'].map((w) => h('button', { key: w, className: 'ml5-tab', onClick: () => setWhich(w), style: { flex: '1 1 0', padding: '7px 0', borderRadius: 9, fontSize: 12, color: which === w ? C.fg : C.fg3, background: which === w ? 'rgba(125,211,252,.10)' : 'transparent', border: '1px solid ' + (which === w ? 'rgba(125,211,252,.35)' : 'transparent') } }, w === 'l1' ? 'L1 核心指令' : 'GLOBAL 全局'))),
        h('textarea', { value: text, onChange: (e) => setText(e.target.value), rows: 12, style: Object.assign({}, inputStyle, { fontFamily: C.mono, fontSize: 12, resize: 'vertical' }) }),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
          h('button', { className: 'ml5-btn', onClick: save, style: btn(C.accent) }, '保存'),
          h('label', { style: { fontSize: 11, color: C.fg3, display: 'flex', gap: 5, alignItems: 'center' } },
            h('input', { type: 'checkbox', checked: force, onChange: (e) => setForce(e.target.checked) }), '超预算也写入'),
          h('div', { style: { fontSize: 10.5, color: C.fg3 } }, text.length + ' 字符')))
    }

    // ── tool card ──────────────────────────────────────────────────────
    function ToolCard(props) {
      const name = (props && (props.name || (props.call && props.call.name))) || 'memory'
      const args = props && (props.arguments || (props.call && props.call.arguments))
      const result = props && (props.result || (props.call && props.call.result))
      const text = typeof result === 'string' ? result : (result && (result.text || result.content)) || ''
      return h('div', { style: Object.assign({}, card, { padding: '10px 12px', margin: '4px 0' }) },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { fontSize: 13 } }, '🧠'),
          h('span', { style: { fontSize: 12.5, color: C.fg } }, '记忆系统'),
          h('span', { style: { fontSize: 10.5, color: C.fg3, fontFamily: C.mono } }, String(name))),
        args ? h('div', { style: { color: C.fg3, fontSize: 11, marginTop: 3, fontFamily: C.mono } }, clamp(JSON.stringify(args), 160)) : null,
        text ? h('pre', { style: { margin: '6px 0 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: C.mono, fontSize: 11, color: C.fg2, maxHeight: 180, overflow: 'hidden' } }, clamp(text, 700)) : null)
    }

    const safe = (label, fn) => {
      try { fn() } catch (e) {
        try { console.warn('[dsh-rem] ' + label + ' 注册失败:', e) } catch { /* noop */ }
      }
    }

    return {
      name: 'dsh-rem',
      inject: ['slots'],
      apply(ctx) {
        try {
          if (typeof document !== 'undefined' && !document.getElementById('ml5-style')) {
            const el = document.createElement('style')
            el.id = 'ml5-style'
            el.textContent = CSS
            document.head.appendChild(el)
          }
        } catch { /* style is cosmetic */ }
        safe('conversation.view', () => {
          ctx.slots.inject('conversation.view', () => ctx.slots.register(
            { name: 'conversation.view', id: 'memory-layers', order: 25, label: () => '记忆' },
            (props) => h(ErrorBoundary, null, h(Panel, props)),
          ))
        })
        safe('shell.overlay', () => {
          ctx.slots.inject('shell.overlay', () => ctx.slots.register(
            { name: 'shell.overlay', id: 'memory-hud', order: 900 },
            (props) => h(ErrorBoundary, null, h(Overlay, props)),
          ))
        })
        safe('sidebar.footer.action', () => {
          ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register(
            { name: 'sidebar.footer.action', id: 'memory-capsule', order: 40 },
            (props) => h(ErrorBoundary, null, h(Capsule, props)),
          ))
        })
        for (const tool of ['memory_recall', 'memory_append', 'memory_status', 'memory_triage']) {
          safe('toolview:' + tool, () => {
            ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
              { name: 'tool.call.toolview', key: tool, id: 'mem-' + tool, order: 10 },
              (props) => h(ErrorBoundary, null, h(ToolCard, props)),
            ))
          })
        }
      },
    }
  },
})
