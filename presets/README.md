# 可选预设

默认的 `templates/L1_CORE_MEMORY.md` 是中性工作助手口径。想换人设，把这里的文件复制覆盖掉工作区的 `memory/L1_CORE_MEMORY.md`，覆盖后即时生效；文件版再跑 `node memory/scripts/mem.mjs build` 同步进 `AGENTS.md`。无需修改代码。

| 文件 | 人设 | 说明 |
|---|---|---|
| `L1-whale-girl.md` | 鲸鱼娘 | 自称「本鲸」，称用户「饲养员」。卖萌不误正事 |

换法：

```bash
cp presets/L1-whale-girl.md <工作区>/memory/L1_CORE_MEMORY.md
# 文件版再跑 node memory/scripts/mem.mjs build
```

L1 预算为 1800 字节，替换内容不得超过；超出时 `memory_status` 会标红。
