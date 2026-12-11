<!-- dsh-memory-layers v2 -->

## 记忆

这个工作区有长期记忆，在 `memory/` 下。

- **人设与偏好**：`memory/L1_CORE_MEMORY.md` 由用户私有维护，可随时改写或清空；AI 必须尊重执行，不要擅自改写。
- **长期事实**：`memory/L2_KNOWLEDGE.md`（一行一条，精确值原样）；**历史决策**：`memory/L3_ARCHIVE_MEMORY.md`；**会话原文**：`memory/L3_RAW/`。
- **写入**：未定性事实先 `memory_append` 进缓冲（自动查重）；确定事实再整理进 L2；淘汰旧条目必须先带时间戳归档 L3，再对 L2 做行级局部修改，严禁整文件覆写。
- **检索**：涉及具体设备、地址、路径、凭据、旧决定的，先 `memory_recall "关键词"`（或 `node memory/scripts/mem.mjs recall`）；未命中就明确说未知，不推断。
- **整理**：`memory_triage(mode="prep")` → `memory_triage(mode="commit", digest=…)`；缓冲满 20 条或隔 7 天触发。
- **护栏**：服务未起、端口未监听、网络超时属瞬时态，不得据此判定长期配置过期；IP、端口、路径、命令等精确值原样保留。
