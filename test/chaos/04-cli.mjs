// 破坏性测试 · 第四轮：CLI 全链路、工具层参数边界、卸载残留、超大衣包、并发混合写
import fs from 'node:fs';
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = PROJ + '/core/mem.mjs';
const mem = await import(pathToFileURL(CLI).href);

const BASE = path.join(os.tmpdir(), 'chaos-run4');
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
const runCli = (args, home) =>
  spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home },
    timeout: 120000,
  });

// 1. CLI 全链路：init → archive → triage → commit（用真会话）
{
  const real = path.join(os.homedir(), '.dsh', 'sessions');
  const { home, root } = fresh('cli');
  const sd = path.join(home, 'sessions', '--ws--', 'S');
  fs.mkdirSync(sd, { recursive: true });
  let copied = 0;
  try {
    outer: for (const ws of fs.readdirSync(real)) {
      const p1 = path.join(real, ws);
      if (!fs.statSync(p1).isDirectory()) continue;
      for (const sid of fs.readdirSync(p1)) {
        const p2 = path.join(p1, sid);
        if (!fs.statSync(p2).isDirectory()) continue;
        for (const f of fs.readdirSync(p2)) {
          if (/\.jsonl(\.zstd)?$/.test(f)) {
            fs.copyFileSync(path.join(p2, f), path.join(sd, 'r' + copied + path.extname(f)));
            copied++;
            if (copied >= 3) break outer;
          }
        }
      }
    }
  } catch (e) {}

  const steps = [];
  const a = runCli(['init', '--root', root], home);
  steps.push('init=' + a.status);
  const b = runCli(['archive', '--root', root], home);
  steps.push('archive=' + b.status);
  const c = runCli(['status', '--root', root, '--json'], home);
  steps.push('status=' + c.status);
  let obj = null;
  try { obj = JSON.parse(c.stdout); } catch {}
  const d = runCli(['triage', '--root', root, '--json'], home);
  steps.push('triage=' + d.status);
  let tri = null;
  try { tri = JSON.parse(d.stdout); } catch {}
  let commitOk = 'n/a';
  if (tri && tri.buffer && tri.buffer.digest) {
    const e = runCli(['commit', '--root', root, '--digest', tri.buffer.digest, '--note', 'chaos 测试'], home);
    commitOk = String(e.status);
    steps.push('commit=' + e.status);
  }
  const errors = [a, b, c, d].filter((r) => r.status !== 0).map((r) => String(r.stderr).split('\n')[0]);
  const verdict = errors.length ? 'FAIL' : 'ok';
  rec('CLI 全链路（真会话）', '高', verdict, `会话 ${copied} 个 · ${steps.join(' ')}` + (errors.length ? ' · ' + errors[0].slice(0, 120) : ''));
}

// 2. status 在没有 memory 的工作区
{
  const { root } = fresh('nostatus');
  let note = '';
  let verdict = 'ok';
  try {
    const s = mem.status({ root });
    verdict = s.initialized === false || s.memoryExists === false || !s.l1 ? 'ok' : 'WARN';
    note = '返回 ' + JSON.stringify(s).slice(0, 100);
  } catch (e) {
    note = `抛 ${e.code}：${String(e.message).slice(0, 60)}`;
    verdict = e.code === 'NO_ROOT' || e.code === 'NO_MEM' ? 'ok' : 'WARN';
  }
  rec('status 在未初始化工作区', '中', verdict, note);
}

// 3. 卸载残留：completeOnboarding 之后
{
  const { root } = fresh('uninst');
  mem.init({ root });
  const f = path.join(root, 'AGENTS.md');
  fs.writeFileSync(f, '# 我自己的规矩\n\n- 别动\n', 'utf8');
  mem.build({ root, allowAppend: true });
  mem.completeOnboarding({ root });
  const s = fs.readFileSync(f, 'utf8');
  const hasBlock = s.includes("dsh-memory-layers:onboarding");
  const keepUser = s.includes('别动');
  const onb = fs.existsSync(path.join(root, 'memory', '.onboarding.json'));
  const verdict = !hasBlock && keepUser ? 'ok' : 'FAIL';
  rec('收尾后 AGENTS.md 是否干净', '高', verdict, `记忆段=${hasBlock} 用户内容保留=${keepUser} .onboarding.json 还在=${onb}`);
}

