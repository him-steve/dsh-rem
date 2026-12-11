# dsh-rem

给 DSH 的分层记忆：工作区里几个 Markdown 文件，每轮只注入约 1.4 KB，其余按需检索。

中文 | [English](README.en.md)

[![release](https://img.shields.io/github/v/release/him-steve/dsh-rem?label=release)](https://github.com/him-steve/dsh-rem/releases)
[![license](https://img.shields.io/github/license/him-steve/dsh-rem?label=license)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.2.x-4d6bfe)](https://github.com/deepseek-ai)

## v0.3.3 新增（2026-12-11）

- **纯文件版提示词打磨**：把插件版沉淀的保命纪律写进文件版——瞬时运行态不等于配置作废、改 L2 前先把旧条入 L3、精确值照抄不记过程垃圾、写入前去重；L1 保持 1750 B（上限 1800）。
- **根文件版挂载更稳**：补全 、 等客户端入口；已有旧记忆说明时先去重合并，不盲目覆写。

## v0.3.1 新增（2026-12-11）

- **一键提炼全部历史**：检测到未导入会话时，主按钮「✨ 一键提炼全部历史（N 个会话）」在后台按每批 5 个执行「导入 → 立即提炼落盘」；面板实时显示进度（X / Y 个会话 · 已沉淀 Z 条结论），可暂停。
- **重启自动续跑**：进度写入 `memory/.onboard-job.json`，关掉窗口或重启 DSH 后自动从断点静默接续；先校验 LLM 凭据，没配 key 直接提示，绝不空跑生成垃圾提案。

## v0.3.0（2026-12-11）

- **冷启动自动建库**：新工作区首次加载、首次调用工具或打开面板时，自动从内置模板补齐 L0/L1/L2/L3/GLOBAL_L1/recall_map.json；已有文件绝不覆盖，老用户无感。
- **历史会话分批导入**：装了插件才发现「以前聊过很多」也不慌。面板只在检测到未导入会话时显示提示条，点一次导入 5 个会话：原文进 `L3_RAW/`，每个会话一条紧凑摘要进缓冲，随后照常整理进 L2。
- 导入台账复用 `core/archive.mjs` 的 `_ledger.json`，可随时续传；一次一批，不一次性扫爆内存或 token。

## 装

插件版：

```
dsh plugin --profile web add github:him-steve/dsh-rem
dsh web
```

或在 DSH 里让 AI 安装 `github:him-steve/dsh-rem`，或在插件市场搜索 `dsh-rem`。

文件版（不需要插件）：下载 [`dsh-rem-v0.3.3-plain.zip`](https://github.com/him-steve/dsh-rem/releases/download/v0.3.3/dsh-rem-v0.3.3-plain.zip)，把压缩包直接发给 AI，附一句：

> 按 `README.md` 的「AI 自动接入规范」把这套记忆装到当前工作区。

Agent 自行取文件、复制 `memory/`、挂载规则入口（`AGENTS.md` > `CLAUDE.md` > `.cursorrules` > `.windsurfrules` > `GEMINI.md` > `.github/copilot-instructions.md`）、读取 `L1_CORE_MEMORY.md` 并回报路径。任何能读写文件的 AI 工具均可使用；作者仅在 DSH 上实测。

## 解决什么

新开对话，模型不记得上次说过什么；同一件事重复解释；已经定过的方案被重新推荐一遍。

LLM 没有跨会话状态。把结论写进文件，每轮把最必要的一小段带进上下文，是本插件做的全部。

## 结构

| 层 | 文件 | 进入上下文 | 内容 |
| --- | --- | --- | --- |
| L1 常驻 | `memory/L1_CORE_MEMORY.md` | 每轮，上限 1800 字节 | 检索顺序、写入时机、身份、硬边界 |
| L2 知识 | `memory/L2_KNOWLEDGE.md` | 按需检索 | 设备、地址、路径、账号规则、决定 |
| L3 归档 | `memory/L3_ARCHIVE_MEMORY.md` | 按需检索 | 事件经过、踩过的坑、理由 |
| L3_RAW | `memory/L3_RAW/` | 不进入 | 会话原文，只增不删 |
| L0 便利贴 | `memory/L0_RECENT.md` | 取最近两周 | 当天临时事项 |

`AGENTS.md` 是模型每轮实际读取的文件。文件版用 `mem.mjs build` 把 L1 镜像进去；插件版由面板与整理流程维护 L1 本体。

### 同义词钩子

`memory/recall_map.json` 配置词组合并。一组词互为别名，命中任一即整组检索：问「NAS」可命中只写了 `192.0.2.20` 的条目。

### 全局层

`memory/GLOBAL_L1_CORE.md` 与本层 L1 一起常驻，计入同一个 1800 字节预算；适合放跨项目都成立的规矩。面板的「我的核心指令」里可直接切到 GLOBAL 编辑。

## 用

| 说法 | 动作 |
| --- | --- |
| 记一条：… | 写入缓冲，不占上下文 |
| 查一下 … | 检索 L2/L3，先过同义词钩子 |
| 整理一下 / 整理记忆 | 缓冲与未提炼原文提炼进 L2/L3 |
| 开始全量扫描 | 历史会话导入 `L3_RAW` 再逐批提炼 |
| 导入我原来的记忆 | 读取已有的 AGENTS.md / CLAUDE.md 等并按层写入 |
| 打包 | 导出单个 Markdown 记忆包 |

新开窗口接着旧活：第一句带「先查下记录再继续」；旧对话结束前把进度写进 L0。

会话里的对话默认自动脱敏采集到缓冲；缓冲到阈值后自动整理生成待审提案，确认后才落盘。手写的结论用 `memory_append` 直接进缓冲。

## 首次使用

打开会话顶部的「记忆」页签，没看到 L1 就先点「我的核心指令」保存一次，`memory/` 下的文件会按需创建。之后：

- 正常对话即自动采集（只记结论与决定，敏感串先脱敏）；
- 点「立即整理一次」立即生成提案，点「立即快照备份」留一份可回滚的快照；高级设置的「时光机 · 快照」里可逐个回滚；
- 配置 DeepSeek API Key 后可让后台自动整理；未配置时只生成素材清单，不调用模型。

## 历史记忆提炼与冷启动

面对大量历史会话或既有项目资料，本系统拒绝“一次性全量硬塞”（这在现实中必然导致上下文溢出、API 超时或大面积细节漏损），采用两种针对性的处理哲学：

### 1. 插件版（DSH 深度集成）：微批异步 + 断点续传
- **微批吞吐（Micro-batching）**：初次导入或冷启动时，插件按微批次（每批 5 个会话）切片向模型喂料，严格规避单次提炼超出 Context Window 或触发超时；
- **无感断点续跑（Resumable）**：提炼进度由任务账本持久化到 `memory/.onboard-job.json`，中途随手关闭软件或重启电脑，下次启动自动无感续接进度，绝不重复空耗 Token；
- **日常实时流转**：旁路采集器每轮无损留存原文至 `L3_RAW/`，缓冲池达到阈值后自动后台触发提炼，日常使用完全零感知。

### 2. 免插件纯文件版（Plain Edition）：零常驻守护 + 渐进式沉淀
- **零后台进程（Zero Daemon）**：不设后台常驻脚本、不静默偷窥过往文件、不跑多余后台算力，纯粹依靠文本自洽与客户端原生能力；
- **渐进式自然累积（推荐）**：无需刻意翻看陈年旧账；从部署当天起，AI 每完成一次决策或踩过一次坑，自动向缓冲记一行，随着日常使用自然充实；
- **主动一键消化历史**：若需快速消化当前项目已有的老代码或文档，只需向 AI 发送指令：
  > “请分析当前工作区核心代码与文档，提取关键设备/服务/路径与架构事实，整理写入 memory/temp_new_memory.log 并执行一次整理。”

## 工具与面板

插件注册 4 个工具：

| 工具 | 用途 |
| --- | --- |
| `memory_status` | 各层字节数、L1 是否超预算、缓冲条数、待审提案数 |
| `memory_append` | 把一条已提炼的结论写入缓冲 |
| `memory_recall` | 关键词检索 L2/L3 与当前会话缓冲；`scope="raw"` 才查原文 |
| `memory_triage` | `mode="prep"` 出 digest 与素材，`mode="commit"` 按 digest 落盘并归档 |

`/memory` 命令：`status`、`recall`、`dream`（生成提案）、`backup`（快照）。

Web 面板（会话顶部「记忆」页签）：

- 核心指令：L1 全文编辑与字节预算条；
- 立即整理一次：生成待审提案，逐条应用或丢弃；
- 撤销上次改动：回滚到上一份快照；
- 立即快照备份：手动留档；
- 知识库：L2 各节与 L3 归档浏览；
- 待审与变更、缓冲流水、高级设置：查看提案、缓冲记录，调整自动整理阈值与冷却。

## 数据在哪

全部在 `<工作区>/memory/`：纯 Markdown，无数据库、无外部服务、无网络请求。

- `memory/backups/<时间戳>/`：整份快照，可在面板「撤销上次改动」或备份列表中回滚；
- `memory/buffer/`：待整理的 JSONL 缓冲；
- `memory/.last-dream`：上次整理的时间与统计。

卸载插件后文件保留；删除工作区才会丢。

## 命令行

不装插件也能用，仓库自带独立 CLI：

```
node src/cli.mjs status --root <工作区>
node src/cli.mjs recall --root <工作区> <关键词>
node src/cli.mjs append --root <工作区> <一句话>
node src/cli.mjs backup --root <工作区>
node src/cli.mjs dream --root <工作区>
```

文件版把 `mem.mjs` 与 `archive.mjs` 复制进 `memory/scripts/`，脱离插件也能运行。

## 实测数据

机器：Windows 11，DSH 0.2.x，DeepSeek-V4.1-Flash。

- 稳定后每轮输入 137–290 token，缓存命中 98.7–99.4%
- 同会话整体命中 95.6%（前两轮为冷启动）
- 无插件基线：96 个会话，命中 99.0%
- 回归：34 套、647 条断言全部通过；混沌测试 11 轮、90 项破坏性用例，0 失败

## 它做不到

- 不做语义检索：关键词与同义词，无向量、无嵌入
- 不自动判断重要性：取舍发生在整理那一次对话
- 不读取其他工作区，除非显式 `all: true`
- 不改写用户手写的 `memory/*.md` 结构
- 会话存储格式变化时，历史原文可能无法解析

## 隐私

只读本工作区的 `memory/` 与会话文件；不联网、不上传、不调用外部接口。归档默认只扫当前工作区；跨区扫描需显式开启。

## 许可

MIT。作者：巴鲁斯（[github.com/him-steve](https://github.com/him-steve)）
