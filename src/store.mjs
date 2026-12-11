import fs from 'node:fs'
import path from 'node:path'
import { ensureDir, listJsonl, readIf, sha256 } from './util.mjs'

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/**
 * Cross-process lock: O_EXCL create, stale takeover, bounded wait.
 * Returns a release function.
 */
export function acquireLock(lockPath, { timeoutMs = 8000, staleMs = 15000 } = {}) {
  ensureDir(path.dirname(lockPath))
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx')
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
      fs.closeSync(fd)
      return () => { try { fs.unlinkSync(lockPath) } catch { /* already gone */ } }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      let st = null
      try { st = fs.statSync(lockPath) } catch { /* raced */ }
      if (!st) continue
      if (Date.now() - st.mtimeMs > staleMs) {
        try { fs.unlinkSync(lockPath) } catch { /* raced */ }
        continue
      }
      if (Date.now() > deadline) throw new Error('triage lock busy: another整理 is still running')
      sleep(25)
    }
  }
}

export function snapshotBackup(memDir, backupsDir, stampStr) {
  ensureDir(backupsDir)
  // 同秒连续触发（手动保存 / 撤销 / 整理）时追加序号，绝不覆盖上一份快照。
  let dest = path.join(backupsDir, String(stampStr))
  for (let seq = 1; ; seq += 1) {
    try { fs.mkdirSync(dest); break } catch (err) {
      if (err.code !== 'EEXIST') throw err
      dest = path.join(backupsDir, `${stampStr}-${seq}`)
    }
  }
  const manifest = []
  for (const name of ['L0_RECENT.md', 'GLOBAL_L1_CORE.md', 'L1_CORE_MEMORY.md', 'L2_KNOWLEDGE.md', 'L3_ARCHIVE_MEMORY.md', 'temp_new_memory.log']) {
    const text = readIf(path.join(memDir, name))
    if (text == null) continue
    fs.writeFileSync(path.join(dest, name), text)
    manifest.push(`${sha256(text)}  ${name}`)
  }
  for (const file of listJsonl(path.join(memDir, 'buffer'))) {
    const name = path.basename(file)
    const text = readIf(file)
    if (text == null) continue
    const sub = path.join(dest, 'buffer')
    ensureDir(sub)
    fs.writeFileSync(path.join(sub, name), text)
    manifest.push(`${sha256(text)}  buffer/${name}`)
  }
  fs.writeFileSync(path.join(dest, 'MANIFEST.sha256'), manifest.sort().join('\n') + '\n')
  return { dest, stamp: path.basename(dest), files: manifest.length }
}

export function archiveBuffers(memDir, appliedDir, stampStr) {
  const bufferDir = path.join(memDir, 'buffer')
  const dest = path.join(appliedDir, stampStr)
  ensureDir(dest)
  const moved = []
  for (const file of listJsonl(bufferDir)) {
    const name = path.basename(file)
    fs.renameSync(file, path.join(dest, name))
    moved.push(name)
  }
  const legacy = path.join(memDir, 'temp_new_memory.log')
  if (fs.existsSync(legacy)) {
    fs.copyFileSync(legacy, path.join(dest, 'temp_new_memory.log'))
    fs.writeFileSync(legacy, '')
  }
  // Drop per-session cursor state: archived sessions restart from firstLiveSeq.
  const stateDir = path.join(bufferDir, '.state')
  try {
    for (const n of fs.readdirSync(stateDir)) fs.unlinkSync(path.join(stateDir, n))
    fs.rmdirSync(stateDir)
  } catch { /* no state */ }
  return { dest, moved }
}
