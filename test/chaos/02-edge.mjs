// 破坏性测试 · 第二轮：换一批攻击面（权限、符号链接、巨型文件、坏标记、正则注入、并发 build、带空格的安装路径）
import fs from 'node:fs'
import os from 'node:os';
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MEM = pathToFileURL(PROJ).href + '/core/mem.mjs';
const mem = await import(MEM);

const BASE = path.join(os.tmpdir(), 'chaos-run2');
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

// 1. L1 超预算两倍
{
  const { root } = fresh('over');
  mem.init({ root });
  const f = path.join(root, 'memory', 'L1_CORE_MEMORY.md');
  fs.writeFileSync(f, '## 身份\n' + '字'.repeat(3000) + '\n', 'utf8');
  let note = '';
  let verdict = 'FAIL';
  try {
    const r = mem.build({ root });
    const st = mem.status({ root });
    verdict = st.l1 && st.l1.bytes > 1800 ? 'WARN' : 'ok';
    note = `build=${r.action} L1=${st.l1 && st.l1.bytes} 字节（预算 1800）`;
  } catch (e) {
    note = '抛错：' + e.code + ' ' + e.message.slice(0, 60);
  }
  rec('L1 超预算两倍', '中', verdict, note);
}

// 2. memory 目录只读
{
  const { root } = fresh('ro');
  mem.init({ root });
  const dir = path.join(root, 'memory');
  try {
    fs.chmodSync(dir, 0o555);
    let note = '';
    let verdict = 'WARN';
    try {
      mem.append({ root, text: '只读目录里写一条' });
      note = '竟然写成功了（Windows 只读位对目录无效，属平台行为）';
      verdict = 'ok';
    } catch (e) {
      note = `抛 ${e.code}：${String(e.message).slice(0, 70)}`;
      verdict = /EACCES|EPERM/.test(String(e.code)) ? 'ok' : 'WARN';
    }
    rec('memory 目录只读', '中', verdict, note);
  } finally {
    try { fs.chmodSync(dir, 0o755); } catch {}
  }
}

// 3. root 是相对路径
{
  const { root } = fresh('rel');
  mem.init({ root });
  let note = '';
  let verdict = 'ok';
  try {
    const r = mem.status({ root: '.', cfg: { dir: path.join(root, 'memory') } });
    note = 'ok，exists=' + r.exists + ' bytes=' + JSON.stringify(r.l1 || null).slice(0, 40);
  } catch (e) {
    note = `抛 ${e.code}：${String(e.message).slice(0, 80)}`;
    verdict = 'WARN';
  }
  rec('root 传相对路径', '低', verdict, note);
}

// 4. DSH_HOME 下根本没有 sessions 目录
{
  const { root } = fresh('nosess');
  mem.init({ root });
  const archive = await import(pathToFileURL(PROJ).href + '/core/archive.mjs');
  let note = '';
  let verdict = 'FAIL';
  try {
    const r = archive.archiveSessions({ root, sessionsDir: path.join(BASE, 'home-nosess', 'sessions'), maxSessions: 5 });
    verdict = r.total === 0 ? 'ok' : 'WARN';
    note = 'total=' + r.total + ' remaining=' + r.remaining;
  } catch (e) {
    note = '抛错：' + e.message.slice(0, 80);
  }
  rec('sessions 目录不存在', '中', verdict, note);
}

// 5. sessions 里有符号链接环
{
  const { home, root } = fresh('loop');
  mem.init({ root });
  const sd = path.join(home, 'sessions', '--ws--', 'sessL');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'sessL.jsonl'), '{"type":"session","id":"sessL"}\n', 'utf8');
  try {
    fs.symlinkSync(path.join(home, 'sessions'), path.join(sd, 'loop'));
  } catch (e) {
    // Windows 无权限建符号链接很常见
  }
  const archive = await import(pathToFileURL(PROJ).href + '/core/archive.mjs');
  const t0 = Date.now();
  let note = '';
  let verdict = 'ok';
  try {
    const r = archive.archiveSessions({ root, sessionsDir: path.join(home, 'sessions'), maxSessions: 50 });
    note = `total=${r.total} 用时 ${Date.now() - t0}ms`;
  } catch (e) {
    note = '抛错：' + e.message.slice(0, 80);
    verdict = 'WARN';
  }
  rec('sessions 里的符号链接', '低', verdict, note);
}

