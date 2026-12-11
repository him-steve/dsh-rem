// 破坏性测试：拿真机不会遇到的脏数据、脏环境撞一遍 memory 插件。
// 全程在系统临时目录下的隔离目录，不碰真实 ~/.dsh 与工作区。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, spawn } from 'node:child_process';

const MEM = '../../core/mem.mjs';
const ARCH = '../../core/archive.mjs';
const mem = await import(MEM);
const archive = await import(ARCH);
const { pathToFileURL } = await import('node:url');
const MEM_URL = new URL(MEM, import.meta.url).href;
const ARCH_URL = new URL(ARCH, import.meta.url).href;

const BASE = path.join(os.tmpdir(), 'chaos-run');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(BASE, { recursive: true });

const results = [];
function rec(name, sev, verdict, note) {
  results.push({ name, sev, verdict, note });
  console.log(`${verdict === 'FAIL' ? 'FAIL' : verdict === 'WARN' ? 'WARN' : ' ok '} [${sev}] ${name} — ${note}`);
}
function fresh(tag) {
  const home = path.join(BASE, 'home-' + tag);
  const root = path.join(BASE, 'ws-' + tag);
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  process.env.DSH_HOME = home;
  return { home, root };
}
const hasGarbage = (s) => /\uFFFD/.test(s);

// 1. L1 文件是 GBK 编码
{
  const { root } = fresh('gbk');
  const dir = path.join(root, 'memory');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'L1_CORE_MEMORY.md'), Buffer.from([0xc9, 0xed, 0xb7, 0xdd, 0x3a, 0x20, 0xc4, 0xe3, 0xba, 0xc3]));
  let note = '';
  let verdict = 'ok';
  try {
    const r = mem.build({ root });
    const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
    if (hasGarbage(agents)) {
      verdict = 'FAIL';
      note = 'GBK 的 L1 被当 UTF-8 读，AGENTS.md 写进乱码替换字符';
    } else note = 'action=' + r.action;
  } catch (e) {
    verdict = e.code === 'BAD_ENCODING' ? 'ok' : 'WARN';
    note = `拒绝并报 ${e.code}：${String(e.message).slice(0, 80)}`;
  }
  rec('GBK 编码的 L1', '高', verdict, note);
}

// 2. AGENTS.md 带 BOM + 用户自己的内容
{
  const { root } = fresh('bom');
  mem.init({ root });
  const f = path.join(root, 'AGENTS.md');
  fs.writeFileSync(f, '\uFEFF# 我的规矩\n\n- 别乱改\n', 'utf8');
  const r = mem.build({ root, allowAppend: true });
  const s = fs.readFileSync(f, 'utf8');
  const boms = (s.match(/\uFEFF/g) || []).length;
  const keep = s.includes('别乱改');
  const verdict = boms <= 1 && keep ? (s.includes('dsh-memory-layers:begin') ? 'ok' : 'WARN') : 'FAIL';
  rec('AGENTS.md 有 BOM + 用户内容', '高', verdict, `BOM=${boms} 用户内容保留=${keep} action=${r.action}`);
}

