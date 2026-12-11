// 第八轮：Linux/mac 脚本、中文按字节算预算、归档与提交并发、只读 AGENTS.md、坏的 .last-dream
import fs from 'node:fs'
import os from 'node:os';
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NODE = process.execPath;
const BASE = path.join(os.tmpdir(), 'chaos-run8');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(BASE, { recursive: true });
const mem = await import(pathToFileURL(PROJ).href + '/core/mem.mjs');
const res = [];
const rec = (n, s, v, note) => {
  res.push({ name: n, sev: s, verdict: v, note });
  console.log(`${v === 'FAIL' ? 'FAIL' : v === 'WARN' ? 'WARN' : ' ok '} [${s}] ${n} — ${note}`);
};
const fresh = (tag) => {
  const home = path.join(BASE, 'home-' + tag);
  const root = path.join(BASE, 'ws-' + tag);
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  process.env.DSH_HOME = home;
  return { home, root };
};

// 1. tick.sh 在 bash 里真跑
{
  const { home, root } = fresh('sh');
  mem.init({ root });
  const sd = path.join(home, 'sessions', '--ws--', 'S');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'S.jsonl'), '{"type":"session","id":"S"}\n', 'utf8');
  mem.writeTickScript({ root });
  const sh = path.join(root, 'memory', 'scripts', 'tick.sh');
  const r = spawnSync('bash', [sh], { cwd: path.dirname(sh), encoding: 'utf8', env: process.env });
  const log = path.join(root, 'memory', 'scripts', 'tick.log');
  const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  const ok = r.status === 0 && /扫描|处理/.test(text);
  rec('tick.sh 在 bash 里跑', '中', ok ? 'ok' : 'FAIL', `退出=${r.status} 日志=${text.trim().slice(0, 80) || '(空)'} 错误=${(r.stderr || '').trim().slice(0, 100)}`);
}

// 2. 中文按字节算预算
{
  const { root } = fresh('cjk');
  mem.init({ root });
  const f = path.join(root, 'memory', 'L1_CORE_MEMORY.md');
  // 700 个汉字 ≈ 2100 字节，超过 1800
  fs.writeFileSync(f, '## 身份\n' + '鲸'.repeat(700), 'utf8');
  const s = mem.status({ root });
  const l1 = s.layers.find((l) => l.id === 'l1');
  const over = l1 && l1.bytes > 1800 && l1.over === true;
  rec('中文按字节算预算', '高', over ? 'ok' : 'FAIL', `L1 bytes=${l1 && l1.bytes} over=${l1 && l1.over}`);
}

// 3. 归档与提交并发（两个进程同时动同一个工作区）
{
  const { home, root } = fresh('conc');
  mem.init({ root });
  const sd = path.join(home, 'sessions');
  for (let i = 0; i < 30; i++) {
    const d = path.join(sd, '--ws--', 'X' + i);
    fs.mkdirSync(d, { recursive: true });
    const lines = [
      JSON.stringify({ type: 'session', id: 'X' + i, cwd: root }),
      JSON.stringify({ type: 'user/message', message: { content: '用户说第 ' + i + ' 件事' } }),
      JSON.stringify({ type: 'assistant/message', message: { content: '助手答第 ' + i + ' 件事' } }),
    ].join('\n') + '\n';
    fs.writeFileSync(path.join(d, 'X' + i + '.jsonl'), lines, 'utf8');
  }
  mem.append({ root, text: '先放一条缓冲', layer: 'buffer' });
  const script = [
    'const m = await import(' + JSON.stringify(pathToFileURL(PROJ + '/core/mem.mjs').href) + ');',
    'const r = m.triage({ root: ' + JSON.stringify(root) + ' });',
    'const c = m.commit({ root: ' + JSON.stringify(root) + ', digest: r.buffer.digest, l3Summary: "并发提交" });',
    'console.log("commit", c.ok === false ? "fail" : "ok");',
  ].join('\n');
  const jobs = [];
  jobs.push(new Promise((res2) => {
    const p = spawn(NODE, ['--input-type=module', '-e', script], { env: { ...process.env, DSH_HOME: home } });
    let e = '';
    p.stderr.on('data', (d) => (e += d));
    p.on('close', (code) => res2({ code, e }));
  }));
  jobs.push(new Promise((res2) => {
    const p = spawn(NODE, [PROJ + '/core/mem.mjs', 'archive', '--root', root, '--max', '50'], { env: { ...process.env, DSH_HOME: home } });
    let e = '';
    p.stderr.on('data', (d) => (e += d));
    p.on('close', (code) => res2({ code, e }));
  }));
  const out = await Promise.all(jobs);
  const bad = out.filter((o) => o.code !== 0);
  const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const segs = (agents.match(/dsh-memory-layers:begin/g) || []).length;
  rec('归档与提交并发', '高', bad.length === 0 && segs === 1 ? 'ok' : 'WARN', `失败=${bad.length} AGENTS 段数=${segs} ${bad.map((b) => (b.e || '').trim().slice(0, 80)).join(' | ')}`);
}

// 4. AGENTS.md 只读时 build 的报错路径
{
  const { root } = fresh('ro');
  mem.init({ root });
  const f = path.join(root, 'AGENTS.md');
  mem.build({ root });
  try { fs.chmodSync(f, 0o444); } catch {}
  const r = mem.build({ root });
  let threw = false;
  try { mem.build({ root }); } catch { threw = true; }
  const ok = r && (r.action === 'unchanged' || r.action === 'error' || r.action === 'stale');
  rec('AGENTS.md 只读不抛异常', '高', !threw ? 'ok' : 'FAIL', `action=${r && r.action} 抛异常=${threw}`);
  try { fs.chmodSync(f, 0o644); } catch {}
}

// 5. .last-dream 内容是垃圾
{
  const { root } = fresh('baddream');
  mem.init({ root });
  fs.writeFileSync(path.join(root, 'memory', '.last-dream'), 'not a date at all', 'utf8');
  let d = null;
  let threw = false;
  try { d = mem.dreamStatus({ root }); } catch { threw = true; }
  rec('坏的 .last-dream', '中', !threw && d ? 'ok' : 'FAIL', threw ? '抛异常' : `daysAgo=${d.daysAgo} due=${d.due} hint=${d.hint}`);
}

const fail = res.filter((x) => x.verdict === 'FAIL').length;
const warn = res.filter((x) => x.verdict === 'WARN').length;
console.log(`\n=== ${res.length} 项：FAIL ${fail} / WARN ${warn} / ok ${res.length - fail - warn} ===`);
