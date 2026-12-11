// HTTP 路由层：把固定操作映射到 service.mjs。纯函数，便于测试。
import * as service from './service.mjs'

const send = (res, code, obj) => {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

const readBody = async (req) => {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 2 * 1024 * 1024) throw new Error('body 过大')
  }
  return raw ? JSON.parse(raw) : {}
}

export function createMemoryHandler({ root, cfg }) {
  const rootOf = typeof root === 'function' ? root : () => root
  const cfgOf = typeof cfg === 'function' ? cfg : () => cfg
  return async (req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://localhost')
      const p = u.pathname.replace(/^\/memory-api\/?/, '')
      const r = rootOf()
      const c = cfgOf()
      if (req.method === 'GET') {
        if (p === 'status') return send(res, 200, await service.panelStatus(r, c))
        if (p === 'onboard') return send(res, 200, { ...service.scanOnboarding(r, c), job: service.readOnboardJob(r, c) })
        if (p === 'l1') return send(res, 200, await service.readL1(r, c, u.searchParams.get('which') === 'global' ? 'global' : 'l1'))
        if (p === 'sections') return send(res, 200, await service.l2Sections(r, c))
        if (p === 'buffer') return send(res, 200, await service.listBuffer(r, c))
        if (p === 'backups') return send(res, 200, await service.listBackups(r, c))
        if (p === 'proposals') return send(res, 200, await service.listProposals(r, c))
        if (p === 'search') {
          return send(res, 200, await service.searchAll(r, c, {
            query: u.searchParams.get('q') || '',
            limit: Number(u.searchParams.get('limit')) || 30,
          }))
        }
        if (p === 'recall') {
          return send(res, 200, await service.searchMemory({
            root: r, cfg: c,
            query: u.searchParams.get('q') || '',
            scope: u.searchParams.get('scope') === 'raw' ? 'raw' : 'hot',
            limit: Number(u.searchParams.get('limit')) || 40,
          }))
        }
        return send(res, 404, { ok: false, error: 'unknown route' })
      }
      if (req.method === 'POST') {
        const body = await readBody(req)
        if (p === 'l1') return send(res, 200, await service.saveL1(r, c, body))
        if (p === 'buffer/delete') return send(res, 200, await service.deleteBuffer(r, c, body))
        if (p === 'append') return send(res, 200, await service.appendManual(r, c, body))
        if (p === 'proposals/apply') return send(res, 200, await service.applyProposal(r, c, body))
        if (p === 'proposals/discard') return send(res, 200, await service.discardProposal(r, c, body))
        if (p === 'dream') return send(res, 200, await service.createProposal(r, c))
        if (p === 'onboard') {
          // 只接受批大小 / 模式；会话目录固定走 sessionsRoot()，不允许 HTTP 指定任意路径。
          if (body.mode === 'auto') {
            const r0 = service.startOnboardJob(r, c, {
              sessionsDir: service.sessionsRoot(c),
              batchSize: Math.max(1, Math.min(50, Number(body.batchSize) || 5)),
            })
            return send(res, 200, { ok: r0.ok !== false, error: r0.error || null, job: r0.job || service.readOnboardJob(r, c) })
          }
          if (body.mode === 'pause') return send(res, 200, { ok: true, job: service.pauseOnboardJob(r, c) })
          return send(res, 200, service.importBatch(r, c, { maxSessions: body.maxSessions }))
        }
        if (p === 'backup') return send(res, 200, await service.snapshotNow(r, c))
        if (p === 'undo-last') return send(res, 200, await service.undoLast(r, c))
        if (p === 'archive-l2') return send(res, 200, await service.archiveL2(r, c, body))
        if (p === 'config') return send(res, 200, await service.saveConfig(r, c, body))
        if (p === 'export-agents') return send(res, 200, await service.exportAgents(r, c))
        if (p === 'restore') return send(res, 200, await service.restoreBackup(r, c, body))
        return send(res, 404, { ok: false, error: 'unknown route' })
      }
      return send(res, 405, { ok: false, error: 'method not allowed' })
    } catch (err) {
      try { send(res, 400, { ok: false, error: String((err && err.message) || err) }) } catch { /* already sent */ }
    }
  }
}
