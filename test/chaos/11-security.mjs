// 第十一轮：导入路径穿越、围栏嵌套、文本里的 marker
import fs from 'node:fs'
import os from 'node:os';
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url';
const PROJ=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const BASE=path.join(os.tmpdir(), 'chaos-run11'); fs.rmSync(BASE,{recursive:true,force:true}); fs.mkdirSync(BASE,{recursive:true});
process.env.DSH_HOME=path.join(BASE,'home');
const mem=await import(pathToFileURL(PROJ).href+'/core/mem.mjs');
const res=[]; const rec=(n,s,v,note)=>{res.push({n,v});console.log(`${v==='FAIL'?'FAIL':v==='WARN'?'WARN':' ok '} [${s}] ${n} — ${note}`)};
const root=path.join(BASE,'ws'); fs.mkdirSync(root,{recursive:true}); mem.init({root});

// 1. 路径穿越的包段要被跳过
{
  const pack=path.join(BASE,"pack-evil.md");
  fs.writeFileSync(pack,[
    '# 包','','<!-- file: ../../evil.md -->','','````text','坏东西','````','',
    '<!-- file: memory/ok.md -->','','````text','好东西','````','',
    '<!-- file: ../abs-evil.md -->','','````text','绝对路径','````',''
  ].join('\n'),'utf8');
  const r=mem.importPack({root,from:pack});
  const escaped=fs.existsSync(path.join(BASE,'evil.md'))||fs.existsSync(path.join(os.tmpdir(),'abs-evil.md'));
  const ok=!escaped && r.files.every(f=>f.startsWith('memory/'));
  rec('导入时路径穿越被拦', '高', ok?'ok':'FAIL', `写入=${JSON.stringify(r.files)} 逃逸=${escaped}`);
}

// 2. 正文里含 ``` 的围栏不把内容截断
{
  const pack=path.join(BASE,'fence.md');
  fs.writeFileSync(pack,['# 包','','<!-- file: memory/L2_KNOWLEDGE.md -->','','`````text','## 一、外面','','```js','console.log(1)','```','','`````',''].join('\n'),'utf8');
  const r=mem.importPack({root,from:pack});
  const t=fs.readFileSync(path.join(root,'memory','L2_KNOWLEDGE.md'),'utf8');
  rec('围栏里的围栏', '中', t.includes('console.log(1)')?'ok':'FAIL', `写回 ${r.imported} 个，含内层围栏=${t.includes('console.log(1)')}`);
}

// 3. 用户内容里出现记忆 marker，不该被当成插件段吞掉
{
  const r2=path.join(BASE,'ws-marker'); fs.mkdirSync(r2,{recursive:true});
  mem.init({root:r2});
  fs.appendFileSync(path.join(r2,'AGENTS.md'),'\n我自己的笔记\n<!-- dsh-memory-layers:begin --> 这是我写给自己看的\n');
  const b=mem.build({root:r2});
  const s=fs.readFileSync(path.join(r2,'AGENTS.md'),'utf8');
  rec('用户文本里的 marker', '中', /我自己的笔记/.test(s)?'ok':'WARN', `build=${b.action} 用户笔记还在=${/我自己的笔记/.test(s)}`);
}

const warn=res.filter(x=>x.v==='WARN').length;
const fail=res.filter(x=>x.v==='FAIL').length;
console.log(`\n=== ${res.length} 项：FAIL ${fail} / WARN ${warn} / ok ${res.length-fail-warn} ===`);
