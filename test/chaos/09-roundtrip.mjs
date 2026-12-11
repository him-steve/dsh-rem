// 第九轮：导入/打包往返、恢复快照、memo、topics、整目录被删
import fs from 'node:fs'
import os from 'node:os';
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = path.join(os.tmpdir(), 'chaos-run9');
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

// 1. 打包 → 新工作区导入 → 内容一致
{
  const a = fresh('src');
  mem.init({ root: a.root });
  mem.append({ root: a.root, text: '源工作区的第一条', layer: 'l2' });
  mem.append({ root: a.root, text: '源工作区的第二条', layer: 'l3' });
  const pack = mem.exportPack({ root: a.root, withRaw: true });
  const b = fresh('dst');
  const r = mem.importPack({ root: b.root, from: pack.file });
  const l2 = fs.readFileSync(path.join(b.root, 'memory', 'L2_KNOWLEDGE.md'), 'utf8');
  const ok = l2.includes('源工作区的第一条') && r.imported > 0;
  rec('打包 → 导入往返', '高', ok ? 'ok' : 'FAIL', `导入 ${r.imported} 个文件，L2 命中=${l2.includes('源工作区的第一条')}`);
}

// 2. 从快照恢复
{
  const { root } = fresh('restore');
  mem.init({ root });
  mem.append({ root, text: '快照前的痕迹', layer: 'l2' });
  const snap = mem.backup({ root });
  fs.writeFileSync(path.join(root, 'memory', 'L2_KNOWLEDGE.md'), '## 一、被改坏了\n\n- 垃圾\n', 'utf8');
  const r = mem.restoreSnapshot({ root, from: snap.dir });
  const l2 = fs.readFileSync(path.join(root, 'memory', 'L2_KNOWLEDGE.md'), 'utf8');
  rec('从快照恢复', '高', l2.includes('快照前的痕迹') ? 'ok' : 'FAIL', `恢复 ${r && r.restored} 个文件，命中=${l2.includes('快照前的痕迹')}`);
}

// 3. 手机随手记（memo/）
{
  const { root } = fresh('memo');
  mem.init({ root });
  const dir = path.join(root, 'memory', 'memo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'inbox.log'), '- 手机上记的一条：路由器换了\n', 'utf8');
  const t = mem.triage({ root });
  const seen = JSON.stringify(t).includes('路由器换了');
  rec('memo 目录能被整理看见', '中', seen ? 'ok' : 'WARN', `triage 里有=${seen} memo.lines=${t.memo && t.memo.lines}`);
}

// 4. topics/ 主题文件能被 recall 搜到
{
  const { root } = fresh('topics');
  mem.init({ root });
  const dir = path.join(root, 'memory', 'topics');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pve.md'), '# PVE 主机\n\n- 跑着三台虚拟机\n', 'utf8');
  const r = mem.recall({ root, query: '三台虚拟机' });
  const hits = r.hits || [];
  const ok = hits.some((h) => String(h.file || '').includes('topics'));
  rec('topics 能被 recall 命中', '中', ok ? 'ok' : 'FAIL', `命中 ${hits.length} 条，来自 topics=${ok}`);
}

// 5. 整个 memory/ 被删之后
{
  const { root } = fresh('deleted');
  mem.init({ root });
  fs.rmSync(path.join(root, 'memory'), { recursive: true, force: true });
  let threw = false;
  let s = null;
  let d = null;
  try { s = mem.status({ root }); d = mem.doctor({ root }); } catch { threw = true; }
  rec('memory 被删后 status/doctor', '高', !threw && s && d && d.ok === false ? 'ok' : 'FAIL', threw ? '抛异常' : `status.exists=${s.exists} doctor.ok=${d.ok}`);
}

// 6. import 一个不存在的包
{
  const { root } = fresh('badimport');
  mem.init({ root });
  let threw = false;
  let msg = '';
  try { mem.importPack({ root, from: path.join(BASE, 'nope.md') }); } catch (e) { threw = true; msg = String(e && e.code || e.message); }
  rec('导入不存在的包', '中', threw ? 'ok' : 'WARN', threw ? '抛了（有明确错误）：' + msg : '没抛，静默通过');
}

// 7. 同名导入冲突（已有记忆再导入一次）
{
  const a = fresh('src2');
  mem.init({ root: a.root });
  mem.append({ root: a.root, text: '唯一一条', layer: 'l2' });
  const pack = mem.exportPack({ root: a.root });
  const b = fresh('dst2');
  mem.init({ root: b.root });
  const r1 = mem.importPack({ root: b.root, from: pack.file });
  const r2 = mem.importPack({ root: b.root, from: pack.file });
  const l2 = fs.readFileSync(path.join(b.root, 'memory', 'L2_KNOWLEDGE.md'), 'utf8');
  const dup = (l2.match(/唯一一条/g) || []).length;
  rec('重复导入不重复写', '中', dup === 1 ? 'ok' : 'WARN', `第一次 ${r1.imported} 个，第二次 ${r2.imported} 个，L2 里出现 ${dup} 次`);
}

const fail = res.filter((x) => x.verdict === 'FAIL').length;
const warn = res.filter((x) => x.verdict === 'WARN').length;
console.log(`\n=== ${res.length} 项：FAIL ${fail} / WARN ${warn} / ok ${res.length - fail - warn} ===`);
