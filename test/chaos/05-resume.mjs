// 破坏性测试 · 第五轮：CRLF 的 AGENTS/L2/L3、2000 个会话、doctor 逐项、两次 tick 并发、脚本副本升级
import fs from 'node:fs'
import os from 'node:os';
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = PROJ + '/core/mem.mjs';
const mem = await import(pathToFileURL(CLI).href);

const BASE = path.join(os.tmpdir(), 'chaos-run5');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(BASE, { recursive: true });
const results = [];
const rec = (name, sev, verdict, note) => {
  results.push({ name, sev, verdict, note });
  console.log(`${verdict === 'FAIL' ? 'FAIL' : verdict === 'WARN' ? 'WARN' : ' ok '} [${sev}] ${name} — ${note}`);
};
function fresh(tag) {
  const home = path.join(BASE, 'home-' + tag);
  const root = path.join(BASE, 'ws-' + tag);
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  process.env.DSH_HOME = home;
  return { home, root };
}
const CRLF = String.fromCharCode(13) + String.fromCharCode(10);

// 1. AGENTS.md 是 CRLF + 记忆段
{
  const { root } = fresh('crlfagents');
  mem.init({ root });
  const f = path.join(root, 'AGENTS.md');
  mem.build({ root });
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').split('\n').join(CRLF), 'utf8');
  mem.build({ root });
  const s = fs.readFileSync(f, 'utf8');
  const begins = (s.match(/dsh-memory-layers:begin/g) || []).length;
  const mixed = /\r\n/.test(s) && /[^\r]\n/.test(s);
  rec('CRLF 的 AGENTS.md', '中', begins === 1 ? (mixed ? 'WARN' : 'ok') : 'FAIL', `段数=${begins} 混行尾=${mixed}`);
}

// 2. L2 是 CRLF，append 之后的行尾
{
  const { root } = fresh('crlfl2');
  mem.init({ root });
  const f = path.join(root, 'memory', 'L2_KNOWLEDGE.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').split('\n').join(CRLF), 'utf8');
  mem.append({ root, text: 'CRLF 下写一条', layer: 'l2' });
  const s = fs.readFileSync(f, 'utf8');
  const mixed = /\r\n/.test(s) && /[^\r]\n/.test(s);
  rec('CRLF 的 L2 追加', '低', mixed ? 'WARN' : 'ok', `混行尾=${mixed}`);
}

// 3. 2000 个会话，默认 200 上限，续扫能推进
{
  const { home, root } = fresh('many');
  mem.init({ root });
  const sd = path.join(home, 'sessions');
  for (let i = 0; i < 2000; i++) {
    const d = path.join(sd, '--ws--', 'S' + i);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'S' + i + '.jsonl'), JSON.stringify({ type: 'session', id: 'S' + i }) + '\n', 'utf8');
  }
  const t0 = Date.now();
  const r1 = mem.__archiveForTest
    ? null
    : null;
  const archive = await import(pathToFileURL(PROJ).href + '/core/archive.mjs');
  let prev = archive.archiveSessions({ root, sessionsDir: sd, maxSessions: 200, all: true });
  const first = prev.remaining;
  let rounds = 1;
  while (prev.remaining > 0 && rounds < 40) {
    prev = archive.archiveSessions({ root, sessionsDir: sd, maxSessions: 200, all: true });
    rounds++;
  }
  const st = archive.scanState({ root, sessionsDir: sd, all: true });
  const ms = Date.now() - t0;
  const verdict = first === 1800 && rounds === 10 && st.remaining === 0 ? 'ok' : 'FAIL';
  rec('2000 个会话续扫', '高', verdict, `第一轮 remaining=${first} → ${rounds} 轮后 remaining=${st.remaining}；${ms}ms`);
}

// 4. doctor 逐项检查
{
  const { root } = fresh('doctor');
  mem.init({ root });
  const clean = mem.doctor({ root });
  const items = [];
  let verdict = 'ok';
  if (!clean.ok) {
    verdict = 'WARN';
    items.push('干净工作区 doctor 就没过：' + clean.checks.filter((c) => !c.ok).map((c) => c.name).join(','));
  }
  fs.rmSync(path.join(root, 'memory', 'L3_ARCHIVE_MEMORY.md'));
  const noL3 = mem.doctor({ root });
  const caughtL3 = noL3.checks.some((c) => !c.ok);
  if (!caughtL3) verdict = 'FAIL';
  fs.writeFileSync(path.join(root, 'memory', 'L1_CORE_MEMORY.md'), '## 身份\n' + 'x'.repeat(3000), 'utf8');
  const bigL1 = mem.doctor({ root });
  const caughtBig = bigL1.checks.some((c) => !c.ok && /1800|预算|超/.test(c.name + c.detail));
  if (!caughtBig) verdict = 'WARN';
  rec('doctor 逐项', '高', verdict, `干净=${clean.ok} 删 L3 能发现=${caughtL3} 超大 L1 能发现=${caughtBig}` + (items.length ? ' · ' + items.join(' ') : ''));
}

