// 第十轮：真实会话只读解析、换机器（拷目录）后的可用性
import fs from 'node:fs';
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = path.join(os.tmpdir(), 'chaos-run10');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(BASE, { recursive: true });
process.env.DSH_HOME = path.join(BASE, 'home');
const mem = await import(pathToFileURL(PROJ).href + '/core/mem.mjs');
const archive = await import(pathToFileURL(PROJ).href + '/core/archive.mjs');
const res = [];
const rec = (n, s, v, note) => {
  res.push({ name: n, sev: s, verdict: v, note });
  console.log(`${v === 'FAIL' ? 'FAIL' : v === 'WARN' ? 'WARN' : ' ok '} [${s}] ${n} — ${note}`);
};

// 1. 只读解析这台机器的真实会话（原文只写进系统临时目录）
{
  const realHome = process.env.DSH_HOME_REAL || path.join(os.homedir(), '.dsh');
  const sd = path.join(realHome, 'sessions');
  if (!fs.existsSync(sd)) {
    console.log('SKIP [高] 真实会话只读解析 — 这台机器没有 ' + sd);
  } else {
  const root = path.join(BASE, 'ws-real');
  fs.mkdirSync(root, { recursive: true });
  mem.init({ root });
  const t0 = Date.now();
  const r = archive.archiveSessions({ root, sessionsDir: sd, maxSessions: 12, all: true }); // 显式跨区：测的是解析器，不是扫描范围
  const ms = Date.now() - t0;
  const rawDir = path.join(root, 'memory', 'L3_RAW');
  const files = fs.existsSync(rawDir) ? fs.readdirSync(rawDir) : [];
  const sample = files.length ? fs.readFileSync(path.join(rawDir, files[0]), 'utf8') : '';
  const hasUser = /### 用户/.test(sample);
  const hasAssistant = /### 我/.test(sample);
  rec('真实会话只读解析', '高', files.length > 0 && hasUser ? 'ok' : 'FAIL', `扫描 ${r.scanned ?? r.total ?? '?'} 个，导出 ${files.length} 篇，${ms}ms，含用户段=${hasUser} 含助手段=${hasAssistant}`);
  }
}

// 2. 换机器：整份 memory/ 拷到别的工作区路径，还能用
{
  const a = path.join(BASE, 'ws-a');
  fs.mkdirSync(a, { recursive: true });
  mem.init({ root: a });
  mem.append({ root: a, text: '换机器也要能读的事实', layer: 'l2' });
  mem.append({ root: a, text: '缓冲里的一条', layer: 'buffer' });
  mem.build({ root: a });

  const b = path.join(BASE, '别的机器', '带空格的工作区');
  fs.mkdirSync(b, { recursive: true });
  fs.cpSync(path.join(a, 'memory'), path.join(b, 'memory'), { recursive: true });

  const rec1 = mem.recall({ root: b, query: '换机器' });
  const hits = (rec1.hits || []).length;
  const st = mem.status({ root: b });
  const doc = mem.doctor({ root: b });
  const built = mem.build({ root: b, allowAppend: true });
  const agents = fs.readFileSync(path.join(b, 'AGENTS.md'), 'utf8');
  const ok = hits > 0 && st.exists && agents.includes('dsh-memory-layers:begin');
  rec('换机器（含空格/中文路径）', '高', ok ? 'ok' : 'FAIL', `recall 命中=${hits} status.exists=${st.exists} doctor.ok=${doc.ok} 建 AGENTS=${built.action}`);
}

// 3. 旧状态文件（没有 steps 字段）不催装
{
  const root = path.join(BASE, 'ws-legacy');
  fs.mkdirSync(root, { recursive: true });
  mem.init({ root });
  const f = path.join(root, 'memory', '.onboarding.json');
  fs.writeFileSync(f, JSON.stringify({ fullScan: 'done', startedAt: '2026-01-01T00:00:00.000Z', doneAt: '2026-01-01T00:00:00.000Z' }), 'utf8');
  const st = mem.onboardingState({ root });
  rec('老状态文件不催装', '中', st.pending === false ? 'ok' : 'FAIL', `pending=${st.pending} steps=${JSON.stringify(st.steps)}`);
}

// 4. 两个人先后在同一工作区聊（模拟两次 init）
{
  const root = path.join(BASE, 'ws-bitwo');
  fs.mkdirSync(root, { recursive: true });
  const r1 = mem.init({ root });
  const before = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const r2 = mem.init({ root });
  const after = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const segs = (after.match(/dsh-memory-layers:begin/g) || []).length;
  rec('重复 init 不长第二段', '高', below(before, after) && segs === 1 ? 'ok' : 'FAIL', `第一次 ${r1.mode || 'init'} 第二次 ${r2.mode || 'init'} 段数=${segs}`);
}

function below(a, b) {
  return Buffer.byteLength(a) === Buffer.byteLength(b);
}

const fail = res.filter((x) => x.verdict === 'FAIL').length;
const warn = res.filter((x) => x.verdict === 'WARN').length;
console.log(`\n=== ${res.length} 项：FAIL ${fail} / WARN ${warn} / ok ${res.length - fail - warn} ===`);
