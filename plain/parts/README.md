# dsh-rem（纯文本免插件版）

按访问代价分层的 Agent 长期记忆：几个纯文本文件，无插件、无数据库、无网络请求。

[English](README.en.md) | 中文

## 接入方式

把本文档连同 `memory/`、`AGENTS.sample.md` 直接交给 AI（上传压缩包或单个文件均可），并发送：

> 按 `README.md` 的「AI 自动接入规范」把这套记忆装到当前工作区。

无需解压到指定位置，无需手动改名或移动文件。

## AI 自动接入规范

收到上述指令后按顺序执行。文件可能位于目录、压缩包或附件中，位置不限。

1. **取文件**
   压缩包先解压到临时目录。确认拿到 `memory/` 与 `AGENTS.sample.md`。

2. **放置记忆目录**
   检查工作区根是否存在 `memory/`。
   - 不存在：把 `memory/` 完整复制到工作区根。
   - 已存在：只补全缺失的分层文件（`L0`–`L3`、`recall_map.json`、`temp_new_memory.log`），不覆盖已有数据。

3. **挂载规则入口**
   按优先级检测工作区规则文件：`AGENTS.md` > `CLAUDE.md` > `.cursorrules` > `.windsurfrules` > `GEMINI.md` > `.github/copilot-instructions.md`。
   - 文件存在且不含记忆契约：把 `AGENTS.sample.md` 的 `## 记忆系统维护契约（AI 必读）` 整节追加到文件末尾，不覆盖原有规则。
   - 工作区已有旧记忆说明：保留其中有效规则并与本规范去重合并，不要盲目覆写。
   - 无任何规则文件：从 `AGENTS.sample.md` 创建 `AGENTS.md`（其他客户端按其约定命名）。

4. **加载约束并回报**
   读取 `memory/L1_CORE_MEMORY.md`，向用户报告挂载路径与就绪状态。

## 文件职责

| 文件 | 作用 | 读取时机 |
| --- | --- | --- |
| `memory/L1_CORE_MEMORY.md` | 常驻规矩：检索顺序、写入时机、身份、硬边界 | 每轮 |
| `memory/L2_KNOWLEDGE.md` | 确定事实：设备、地址、路径、项目状态 | 检索命中时 |
| `memory/L3_ARCHIVE_MEMORY.md` | 决策、理由、历史结论 | 关键词检索时 |
| `memory/L0_RECENT.md` | 最近 14 天短期事务 | 查询涉及近 14 天时 |
| `memory/L3_RAW/` | 会话原文 | 摘要与事实冲突时 |
| `memory/recall_map.json` | 同义词表，查询前扩展关键词 | 检索前 |
| `memory/temp_new_memory.log` | 未整理的缓冲，一行一条 | 整理时清空 |
| `memory/.last-dream` | 上次整理日期 | 判断是否需要整理 |

## 日常用法

- 「记一条 …」：追加到缓冲。
- 「整理一下」：缓冲分拣进 L2 / L3 / L0，清空缓冲，更新日期。
- 查旧事：先读 L2，再检索 L3，最后查原文。

## 与插件版的差异

插件版（`dsh-rem`）额外提供以下依赖代码的能力：

- Web 极简面板：各层体量、缓冲进度、上次整理时间、一键整理与快照回滚
- 每轮无损写会话原文到 `L3_RAW/`（自动采集，不丢细节）
- 后台自动整理（阈值/冷却/子进程隔离）与「一键历史」断点续传
- 工具级硬守卫：写保护 L1/L2/L3/AGENTS、sha256 快照、单次删减 20% 熔断

文件版不包含上述功能，依赖 `L1_CORE_MEMORY.md` 的规则执行。不依赖插件与平台，可整体迁移。

## 迁移

复制目录即可。外部记忆同为 Markdown，提供目录即可合并。

## 许可

MIT。作者：巴鲁斯（github.com/him-steve）。
