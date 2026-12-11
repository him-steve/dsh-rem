// 破坏性测试 · 第三轮：真实会话格式、空文件、超长行、目录符号链接、超长路径、工具参数边界
import fs from 'node:fs';
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const mem = await import(pathToFileURL(PROJ).href + '/core/mem.mjs');
const archive = await import(pathToFileURL(PROJ).href + '/core/archive.mjs');

const BASE = path.join(os.tmpdir(), 'chaos-run3');
// 上一轮留下的 junction 要先按链接删（rmSync 会顺着链接把目标清掉，留下断链）
try { spawnSync('cmd', ['/c', 'rmdir', '/s', '/q', BASE.split('/').join(String.fromCharCode(92))]); } catch {}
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

// 1. 真实会话文件跑一遍（只统计，不打印内容）
{
  const realRoot = path.join(os.homedir(), '.dsh', 'sessions');
  let picked = null;
  try {
    for (const ws of fs.readdirSync(realRoot)) {
      const p1 = path.join(realRoot, ws);
      if (!fs.statSync(p1).isDirectory()) continue;
      for (const sid of fs.readdirSync(p1)) {
        const p2 = path.join(p1, sid);
        if (!fs.statSync(p2).isDirectory()) continue;
        for (const f of fs.readdirSync(p2)) {
          if (f.endsWith('.jsonl.zstd') || f.endsWith('.jsonl')) {
            picked = path.join(p2, f);
            break;
          }
        }
        if (picked) break;
      }
      if (picked) break;
    }
  } catch (e) {}
  if (!picked) {
    rec('真实会话解析', '高', 'WARN', '本机没找到会话文件');
  } else {
    const { home, root } = fresh('real');
    mem.init({ root });
    const sd = path.join(home, 'sessions', '--ws--', 'S');
    fs.mkdirSync(sd, { recursive: true });
    fs.copyFileSync(picked, path.join(sd, path.basename(picked)));
    let note = '';
    let verdict = 'ok';
    try {
      const r = archive.archiveSessions({ root, sessionsDir: path.join(home, 'sessions'), maxSessions: 5, all: true });
      const rawDir = path.join(root, 'memory', 'L3_RAW');
      const files = fs.readdirSync(rawDir).filter((f) => f.endsWith('.md'));
      const body = files.length ? fs.readFileSync(path.join(rawDir, files[0]), 'utf8') : '';
      const hasText = body.includes('### 用户') || body.includes('### 助手') || body.length > 200;
      verdict = files.length === 1 && hasText ? 'ok' : 'FAIL';
      note = `${path.basename(picked)} → 导出 ${files.length} 篇，${body.length} 字符，含对话段=${hasText}`;
    } catch (e) {
      verdict = 'FAIL';
      note = '抛错：' + String(e.message).slice(0, 120);
    }
    rec('真实会话解析', '高', verdict, note);
  }
}

// 2. L1 是 0 字节
{
  const { root } = fresh('emptyl1');
  mem.init({ root });
  fs.writeFileSync(path.join(root, 'memory', 'L1_CORE_MEMORY.md'), '', 'utf8');
  let note = '';
  let verdict = 'ok';
  try {
    const r = mem.build({ root });
    const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
    verdict = r.action ? 'WARN' : 'ok';
    note = `action=${r.action}，AGENTS.md 记忆段${agents.includes('dsh-memory-layers:begin') ? '已写' : '未写'}`;
  } catch (e) {
    note = `拒绝：${e.code} ${String(e.message).slice(0, 60)}`;
  }
  rec('L1 是 0 字节', '中', verdict, note);
}

// 3. 会话文件 0 字节
{
  const { home, root } = fresh('zerosess');
  mem.init({ root });
  const sd = path.join(home, 'sessions', '--ws--', 'Z');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'Z.jsonl'), '', 'utf8');
  let note = '';
  let verdict = 'ok';
  try {
    const r = archive.archiveSessions({ root, sessionsDir: path.join(home, 'sessions'), maxSessions: 5, all: true });
    note = `total=${r.total} skipped=${r.skipped} remaining=${r.remaining}`;
    verdict = r.remaining === 0 ? 'ok' : 'WARN';
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('会话文件 0 字节', '中', verdict, note);
}

