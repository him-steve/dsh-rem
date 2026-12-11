<!-- dsh-memory-layers v1 -->

## 记忆

这个工作区有长期记忆，在 `memory/` 下。

- 涉及**具体设备、地址、路径、凭据、旧决定**：先检索再答；未检索到记录时明确声明未知，严禁假设推断。
- 查法：`memory_recall "关键词"`，或命令行 `node memory/scripts/mem.mjs recall "关键词"`。
- 要记一件事：`memory_append`（默认进缓冲）。
- 整理记忆：`memory_triage(mode="prep")` → `memory_triage(mode="commit", digest=…)`；缓冲满 20 条或满一周就跑。
- 每轮必读的规矩在 `memory/L1_CORE_MEMORY.md`；未命中再查 `L2_KNOWLEDGE.md`、`L3_ARCHIVE_MEMORY.md`；原文在 `memory/L3_RAW/`，摘要与事实冲突时查阅。