// 4. 打包 50MB 的 L3
{
  const { root } = fresh('bigpack');
  mem.init({ root });
  const l3 = path.join(root, 'memory', 'L3_ARCHIVE_MEMORY.md');
  const chunk = '## 记录\n' + 'q'.repeat(2000) + '\n';
  fs.writeFileSync(l3, chunk.repeat(25000), 'utf8');
  const t0 = Date.now();
  let note = '';
  let verdict = 'ok';
  try {
    const p = mem.exportPack({ root });
    const ms = Date.now() - t0;
    verdict = ms < 20000 ? 'ok' : 'WARN';
    note = `50MB L3 打包：${ms}ms，输出 ${(p.bytes / 1048576).toFixed(1)}MB`;
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('L3 有 50MB 时打包', '中', verdict, note);
}

// 5. AGENTS.md 只有记忆段，没有用户内容
{
  const { root } = fresh('onlyblock');
  mem.init({ root });
  mem.build({ root });
  mem.build({ root });
  const s = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const begins = (s.match(/dsh-memory-layers:begin/g) || []).length;
  const blankRuns = (s.match(/\n{4,}/g) || []).length;
  rec('AGENTS.md 只有记忆段', '低', begins === 1 && blankRuns === 0 ? 'ok' : 'WARN', `段数=${begins} 连续空行组=${blankRuns}`);
}

// 6. recall 的 limit 精确性
{
  const { root } = fresh('limit');
  mem.init({ root });
  for (let i = 0; i < 50; i++) mem.append({ root, text: '测试条目 ' + i });
  const r = mem.recall({ root, query: '测试条目', limit: 7 });
  const hits = r.hits || [];
  rec('recall limit=7', '低', hits.length <= 7 ? 'ok' : 'FAIL', `返回 ${hits.length} 条`);
}

// 7. 并发混合：append 与 build 同时跑
{
  const { root } = fresh('mix');
  mem.init({ root });
  const child = path.join(BASE, 'child-mix.mjs');
  fs.writeFileSync(
    child,
    `import fs from 'node:fs';\nimport { append, build } from '${pathToFileURL(CLI).href}';\n` +
      `for (let i=0;i<15;i++){ append({root:${JSON.stringify(root)},text:'m'+i}); build({root:${JSON.stringify(root)}}); }\n`,
    'utf8'
  );
  const runs = [];
  for (let i = 0; i < 4; i++)
    runs.push(new Promise((res) => {
      const c = spawn(process.execPath, [child], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      let err = '';
      c.stderr.on('data', (d) => (err += d));
      c.on('close', (code) => res({ code, err }));
    }));
  const out = await Promise.all(runs);
  const buf = fs.readFileSync(path.join(root, 'memory', 'temp_new_memory.log'), 'utf8').split(/\r?\n/).filter((x) => x.trim());
  const s = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const begins = (s.match(/dsh-memory-layers:begin/g) || []).length;
  const bad = out.filter((o) => o.code !== 0).length;
  const verdict = buf.length === 60 && begins === 1 && bad === 0 ? 'ok' : 'FAIL';
  rec('4 进程 append+build 混跑', '高', verdict, `缓冲 ${buf.length}/60，段数=${begins}，失败=${bad}`);
}

// 8. 工具层参数边界（index.js，P1 之后的 4 个工具）
{
  process.env.DSH_HOME = path.join(BASE, 'home-tools');
  fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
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
  const byName = Object.fromEntries(registered.map((t) => [t.name, t]));
  const root = path.join(BASE, 'ws-tools');
  fs.mkdirSync(root, { recursive: true });
  const mem = await import(pathToFileURL(path.join(PROJ, 'core', 'mem.mjs')).href);
  mem.init({ root });
  const out = [];
  let verdict = 'ok';
  const want = ['memory_recall', 'memory_append', 'memory_status', 'memory_triage'];
  for (const n of want) if (!byName[n]) { verdict = 'FAIL'; out.push('缺工具 ' + n); }
  const call = async (name, args) => {
    try { return String(await byName[name].execute(args, {})); } catch (e) { out.push(name + ' 抛 ' + (e.code || e.message)); return ''; }
  };
  const r1 = await call('memory_append', { root, text: 'z'.repeat(1024 * 1024) });
  out.push('1MB append → ' + (/长|截断|拆|警告|过大/.test(r1) ? '有提醒' : '无提醒'));
  const r2 = await call('memory_append', { root, text: '' });
  out.push('空 append → ' + (r2 ? r2.slice(0, 24).replace(/\n/g, ' ') : '空返回'));
  const r3 = await call('memory_status', { root: path.join(BASE, 'nope') });
  out.push('坏 root status → ' + (r3 ? '有文本' : '空返回'));
  const r4 = await call('memory_recall', { root, query: '' });
  out.push('空查询 recall → ' + (r4 ? r4.slice(0, 24).replace(/\n/g, ' ') : '空返回'));
  rec('工具层参数边界', '中', verdict, out.join('；'));
}

const fail = results.filter((r) => r.verdict === 'FAIL').length;
const warn = results.filter((r) => r.verdict === 'WARN').length;
console.log(`\n=== ${results.length} 项：FAIL ${fail} / WARN ${warn} / ok ${results.length - fail - warn} ===`);
fs.writeFileSync(path.join(BASE, 'report.json'), JSON.stringify(results, null, 2), 'utf8');