// 6. 单个会话文件 40MB
{
  const { home, root } = fresh('huge');
  mem.init({ root });
  const sd = path.join(home, 'sessions', '--ws--', 'sessH');
  fs.mkdirSync(sd, { recursive: true });
  const line = JSON.stringify({ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: 'x'.repeat(400) }] } });
  const body = '{"type":"session","id":"sessH"}\n' + (line + '\n').repeat(60000) + JSON.stringify({ type: 'assistant/message', seq: 2, data: { content: [{ type: 'text', text: 'ok' }] } }) + '\n';
  fs.writeFileSync(path.join(sd, 'sessH.jsonl'), body, 'utf8');
  const archive = await import(pathToFileURL(PROJ).href + '/core/archive.mjs');
  const t0 = Date.now();
  let note = '';
  let verdict = 'ok';
  try {
    const r = archive.archiveSessions({ root, sessionsDir: path.join(home, 'sessions'), maxSessions: 5 });
    const ms = Date.now() - t0;
    const rawDir = path.join(root, 'memory', 'L3_RAW');
    const size = fs.readdirSync(rawDir).reduce((a, f) => a + fs.statSync(path.join(rawDir, f)).size, 0);
    verdict = ms < 20000 ? 'ok' : 'WARN';
    note = `40MB 会话：${ms}ms，导出 ${(size / 1048576).toFixed(1)}MB`;
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('单个 40MB 会话文件', '中', verdict, note);
}

// 7. AGENTS.md 只有 begin 没有 end
{
  const { root } = fresh('halfmark');
  mem.init({ root });
  const f = path.join(root, 'AGENTS.md');
  const s = fs.readFileSync(f, 'utf8');
  const half = s.slice(0, s.indexOf('<!-- dsh-memory-layers:end -->'));
  fs.writeFileSync(f, '# 用户自己的\n\n' + half, 'utf8');
  let note = '';
  let verdict = 'ok';
  try {
    const r = mem.build({ root });
    const after = fs.readFileSync(f, 'utf8');
    const keptUser = after.includes('# 用户自己的');
    const refused = r.action === 'stray-marker';
    const r2 = mem.build({ root, repair: true });
    const after2 = fs.readFileSync(f, 'utf8');
    const ends2 = (after2.match(/dsh-memory-layers:end/g) || []).length;
    verdict = refused && keptUser && ends2 === 1 ? 'ok' : 'WARN';
    note = `首次=${r.action} 没吃用户内容=${keptUser} repair后=${r2.action} end=${ends2}`;
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'WARN';
  }
  rec('AGENTS.md 只有 begin 没 end', '中', verdict, note);
}

// 8. marker 出现在代码块里（用户文档粘贴）
{
  const { root } = fresh('fence');
  mem.init({ root });
  const f = path.join(root, 'AGENTS.md');
  mem.build({ root, allowAppend: true });
  const base = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, '```\n<!-- dsh-memory-layers:begin -->\n假的\n<!-- dsh-memory-layers:end -->\n```\n\n' + base, 'utf8');
  let note = '';
  let verdict = 'ok';
  try {
    mem.build({ root });
    const after = fs.readFileSync(f, 'utf8');
    const begins = (after.match(/dsh-memory-layers:begin/g) || []).length;
    verdict = begins === 1 ? 'ok' : 'WARN';
    note = `build 后 begin 标记数=${begins}（代码块里的算不算误判）`;
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'WARN';
  }
  rec('marker 出现在代码块里', '低', verdict, note);
}