// 5. 两个 tick 同时跑
{
  const { home, root } = fresh('twotick');
  mem.init({ root });
  const sd = path.join(home, 'sessions', '--ws--', 'S');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'S.jsonl'), '{"type":"session","id":"S"}\n', 'utf8');
  mem.writeTickScript({ root });
  const cmd = path.join(root, 'memory', 'scripts', 'tick.cmd');
  const runs = [];
  for (let i = 0; i < 2; i++)
    runs.push(new Promise((res) => {
      const c = spawn('cmd', ['/c', 'tick.cmd'], { cwd: path.dirname(cmd) });
      let err = '';
      c.stderr.on('data', (d) => (err += d));
      c.on('close', (code) => res({ code, err }));
    }));
  const out = await Promise.all(runs);
  const log = fs.existsSync(path.join(root, 'memory', 'scripts', 'tick.log'))
    ? fs.readFileSync(path.join(root, 'memory', 'scripts', 'tick.log'), 'utf8')
    : '';
  const bad = out.filter((o) => o.code !== 0).length;
  const verdict = bad === 0 ? 'ok' : 'WARN';
  rec('两个 tick 同时跑', '中', verdict, `失败=${bad} 日志行=${log.split(/\r?\n/).filter(Boolean).length}`);
}

// 6. 脚本副本升级：改内容后 installScripts 应覆盖
{
  const { root } = fresh('upgrade');
  mem.init({ root });
  const copy = path.join(root, 'memory', 'scripts', 'mem.mjs');
  const before = fs.readFileSync(copy, 'utf8');
  fs.writeFileSync(copy, before + '\n// 旧版本\n', 'utf8');
  const r = mem.installScripts(path.join(root, 'memory'));
  const after = fs.readFileSync(copy, 'utf8');
  const fresh2 = fs.readFileSync(path.join(PROJ, 'core', 'mem.mjs'), 'utf8');
  const updated = Array.isArray(r) ? r.some((x) => x[0] === 'updated' && /mem\.mjs$/.test(x[1])) : r.updated >= 1;
  const verdict = after === fresh2 && updated ? 'ok' : 'FAIL';
  rec('脚本副本随升级覆盖', '中', verdict, `副本恢复=${after === fresh2} 报了 updated=${updated} 返回 ${JSON.stringify(r)}`);
}

// 7. 超长 append（1MB）应该有提醒
{
  const { root } = fresh('longappend');
  mem.init({ root });
  const mod = await import(pathToFileURL(PROJ).href + '/index.js');
  const registered = [];
  const ctx = {
    effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {}; } catch { return () => {}; } },
    tools: { register: (t) => { registered.push(t); return () => {}; } },
    commands: { register: () => () => {} },
    logger: { info() {}, warn() {}, error() {} },
    on: () => () => {},
    inject: () => () => {},
  };
  mod.apply(ctx, { archiveEveryHours: 0 });
  const tool = registered.find((t) => t.name === 'memory_append');
  const out = String(await tool.execute({ root, text: 'z'.repeat(200 * 1024) }, {}));
  const warned = /长|截断|拆|警告|太大|过长/.test(out);
  rec('append 200KB 文本', '中', warned ? 'ok' : 'WARN', warned ? '有提醒' : '静默接受，没提醒：' + out.slice(0, 60).replace(/\n/g, ' '));
}

// 8. 状态文件被降级（steps done 但产物不在）会被重新挂起
{
  const { root } = fresh('downgrade');
  mem.init({ root });
  const f = path.join(root, 'memory', '.onboarding.json');
  const st = JSON.parse(fs.readFileSync(f, 'utf8'));
  st.fullScan = 'done';
  st.doneAt = new Date().toISOString();
  st.steps = { scan: 'done', backup: 'done', doctor: 'done', tick: 'done' };
  fs.writeFileSync(f, JSON.stringify(st), 'utf8');
  // 删掉快照和 tick 脚本，模拟被清过
  fs.rmSync(path.join(root, 'memory_backups'), { recursive: true, force: true });
  fs.rmSync(path.join(root, 'memory', 'scripts'), { recursive: true, force: true });
  const s = mem.onboardingState({ root });
  const verdict = s.pending === true ? 'ok' : 'FAIL';
  rec('产物被删后重新挂起', '中', verdict, `pending=${s.pending} pendingSteps=${JSON.stringify(s.pendingSteps)}`);
}

const fail = results.filter((r) => r.verdict === 'FAIL').length;
const warn = results.filter((r) => r.verdict === 'WARN').length;
console.log(`\n=== ${results.length} 项：FAIL ${fail} / WARN ${warn} / ok ${results.length - fail - warn} ===`);
fs.writeFileSync(path.join(BASE, 'report.json'), JSON.stringify(results, null, 2), 'utf8');