// 3. 并发 append（6 进程 × 10 条）
{
  const { root } = fresh('race');
  mem.init({ root });
  const child = path.join(BASE, 'child-append.mjs');
  fs.writeFileSync(
    child,
    `import { append } from '${MEM_URL}';\n` +
      `for (let i = 0; i < 10; i++) append({ root: ${JSON.stringify(root)}, text: 'p' + process.pid + '-' + i });\n`,
    'utf8'
  );
  const runs = [];
  for (let i = 0; i < 6; i++) {
    runs.push(
      new Promise((res) => {
        const c = spawn(process.execPath, [child], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
        let err = '';
        c.stderr.on('data', (d) => (err += d));
        c.on('close', (code) => res({ code, err }));
      })
    );
  }
  const out = await Promise.all(runs);
  const buf = fs.readFileSync(path.join(root, 'memory', 'temp_new_memory.log'), 'utf8').split(/\r?\n/).filter((x) => x.trim());
  const bad = out.filter((o) => o.code !== 0);
  const verdict = bad.length ? 'FAIL' : buf.length === 60 ? 'ok' : 'FAIL';
  rec('6 进程并发 append', '高', verdict, `写出 ${buf.length}/60 条；失败进程 ${bad.length}` + (bad[0] ? ' · ' + bad[0].err.split('\n')[0] : ''));
}

// 4. 路径含空格 & 与中文
{
  const home = path.join(BASE, 'home 空格 & 测试');
  const root = path.join(BASE, 'ws 空格 & 测试');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  process.env.DSH_HOME = home;
  let verdict = 'FAIL';
  let note = '';
  try {
    mem.init({ root });
    const t = mem.writeTickScript({ root });
    const cmd = fs.readFileSync(t.cmd, 'utf8');
    const nonAscii = /[^\x00-]/.test(cmd);
    const usesDp0 = cmd.includes('%~dp0') && cmd.includes('%CD%');
    const r = spawnSync('cmd', ['/c', 'tick.cmd'], { cwd: path.dirname(t.cmd), encoding: 'utf8', timeout: 60000 });
    const ranOk = r.status === 0;
    verdict = usesDp0 && !nonAscii && ranOk ? 'ok' : 'FAIL';
    note = `cmd 纯ASCII=${!nonAscii} 用%~dp0/%CD%=${usesDp0} 实跑退出码=${r.status}` + (ranOk ? '' : '  ' + String(r.stderr || r.stdout || '').slice(0, 200));
    fs.writeFileSync(path.join(BASE, 'space-cmd.txt'), cmd, 'utf8');
  } catch (e) {
    note = '抛错：' + e.message;
  }
  rec('路径含空格 / & / 中文', '高', verdict, note);
}

// 5. 会话格式不认识
{
  const { home, root } = fresh('fmt');
  mem.init({ root });
  const sd = path.join(home, 'sessions', '--ws--', 'sessA');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(
    path.join(sd, 'sessA.jsonl'),
    [
      JSON.stringify({ type: 'session', id: 'sessA' }),
      JSON.stringify({ type: 'prompt', role: 'human', content: '你好' }),
      JSON.stringify({ type: 'turn', author: 'assistant', text: '在' }),
    ].join('\n') + '\n',
    'utf8'
  );
  const r = archive.archiveSessions({ root, sessionsDir: path.join(home, 'sessions'), all: true, maxSessions: 10 });
  const ledFile = path.join(root, 'memory', 'triage.json');
  const led = fs.existsSync(ledFile) ? JSON.parse(fs.readFileSync(ledFile, 'utf8')) : { sessions: {} };
  const raw = fs.readdirSync(path.join(root, 'memory', 'L3_RAW')).filter((f) => f.endsWith('.md'));
  const skipped = Object.values(led.sessions || {}).filter((s) => s && s.skipped).length;
  const verdict = raw.length === 0 && (skipped > 0 || r.skipped > 0) ? 'ok' : raw.length === 0 ? 'WARN' : 'ok';
  rec('未知会话格式', '高', verdict, `导出 ${raw.length} 篇、台账记跳过 ${skipped} 个；返回 ${JSON.stringify(r).slice(0, 140)}`);
}

// 6. 坏 zstd 文件
{
  const { home, root } = fresh('badzst');
  mem.init({ root });
  const sd = path.join(home, 'sessions', '--ws--', 'sessB');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'sessB.jsonl.zstd'), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
  let verdict = 'FAIL';
  let note = '';
  try {
    const r = archive.archiveSessions({ root, sessionsDir: path.join(home, 'sessions'), all: true, maxSessions: 10 });
    verdict = 'ok';
    note = '没抛错，返回 ' + JSON.stringify(r).slice(0, 140);
  } catch (e) {
    note = '抛错：' + e.message;
  }
  rec('坏 zstd 会话文件', '中', verdict, note);
}

// 7. AGENTS.md 里有两段记忆
{
  const { root } = fresh('dup');
  mem.init({ root });
  const f = path.join(root, 'AGENTS.md');
  const one = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, one + '\n\n' + one, 'utf8');
  mem.build({ root });
  const s = fs.readFileSync(f, 'utf8');
  const n = (s.match(/dsh-memory-layers:begin/g) || []).length;
  rec('AGENTS.md 两段并存', '中', n === 1 ? 'ok' : 'FAIL', `build 后段数=${n}`);
}

// 8. .onboarding.json 坏掉
{
  const { root } = fresh('badj');
  mem.init({ root });
  fs.writeFileSync(path.join(root, 'memory', '.onboarding.json'), '{ 这不是 JSON', 'utf8');
  let verdict = 'FAIL';
  let note = '';
  try {
    const st = mem.onboardingState({ root });
    const r = mem.build({ root });
    verdict = 'ok';
    note = `pending=${st.pending} action=${r.action}`;
  } catch (e) {
    note = '抛错：' + e.message;
  }
  rec('.onboarding.json 坏 JSON', '中', verdict, note);
}