// 9. recall 查询里带正则/超长
{
  const { root } = fresh('regex');
  mem.init({ root });
  mem.append({ root, text: '路由器 换成了 BE6500' });
  let note = '';
  let verdict = 'ok';
  try {
    const a = mem.recall({ root, query: '.*' });
    const b = mem.recall({ root, query: '('.repeat(50) });
    const c = mem.recall({ root, query: 'x'.repeat(20000) });
    note = `.* 命中 ${(a.hits || []).length}；括号串命中 ${(b.hits || []).length}；2 万字符查询 ${(c.hits || []).length}（未崩）`;
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('查询含正则元字符 / 超长', '中', verdict, note);
}

// 10. 两个进程同时 build
{
  const { root } = fresh('racebuild');
  mem.init({ root });
  const child = path.join(BASE, 'child-build.mjs');
  fs.writeFileSync(child, `import { build } from '${MEM}';\nfor (let i=0;i<20;i++) build({ root: ${JSON.stringify(root)} });\n`, 'utf8');
  const runs = [];
  for (let i = 0; i < 4; i++)
    runs.push(new Promise((res) => {
      const c = spawn(process.execPath, [child], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      let err = '';
      c.stderr.on('data', (d) => (err += d));
      c.on('close', (code) => res({ code, err }));
    }));
  const out = await Promise.all(runs);
  const s = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const begins = (s.match(/dsh-memory-layers:begin/g) || []).length;
  const ends = (s.match(/dsh-memory-layers:end/g) || []).length;
  const bad = out.filter((o) => o.code !== 0);
  const verdict = begins === 1 && ends === 1 && bad.length === 0 ? 'ok' : 'FAIL';
  rec('4 进程 × 20 次并发 build', '高', verdict, `begin=${begins} end=${ends} 失败进程=${bad.length}` + (bad[0] ? ' ' + bad[0].err.split('\n')[0] : ''));
}

// 11. 装在带空格的路径下（模拟 dsh 的 node_modules 安装位置）
{
  const dest = path.join(BASE, 'my proj');
  fs.mkdirSync(path.join(dest, 'core'), { recursive: true });
  fs.mkdirSync(path.join(dest, 'templates'), { recursive: true });
  for (const f of fs.readdirSync(path.join(PROJ, 'core'))) fs.copyFileSync(path.join(PROJ, 'core', f), path.join(dest, 'core', f));
  for (const f of fs.readdirSync(path.join(PROJ, 'templates'))) fs.copyFileSync(path.join(PROJ, 'templates', f), path.join(dest, 'templates', f));
  const mod = await import(pathToFileURL(dest).href.replace(/ /g, '%20') + '/core/mem.mjs');
  const root = path.join(BASE, 'ws-space-install');
  const home = path.join(BASE, 'home-space-install');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  process.env.DSH_HOME = home;
  let note = '';
  let verdict = 'FAIL';
  try {
    mod.init({ root });
    const sc = path.join(root, 'memory', 'scripts');
    const files = fs.existsSync(sc) ? fs.readdirSync(sc) : [];
    const ok = files.includes('mem.mjs') && files.includes('archive.mjs');
    verdict = ok ? 'ok' : 'FAIL';
    note = `脚本目录：${files.join(',') || '（空）'}`;
  } catch (e) {
    note = `抛 ${e.code || ''}：${String(e.message).slice(0, 100)}`;
  }
  rec('安装路径含空格（%20 URL 编码）', '高', verdict, note);
}

// 12. .last-dream 在未来（时钟回拨）
{
  const { root } = fresh('clock');
  mem.init({ root });
  const future = new Date(Date.now() + 86400000 * 400).toISOString();
  fs.writeFileSync(path.join(root, 'memory', '.last-dream'), future + '\n', 'utf8');
  let note = '';
  let verdict = 'ok';
  try {
    const d = mem.dreamStatus({ root });
    verdict = d.due === false || d.hint === false ? 'ok' : 'WARN';
    note = `daysAgo=${d.daysAgo} due=${d.due} hint=${d.hint}`;
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('.last-dream 在未来', '低', verdict, note);
}

// 13. .onboarding.json 的 steps 是数组（旧版格式）
{
  const { root } = fresh('oldsteps');
  mem.init({ root });
  const f = path.join(root, 'memory', '.onboarding.json');
  fs.writeFileSync(f, JSON.stringify({ fullScan: 'pending', steps: ['scan', 'backup'] }), 'utf8');
  let note = '';
  let verdict = 'ok';
  try {
    const st = mem.onboardingState({ root });
    mem.build({ root });
    verdict = Array.isArray(st.pendingSteps) ? 'ok' : 'WARN';
    note = `pending=${st.pending} pendingSteps=${JSON.stringify(st.pendingSteps)}`;
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('.onboarding.json 的 steps 是数组', '低', verdict, note);
}

// 14. triageCommit 带错 digest
{
  const { root } = fresh('digest');
  mem.init({ root });
  mem.append({ root, text: '一条缓冲' });
  let note = '';
  let verdict = 'FAIL';
  try {
    mem.triageCommit({ root, l3Summary: 'x', digest: 'deadbeefdead' });
    note = '竟然接受了错误 digest（会覆盖别人这期间的写入）';
  } catch (e) {
    verdict = 'ok';
    note = '拒绝：' + String(e.message).slice(0, 70);
  }
  rec('triageCommit 消化时 digest 不匹配', '高', verdict, note);
}

const fail = results.filter((r) => r.verdict === 'FAIL').length;
const warn = results.filter((r) => r.verdict === 'WARN').length;
console.log(`\n=== ${results.length} 项：FAIL ${fail} / WARN ${warn} / ok ${results.length - fail - warn} ===`);
fs.writeFileSync(path.join(BASE, 'report.json'), JSON.stringify(results, null, 2), 'utf8');
