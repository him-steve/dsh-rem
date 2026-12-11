// 第六轮：包装面与仓库卫生（grep 得到的东西，不涉及运行时）
import fs from 'node:fs';
import path from 'node:path'
import { fileURLToPath } from 'node:url';
import { spawnSync, execSync } from 'node:child_process';

const PROJ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NODE = process.execPath;
const res = [];
const rec = (name, sev, verdict, note) => {
  res.push({ name, sev, verdict, note });
  console.log(`${verdict === 'FAIL' ? 'FAIL' : verdict === 'WARN' ? 'WARN' : ' ok '} [${sev}] ${name} — ${note}`);
};
const read = (p) => fs.readFileSync(path.join(PROJ, p), 'utf8');
const run = (args, opts = {}) => spawnSync(NODE, args, { cwd: PROJ, encoding: 'utf8', ...opts });

// 1. package.json 能被解析，files 里的路径都存在
{
  const pkg = JSON.parse(read('package.json'));
  const missing = pkg.files.filter((f) => !fs.existsSync(path.join(PROJ, f)));
  rec('package.json 与 files', '高', missing.length === 0 ? 'ok' : 'FAIL', `name=${pkg.name} version=${pkg.version} 缺失=${JSON.stringify(missing)}`);
}

// 2. client.js / index.js / core 三份语法
{
  const files = ['index.js', 'client.js', 'core/mem.mjs', 'core/archive.mjs', 'tools/make-plain.mjs'];
  const bad = files.filter((f) => run(['--check', f]).status !== 0);
  rec('全部入口语法', '高', bad.length === 0 ? 'ok' : 'FAIL', bad.length ? '不过：' + bad.join(',') : '5 个文件都过');
}

// 3. cordis.patch.yml 形状
{
  const y = read('cordis.patch.yml');
  const hasName = /name:\s*'?dsh-rem'?/.test(y);
  const tabs = /\t/.test(y);
  rec('cordis.patch.yml', '高', hasName && !tabs ? 'ok' : 'FAIL', `name 对=${hasName} 含 tab=${tabs} 行数=${y.split(/\r?\n/).length}`);
}

// 4. README 里有市场能抓到的安装命令
{
  const r = read('README.md');
  const cmd = /dsh plugin --profile \w+ add github:him-steve\/dsh-rem/.test(r);
  const install = /## 装/.test(r);
  rec('README 安装命令（市场卡片抓这个）', '高', cmd && install ? 'ok' : 'FAIL', `命令=${cmd} 有装节=${install}`);
}

// 5. plain/ 重生成是幂等的
{
  const before = ['README.md', 'AGENTS.sample.md', 'memory/L1_CORE_MEMORY.md', 'memory/L2_KNOWLEDGE.md'].map((f) => [f, read(path.join('plain', f))]);
  const r1 = run(['tools/make-plain.mjs']);
  const after = ['README.md', 'AGENTS.sample.md', 'memory/L1_CORE_MEMORY.md', 'memory/L2_KNOWLEDGE.md'].map((f) => [f, read(path.join('plain', f))]);
  const same = before.every(([f, t], i) => t === after[i][1]);
  rec('plain 重生成幂等', '中', r1.status === 0 && same ? 'ok' : 'FAIL', `退出=${r1.status} 一致=${same} ${(r1.stdout || r1.stderr || '').trim().split(/\n/).pop()}`);
}

// 6. 仓库里没有私人信息的硬编码
{
  const ignored = new Set(['HANDOFF.md', 'PROJECT_NOTES.md']);
  const tracked = new Set(execSync('git ls-files', { cwd: PROJ }).toString().split(String.fromCharCode(10)).filter(Boolean));
  const files = fs.readdirSync(PROJ, { withFileTypes: true })
    .filter((d) => d.isFile() && !ignored.has(d.name) && tracked.has(d.name))
    .map((d) => d.name);
  const dirs = ['core', 'templates', 'plain', 'docs', 'tools', 'test', 'locale', 'presets'];
  const all = [...files.map((f) => [f, read(f)])];
  for (const d of dirs) {
    const walk = (p) => {
      for (const e of fs.readdirSync(path.join(PROJ, p), { withFileTypes: true })) {
        const rel = p + '/' + e.name;
        if (e.isDirectory()) walk(rel);
        else if (/\.(md|json|yml|mjs|js|svg)$/.test(e.name)) all.push([rel, read(rel)]);
      }
    };
    walk(d);
  }
  const hits = [];
  const patterns = [
    new RegExp('gh' + 'p_[A-Za-z0-9]{30,}'),  // GitHub token（拆开写，避免本文件自身被扫出字面量）
    /(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}/, // 内网地址
    /C:[\/](?:Users|temp)/i,        // 本机绝对路径
    /@localhost/i,
  ];
  for (const [f, t] of all) {
    if (f === 'test/chaos/06-repo.mjs') continue; // 检测器自身含模式字面量，跳过
    if (patterns.some((re) => re.test(t))) hits.push(f);
  }
  rec('仓库无私人信息', '高', hits.length === 0 ? 'ok' : 'FAIL', hits.length ? '命中：' + hits.join(',') : `扫了 ${all.length} 个文件`);
}

// 7. .gitignore 覆盖运行时产物
{
  const g = read('.gitignore');
  const need = ['memory_backups', 'node_modules'];
  const missing = need.filter((n) => !g.includes(n));
  rec('.gitignore', '中', missing.length === 0 ? 'ok' : 'WARN', missing.length ? '缺：' + missing.join(',') : g.split(/\r?\n/).filter(Boolean).join(' | '));
}

// 8. git 工作区没有未跟踪的垃圾
{
  const r = spawnSync('git', ['status', '--porcelain'], { cwd: PROJ, encoding: 'utf8' });
  const lines = (r.stdout || '').split(/\r?\n/).filter(Boolean);
  const untracked = lines.filter((l) => l.startsWith('??'));
  rec('git 工作区', '低', 'ok', `${lines.length} 个改动，其中未跟踪 ${untracked.length} 个` + (untracked.length ? '：' + untracked.map((l) => l.slice(3)).join(',') : ''));
}

// 9. templates 与 core 里的 FALLBACK 是否一致（防止两处漂移）
{
  const tpl = read('templates/L1_CORE_MEMORY.md');
  const mem = read('core/mem.mjs');
  const key = '结论先行';
  rec('L1 模板与 FALLBACK 同步', '中', tpl.includes(key) && mem.includes(key) ? 'ok' : 'WARN', `模板=${tpl.includes(key)} FALLBACK=${mem.includes(key)} 模板字节=${Buffer.byteLength(tpl)}`);
}

// 10. 文档里提到的工具名都存在
{
  const idx = read('index.js');
  const docs = read('README.md') + read('client.js') + read('plain/README.md');
  const tools = [...idx.matchAll(/name:\s*'(memory_[a-z_]+)'/g)].map((m) => m[1]);
  const mentioned = [...new Set([...docs.matchAll(/memory_[a-z_]+/g)].map((m) => m[0]))];
  const ghost = mentioned.filter((m) => !tools.includes(m) && !/^memory_(backups)$/.test(m));
  rec('文档里的工具名都真实存在', '中', ghost.length === 0 ? 'ok' : 'FAIL', `实现 ${tools.length} 个；文档提到但不存在：${JSON.stringify(ghost)}`);
}

const fail = res.filter((x) => x.verdict === 'FAIL').length;
const warn = res.filter((x) => x.verdict === 'WARN').length;
console.log(`\n=== ${res.length} 项：FAIL ${fail} / WARN ${warn} / ok ${res.length - fail - warn} ===`);
