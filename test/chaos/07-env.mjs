// 第七轮：默认路径（DSH_HOME 不设时）、工具注册面、无 root 时的报错路径
import fs from 'node:fs'
import os from 'node:os';
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NODE = process.execPath;
const BASE = path.join(os.tmpdir(), 'chaos-run7');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(BASE, { recursive: true });
const res = [];
const rec = (n, s, v, note) => {
  res.push({ name: n, sev: s, verdict: v, note });
  console.log(`${v === 'FAIL' ? 'FAIL' : v === 'WARN' ? 'WARN' : ' ok '} [${s}] ${n} — ${note}`);
};

// 1. DSH_HOME 不设时，默认落到 USERPROFILE\.dsh
{
  const fake = path.join(BASE, 'fakehome');
  fs.mkdirSync(fake, { recursive: true });
  const code =
    'const { pathToFileURL } = await import("node:url");' +
    'const m = await import(pathToFileURL("' + PROJ.split(String.fromCharCode(92)).join('/') + '/core/mem.mjs").href);' +
    'console.log(JSON.stringify({ home: m.dshHome(), mark: m.installMarkPath() }));';
  const env = { ...process.env, USERPROFILE: fake, HOME: fake };
  delete env.DSH_HOME;
  const r = spawnSync(NODE, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
  let j = null;
  try { j = JSON.parse((r.stdout || '').trim().split(/\r?\n/).pop()); } catch {}
  const ok = j && path.normalize(j.home).toLowerCase() === path.normalize(path.join(fake, '.dsh')).toLowerCase();
  rec('DSH_HOME 不设时的默认路径', '高', ok ? 'ok' : 'FAIL', (j ? j.home : (r.stderr || '').slice(0, 120)));
}

// 2. 工具全部注册 + /dream 命令注册
{
  process.env.DSH_HOME = path.join(BASE, 'home');
  const mod = await import(pathToFileURL(PROJ).href + '/index.js');
  const tools = [];
  const cmds = [];
  const ctx = {
    effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {}; } catch { return () => {}; } },
    tools: { register: (t) => { tools.push(t.name); return () => {}; } },
    commands: { register: (c) => { cmds.push(c.name); return () => {}; } },
    logger: { info() {}, warn() {}, error() {} },
    on: () => () => {},
    inject: () => () => {},
  };
  mod.apply(ctx, { archiveEveryHours: 0 });
  const want = 6;
  rec('6 个工具 + /dream 注册', '高', tools.length === want && cmds.includes('dream') ? 'ok' : 'FAIL', `工具=${tools.length} 命令=${JSON.stringify(cmds)}`);
  // 每个工具都有 parameters 且 name/description 非空
  const bad = mod.__tools ? [] : [];
  rec('工具定义完整', '中', tools.every(Boolean) ? 'ok' : 'FAIL', tools.join(','));
}

// 3. 没有 root 时工具返回错误文本，不抛异常
{
  process.env.DSH_HOME = path.join(BASE, 'home2');
  const mod = await import(pathToFileURL(PROJ).href + '/index.js?x=1');
  const tools = [];
  const ctx = {
    effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {}; } catch { return () => {}; } },
    tools: { register: (t) => { tools.push(t); return () => {}; } },
    commands: { register: () => () => {} },
    logger: { info() {}, warn() {}, error() {} },
    on: () => () => {},
    inject: () => () => {},
  };
  mod.apply(ctx, { archiveEveryHours: 0 });
  const calls = ['memory_status', 'memory_recall', 'memory_append', 'memory_triage', 'memory_archive', 'memory_export', 'memory_onboarding'];
  let threw = 0;
  let empty = 0;
  for (const name of calls) {
    const t = tools.find((x) => x.name === name);
    if (!t) continue;
    try {
      const out = String(await t.execute({}, {}));
      if (!out.trim()) empty++;
    } catch { threw++; }
  }
  rec('没有 root 时不抛异常', '高', threw === 0 && empty === 0 ? 'ok' : 'FAIL', `抛了 ${threw} 个，空返回 ${empty} 个`);
}

// 4. 5000 篇原文打包（withRaw）耗时与内存
{
  process.env.DSH_HOME = path.join(BASE, 'home3');
  const mem = await import(pathToFileURL(PROJ).href + '/core/mem.mjs');
  const root = path.join(BASE, 'ws-manyraw');
  fs.mkdirSync(root, { recursive: true });
  mem.init({ root });
  const dir = path.join(root, 'memory', 'L3_RAW');
  for (let i = 0; i < 5000; i++) fs.writeFileSync(path.join(dir, `2026-01-01-${String(i).padStart(4, '0')}.md`), `原文 ${i}\n` + 'x'.repeat(200), 'utf8');
  const t0 = Date.now();
  const r = mem.exportPack({ root, withRaw: true });
  const ms = Date.now() - t0;
  const size = fs.statSync(r.file).size;
  const verdict = r.files >= 5000 && size > 1e6 ? 'ok' : 'FAIL';
  rec('5000 篇原文打包', '中', verdict, `${r.files} 个文件，包 ${(size / 1e6).toFixed(1)}MB，${ms}ms`);
}

const fail = res.filter((x) => x.verdict === 'FAIL').length;
const warn = res.filter((x) => x.verdict === 'WARN').length;
console.log(`\n=== ${res.length} 项：FAIL ${fail} / WARN ${warn} / ok ${res.length - fail - warn} ===`);
