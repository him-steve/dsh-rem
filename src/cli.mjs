#!/usr/bin/env node
/**
 * Standalone CLI — runs without DSH:
 *   ELECTRON_RUN_AS_NODE=1 <node> src/cli.mjs <command> --root <workspace> [--dir memory]
 */
import fs from 'node:fs'
import path from 'node:path'
import * as mem from '../core/mem.mjs'
import { memPaths, readIf, writeAtomic, stamp, appendLine } from './util.mjs'
import * as api from './api.mjs'
import * as triage from './triage.mjs'
import * as dreamMod from './dream.mjs'
import { acquireLock } from './store.mjs'

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const eq = a.indexOf('=')
    if (eq > -1) { out[a.slice(2, eq)] = a.slice(eq + 1); continue }
    const key = a.slice(2)
    if (argv[i + 1] && !argv[i + 1].startsWith('--')) { out[key] = argv[i + 1]; i += 1 } else { out[key] = true }
  }
  return out
}

const AGENTS_START = '<!-- memory-l1:start -->'
const AGENTS_END = '<!-- memory-l1:end -->'

export function exportAgents(root, cfg, outFile) {
  const P = memPaths(root, cfg)
  const parts = [readIf(P.globalL1), readIf(P.l1)].filter(Boolean)
  const block = `${AGENTS_START}\n${parts.join('\n\n')}\n${AGENTS_END}`
  const file = path.resolve(root, outFile || 'AGENTS.md')
  const cur = readIf(file)
  let next
  if (cur && cur.includes(AGENTS_START) && cur.includes(AGENTS_END)) {
    next = cur.replace(new RegExp(`${AGENTS_START}[\\s\\S]*?${AGENTS_END}`), block)
  } else {
    next = `${cur ? cur.trimEnd() + '\n\n' : ''}${block}\n`
  }
  writeAtomic(file, next)
  return { ok: true, file, bytes: Buffer.byteLength(block) }
}

function selftest(root, cfg) {
  const P = memPaths(root, cfg)
  const checks = []
  checks.push(['memory dir', fs.existsSync(P.dir)])
  checks.push(['L1 readable', typeof readIf(P.l1) === 'string'])
  checks.push(['buffer readable', (() => { try { fs.readdirSync(P.buffer); return true } catch { return false } })()])
  const st = api.layerStatus(root, cfg)
  checks.push(['status ok', st.ok === true])
  return { ok: checks.every(([, v]) => v), checks }
}

async function main() {
  const a = parseArgs(process.argv.slice(2))
  const cmd = a._[0] || 'status'
  const root = path.resolve(a.root || process.cwd())
  const cfg = { dir: String(a.dir || 'memory') }
  const P = memPaths(root, cfg)
  const out = (obj) => process.stdout.write(typeof obj === 'string' ? obj + '\n' : JSON.stringify(obj, null, 2) + '\n')

  switch (cmd) {
    case 'status': {
      out(api.layerStatus(root, cfg))
      break
    }
    case 'recall': {
      const q = a._.slice(1).join(' ') || String(a.query || '')
      out(api.recall({ root, cfg, query: q, scope: a.scope === 'raw' ? 'raw' : 'hot', limit: Number(a.limit) || 40 }))
      break
    }
    case 'append': {
      const text = a._.slice(1).join(' ')
      out(api.append({ root, cfg, text, tags: a.tag ? [String(a.tag)] : [] }))
      break
    }
    case 'backup': out(mem.backup({ root, cfg })); break
    case 'dream': {
      if (a.run) out(await dreamMod.dream({ root, cfg, force: a.auto === true }))
      else out(triage.writeProposal(root, cfg))
      break
    }
    case 'export-agents': out(exportAgents(root, cfg, a.out)); break
    case 'selftest': {
      const r = selftest(root, cfg)
      out(r)
      if (!r.ok) process.exitCode = 1
      break
    }
    /* test hooks (used by test/p1-concurrency.mjs) */
    case 'test-append': {
      const file = path.join(P.buffer, String(a.file || 'manual.jsonl'))
      const n = Number(a.n) || 10
      for (let i = 0; i < n; i += 1) appendLine(file, { ts: new Date().toISOString(), origin: 'manual', dedupeKey: `t:${process.pid}:${i}`, user: `line ${i} of ${process.pid}` })
      out({ ok: true, n, file })
      break
    }
    case 'test-lock': {
      const counter = path.join(P.buffer, String(a.counter || '.counter'))
      const n = Number(a.n) || 10
      for (let i = 0; i < n; i += 1) {
        const release = acquireLock(P.lock, { timeoutMs: 20000, staleMs: 60000 })
        try {
          const cur = Number(readIf(counter) || 0)
          fs.writeFileSync(counter, String(cur + 1))
        } finally { release() }
      }
      out({ ok: true, n, counter: path.basename(counter) })
      break
    }
    default: {
      process.stderr.write(`unknown command: ${cmd}\n`)
      process.exitCode = 2
    }
  }
}

main().catch((err) => {
  process.stderr.write(String((err && err.stack) || err) + '\n')
  process.exitCode = 1
})