// 4. 单行 10MB 的 JSONL
{
  const { home, root } = fresh('longline');
  mem.init({ root });
  const sd = path.join(home, 'sessions', '--ws--', 'L');
  fs.mkdirSync(sd, { recursive: true });
  const big = JSON.stringify({ type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: 'y'.repeat(10 * 1024 * 1024) }] } });
  fs.writeFileSync(path.join(sd, 'L.jsonl'), '{"type":"session","id":"L"}\n' + big + '\n', 'utf8');
  const t0 = Date.now();
  let note = '';
  let verdict = 'ok';
  try {
    const r = archive.archiveSessions({ root, sessionsDir: path.join(home, 'sessions'), maxSessions: 5, all: true });
    const ms = Date.now() - t0;
    verdict = ms < 15000 ? 'ok' : 'WARN';
    note = `10MB 单行：${ms}ms total=${r.total}`;
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('单行 10MB', '低', verdict, note);
}

// 5. memory 目录是 junction 指向别处
{
  const { root } = fresh('junc');
  mem.init({ root });
  const real = path.join(BASE, 'real-memory');
  fs.renameSync(path.join(root, 'memory'), real);
  let note = '';
  let verdict = 'ok';
  try {
    const r = spawnSync('cmd', ['/c', 'mklink', '/J', path.join(root, 'memory'), real], { encoding: 'utf8' });
    if (r.status !== 0) {
      note = '建 junction 失败（权限），跳过';
      verdict = 'WARN';
    } else {
      const a = mem.append({ root, text: '通过 junction 写一条' });
      const s = mem.status({ root });
      note = `append ok=${a.ok} 缓冲条数=${a.lines} status.buffer=${JSON.stringify(s.buffer || s).slice(0, 60)}`;
    }
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('memory 是 junction', '中', verdict, note);
}

// 6. exportPack 遇到 GBK 的 L1
{
  const { root } = fresh('packgbk');
  mem.init({ root });
  fs.writeFileSync(path.join(root, 'memory', 'L1_CORE_MEMORY.md'), Buffer.from([0xc9, 0xed, 0xb7, 0xdd]), 'utf8');
  let note = '';
  let verdict = 'WARN';
  try {
    const p = mem.exportPack({ root });
    note = `照样打包了（${p.bytes} 字节）——乱码会跟着走`;
  } catch (e) {
    verdict = 'ok';
    note = `拒绝：${e.code}`;
  }
  rec('打包 GBK 的 L1', '中', verdict, note);
}

// 7. AGENTS.md 5MB
{
  const { root } = fresh('bigagents');
  mem.init({ root });
  const f = path.join(root, 'AGENTS.md');
  fs.writeFileSync(f, ('# 历史备注\n' + 'z'.repeat(200) + '\n').repeat(25000), 'utf8');
  const size = fs.statSync(f).size;
  const t0 = Date.now();
  let note = '';
  let verdict = 'ok';
  try {
    mem.build({ root, allowAppend: true });
    const ms = Date.now() - t0;
    verdict = ms < 8000 ? 'ok' : 'WARN';
    note = `5MB AGENTS.md 追加：${ms}ms（原 ${(size / 1048576).toFixed(1)}MB）`;
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('AGENTS.md 5MB', '低', verdict, note);
}

// 8. 超长路径（>260）
{
  const deep = path.join(BASE, 'ws-deep', 'a'.repeat(60), 'b'.repeat(60), 'c'.repeat(60));
  let note = '';
  let verdict = 'ok';
  try {
    fs.mkdirSync(deep, { recursive: true });
    process.env.DSH_HOME = path.join(BASE, 'home-deep');
    fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
    mem.init({ root: deep });
    mem.append({ root: deep, text: '长路径下写一条' });
    note = 'init + append 都成功（路径 ' + deep.length + ' 字符）';
  } catch (e) {
    note = `抛 ${e.code}：${String(e.message).slice(0, 80)}`;
    verdict = /ENAMETOOLONG|ENOENT|EPERM/.test(String(e.code)) ? 'WARN' : 'FAIL';
  }
  rec('路径超 260 字符', '低', verdict, note);
}

// 9. archiveSessions 的 maxSessions 边界
{
  const { home, root } = fresh('cap');
  mem.init({ root });
  const sd = path.join(home, 'sessions');
  for (let i = 0; i < 3; i++) {
    const d = path.join(sd, '--ws--', 'S' + i);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'S' + i + '.jsonl'), JSON.stringify({ type: 'session', id: 'S' + i }) + '\n', 'utf8');
  }
  const out = [];
  for (const n of [0, -5, 1, 100000]) {
    try {
      const r = archive.archiveSessions({ root, sessionsDir: sd, maxSessions: n });
      out.push(`${n}→total=${r.total}`);
    } catch (e) {
      out.push(`${n}→抛 ${e.code}`);
    }
  }
  const bad = out.filter((x) => /抛/.test(x)).length;
  rec('maxSessions 边界（0/-5/1/99999）', '中', bad ? 'FAIL' : 'ok', out.join('；'));
}