// 9. recall_map.json 是数组
{
  const { root } = fresh('badmap');
  mem.init({ root });
  fs.writeFileSync(path.join(root, 'memory', 'recall_map.json'), '[]', 'utf8');
  let verdict = 'FAIL';
  let note = '';
  try {
    const r = mem.recall({ root, query: '路由器' });
    verdict = 'ok';
    note = '命中 ' + (r.hits || []).length + ' 条';
  } catch (e) {
    note = '抛错：' + e.message;
  }
  rec('recall_map 是数组', '中', verdict, note);
}

// 10. big L3_RAW：1500 篇
{
  const { root } = fresh('big');
  mem.init({ root });
  const raw = path.join(root, 'memory', 'L3_RAW');
  fs.mkdirSync(raw, { recursive: true });
  const body = '## 结论\n' + 'x'.repeat(1000) + '\n';
  for (let i = 0; i < 1500; i++) fs.writeFileSync(path.join(raw, '2026-01-' + String((i % 28) + 1).padStart(2, '0') + '-' + i + '.md'), body, 'utf8');
  const t0 = Date.now();
  const r = mem.recall({ root, query: '结论', includeRaw: true, limit: 5 });
  const ms = Date.now() - t0;
  rec('1500 篇 L3_RAW 检索', '中', ms < 5000 ? 'ok' : 'WARN', `${ms}ms，命中 ${(r.hits || []).length} 条`);
  const t1 = Date.now();
  const p = mem.exportPack({ root, withRaw: true });
  const ms2 = Date.now() - t1;
  rec('1500 篇打包（withRaw）', '中', ms2 < 20000 ? 'ok' : 'WARN', `${ms2}ms，${(p.bytes / 1048576).toFixed(1)}MB`);
}

// 11. AGENTS.md 是个目录
{
  const { root } = fresh('isdir');
  mem.init({ root });
  const f = path.join(root, 'AGENTS.md');
  fs.rmSync(f, { force: true });
  fs.mkdirSync(f);
  let verdict = 'ok';
  let note = '';
  try {
    mem.build({ root });
    note = '没抛错（可疑）';
    verdict = 'WARN';
  } catch (e) {
    note = `抛 ${e.code || ''}：${String(e.message).slice(0, 100)}`;
  }
  rec('AGENTS.md 是目录', '低', verdict, note);
}

// 12. 缓冲文件是 CRLF
{
  const { root } = fresh('crlf');
  mem.init({ root });
  const b = path.join(root, 'memory', 'temp_new_memory.log');
  fs.writeFileSync(b, '- 第一条\r\n- 第二条\r\n', 'utf8');
  mem.append({ root, text: '第三条' });
  const s = fs.readFileSync(b, 'utf8');
  const lines = s.split(/\r?\n/).filter((x) => x.trim());
  const mixed = /\r\n/.test(s) && /[^\r]\n/.test(s);
  rec('缓冲是 CRLF', '低', lines.length === 3 && !mixed ? 'ok' : 'WARN', `条数=${lines.length} 混行尾=${mixed}`);
}

// 13. DSH_HOME 含 &
{
  const home = path.join(BASE, 'home & amp');
  const root = path.join(BASE, 'ws-amp');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  process.env.DSH_HOME = home;
  let verdict = 'FAIL';
  let note = '';
  try {
    mem.init({ root });
    const t = mem.writeTickScript({ root });
    const cmd = fs.readFileSync(t.cmd, 'utf8');
    const r = spawnSync('cmd', ['/c', 'tick.cmd'], { cwd: path.dirname(t.cmd), encoding: 'utf8', timeout: 60000 });
    verdict = r.status === 0 ? 'ok' : 'FAIL';
    note = `退出码=${r.status}` + (r.status === 0 ? '' : ' ' + String(r.stderr || r.stdout || '').slice(0, 200));
    fs.writeFileSync(path.join(BASE, 'amp-cmd.txt'), cmd, 'utf8');
  } catch (e) {
    note = '抛错：' + e.message;
  }
  rec('DSH_HOME 含 &', '高', verdict, note);
}

const fail = results.filter((r) => r.verdict === 'FAIL').length;
const warn = results.filter((r) => r.verdict === 'WARN').length;
console.log(`\n=== ${results.length} 项：FAIL ${fail} / WARN ${warn} / ok ${results.length - fail - warn} ===`);
fs.writeFileSync(path.join(BASE, 'report.json'), JSON.stringify(results, null, 2), 'utf8');