// 10. cfg.dir 覆盖目录
{
  const { root } = fresh('cfddir');
  mem.init({ root });
  const alt = path.join(BASE, 'alt-memory');
  fs.mkdirSync(alt, { recursive: true });
  let note = '';
  let verdict = 'ok';
  try {
    mem.init({ root, cfg: { dir: alt } });
    const files = fs.readdirSync(alt);
    note = `cfg.dir 生效：${files.length} 个文件` + (files.length ? '' : '（空，可疑）');
    verdict = files.length > 0 ? 'ok' : 'FAIL';
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('cfg.dir 指向别处', '低', verdict, note);
}

// 11. L2 文件被删掉后 append/commit
{
  const { root } = fresh('nol2');
  mem.init({ root });
  fs.rmSync(path.join(root, 'memory', 'L2_KNOWLEDGE.md'));
  let note = '';
  let verdict = 'ok';
  try {
    mem.append({ root, text: '写进 L2', layer: 'l2' });
    note = '竟然写成功了（会静默建文件？）';
    verdict = 'WARN';
  } catch (e) {
    note = `拒绝：${e.code}`;
  }
  const st = mem.status({ root });
  rec('L2 被删后写 L2', '中', verdict, note);
}

// 12. 同一份 memory 被两个工作区共用（junction）
{
  const { root } = fresh('share1');
  mem.init({ root });
  const root2 = path.join(BASE, 'ws-share-2');
  fs.mkdirSync(root2, { recursive: true });
  let note = '';
  let verdict = 'ok';
  try {
    const r = spawnSync('cmd', ['/c', 'mklink', '/J', path.join(root2, 'memory'), path.join(root, 'memory')], { encoding: 'utf8' });
    if (r.status !== 0) {
      note = '建 junction 失败，跳过';
      verdict = 'WARN';
    } else {
      mem.build({ root });
      mem.build({ root: root2 });
      const a = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8').match(/dsh-memory-layers:begin/g).length;
      const b = fs.readFileSync(path.join(root2, 'AGENTS.md'), 'utf8').match(/dsh-memory-layers:begin/g).length;
      note = `两个工作区各自 AGENTS.md 段数：${a} / ${b}（memory 共用）`;
      verdict = a === 1 && b === 1 ? 'ok' : 'FAIL';
    }
  } catch (e) {
    note = '抛错：' + String(e.message).slice(0, 80);
    verdict = 'FAIL';
  }
  rec('两个工作区共用 memory', '中', verdict, note);
}

const fail = results.filter((r) => r.verdict === 'FAIL').length;
const warn = results.filter((r) => r.verdict === 'WARN').length;
console.log(`\n=== ${results.length} 项：FAIL ${fail} / WARN ${warn} / ok ${results.length - fail - warn} ===`);
fs.writeFileSync(path.join(BASE, 'report.json'), JSON.stringify(results, null, 2), 'utf8');
