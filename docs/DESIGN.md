# 设计：复刻，不是重新发明

> 这份文档的唯一依据是 `memory/README.md`（205 行）、`memory/L3_ARCHIVE_MEMORY.md`、`memory/L2_KNOWLEDGE.md`、
> `tools/conv_scan.py`、`tools/conv_export.py` 的实际内容。凡是「推断」都会标出来。

## 0 先说结论：之前做错了什么

第一版插件是「照着 L1/L2/L3 三个名字重新设计了一套」，结果丢掉了原系统四个关键件：

| 丢掉的 | 原系统怎么做的 | 第一版做成 |
|---|---|---|
| 原文从哪来 | `conv_export.py` 每 4 小时从 `~/.dsh/sessions` 导出 | `L3_RAW/` 建了目录，**没人往里写** |
| 增量怎么判 | `conv_scan_ledger.json` 台账记录「哪些会话已提炼」 | 无，靠 buffer 20 条 |
| 整理的原料 | buffer + memo + **未提炼的会话原文** | 只有 buffer |
| L3 的写法 | 一条 = 规则 + 冒号 + 事故 | 「结论/理由/后果」三行式，太瘦 |

## 1 真实结构（照抄）

```
~/.dsh/sessions/**/*.zstd          ← 源头原件，谁都不碰
        │ conv_export.py（每 4h，0 token）
        ▼
memory/L3_RAW/<日期>-<短id>.md      ← 可读副本，增量追加，已有内容不重写
        │ conv_scan.py --check 列出「未提炼」的会话
        ▼
     提炼（一次对话，花 token）
        │ conv_scan.py --mark 打台账
        ▼
memory/L3_ARCHIVE_MEMORY.md         ← 提炼库，~650 条，只 grep
memory/L2_KNOWLEDGE.md              ← 热数据，换对话先读，~2 KB
```

另一条独立的池子：

```
memo/inbox.log        ← 手机「随手记」
temp_new_memory.log   ← 我收尾时 append 的缓冲
        └─ 满 20 条 → triage → 丢过时 / 更新 L2 / 归档 L3
```

## 2 各层的真实职责

### 全局层（`$DSH_HOME/memory` + `$DSH_HOME/AGENTS.md`）

- 只有 L1，没有 L2/L3。全局放「换个工作区也成立」的东西：我是谁、说话什么调子、跨工作区红线；设备、路径、项目细节留在各工作区的 `memory/`
- 位置：`$DSH_HOME/memory/L1_CORE_MEMORY.md`，镜像进 `$DSH_HOME/AGENTS.md`（`DSH_HOME` 没设就是 `~/.dsh`）
- 与工作区 L1 并存：DSH 两份 `AGENTS.md` 都注入，全局在前、工作区在后；冲突时更具体的那份（工作区）优先
- `initGlobal()` 用 `templates/GLOBAL_L1.md` 建源文件，再 `build({ scope: 'global' })` 同步
- marker 与工作区同一套（`<!-- dsh-memory-layers:begin/end -->`）：只替换自己那段，用户别的内容一个字不动
- `memory_status` 给 `globalLayer = { dir, present, bytes, synced, agents }`，`synced: false` = 改了 L1 没跑 `mem.mjs build --scope global`

### L1（`L1_CORE_MEMORY.md` + `~/.dsh/AGENTS.md`）

- 每轮注入；P3 口径为 `GLOBAL_L1_CORE.md + L1_CORE_MEMORY.md` 合计 ≤1800 字节（写入硬校验，启动超限只告警不截断）
- P3 起不再写 `AGENTS.md`（P3 切换时两个 AGENTS 清 0 字节），L1 由插件按轮次注入
- 免重启热更新：每轮装配前同步 section，文件变化才重新注册；文件不变则字节不变，前缀缓存不受影响
- **只放"用户视角"的规则**：语言/沟通方式、红线、必守流程、记忆指针
- **不放工程操作细节**（那些进 L2）
- 100% 静态：无时间戳、无日期、无 ID、无模板变量
- 改它必须用户点头，且只在任务之间改（会话中途改会让前缀缓存失效）
- `AGENTS.md` 是它的**字节级镜像**，`build` 生成，不手改

### L2（`L2_KNOWLEDGE.md`）

- 换对话先读（≈2 KB）
- 只放**目录索引 + 近期常用知识**：有什么、在哪、怎么动
- 手工实时更新
- 有 `## 一、用户档案` / `## 二、设备与环境` / `## 三、地址与入口` / `## 四、常用命令` / `## 五、项目状态` 这些固定节

### L3（`L3_ARCHIVE_MEMORY.md`）

- 只 grep，不整读。~650 条，822 行
- 顶部有 `## 0 索引` 表（想找什么 → 去哪节）
- 分区：`### A 全局：纪律、环境与决策` / `B 边缘经验` / `C 项目` / `D 容器网络` + `## 2 历史结局`
- **一条的写法**（这是精华，必须照抄）：

  ```
  - 改密码前必须先备份原哈希：曾反复用临时密码跑脚本，最后读到上一轮遗留临时密码并写回，Jellyfin 原密码哈希永久丢失。
  - 批量删 .mkv.bak 前逐个确认同名正片存在：S;G 清理用 (\d{3}) 漏掉 2 位集数，rm -rf 连带删 42 文件且 4T 无备份。
  ```

  即 **「规则 + 冒号 + 出过什么事」**。保留事故细节和数字，不是抽象结论。

### L3_RAW（`L3_RAW/`）

- 从 `~/.dsh/sessions` 导出的可读副本，**不含思考过程**
- 每 4 小时增量追加，已有内容不重写
- 扫描过/没扫描过由**台账**记录，不在文件里改

### L0（`L0_RECENT.md`）

- ≤60 行，`- [YYYY-MM-DD] 内容`
- **不进 recall**，要看就显式读
- 周日 23:05 内化：归档到 `applied/<ts>-L0_RECENT.md` 后清空
- 每条必须「内化进 L2/L3」或「明确丢弃」，不许原样留着

### 缓冲（`temp_new_memory.log`）

- 收尾时 append，标签只用 `习惯|创意|成果|事实`
- 自带去重
- 满 20 条 → triage

### digests（已停用）

> README 第 16 行、第 24 行明确：`digests/*.md` 2026-11-25 起不再生成，只供 `会话搜索.cmd` 和 `conv_scan.py --search` 翻旧账，**不纳入 recall，不注入**。

所以我上一轮说「digests 是必需的中间层」是**错的**——它已经被废弃了。检索链是 `recall(L2+L3)` → `grep(L3_RAW)`，没有 digests 这一站。

### recall_map（`recall_map.json`）

- 同义词扩展表：命中任意一个词，把整组词一起拿去查
- 只放稳定、不会变的名字
- 现有组：`pve` / `mc` / `媒体` / `远程` …（**没有「动漫」组**，这就是 EVA 那次没命中的原因）

## 3 关键机制

### 3.1 脏活本地做，判断只做一次

> README 第 38 行：「脏活（抓取、去重、分组、编号）全在本地，0 token；判断（停 / 丢 / 改写）只在对话里做一次。」

具体：

- 导出原文：0 token
- 生成清单/备料：0 token
- 读清单 + 对照 L2/L3 + 决定留丢：**一次对话**

**插件最重要的缺失就是这个「0 token 备料」环节**。

### 3.2 增量靠台账，不靠时间水位

`tools/conv_scan_ledger.json`：

```json
{ "<sessionId>": { "marked_at": "2026-11-26 06:22" } }
```

- `--check`：列出「还没被提炼」的会话（不写文件）
- `--mark`：提炼完、append 之后，把这个会话写进台账

所以「增量」的判据是**「这个会话提炼过没有」**，不是「比上次整理新不新」。

这个比时间水位准：一个会话可能聊了三天，中途没提炼。

### 3.3 整理 = 处理所有还没被提炼的东西

原料是三类之和：

1. `conv_scan.py --check` 列出的未提炼会话原文
2. `temp_new_memory.log` 缓冲
3. `memo/inbox.log` 随手记

**不是**只读缓冲。缓冲只是「这段时间发生了值得记的事」的路标。

处理完：清缓冲、`--mark` 打台账、L0 内化归档。

### 3.4 首启引导：一次装好，断了能补

先分流，别一刀切：**新工作区本来就没有历史**，全量扫描对它没有意义，只白白烧 token；扫描范围默认只到**当前工作区**自己的会话目录（`workspaceSessionsDir()`），要跨工作区收别处的对话得显式 `all: true`；**这台机器以前就聊过**（`~/.dsh/.dsh-rem.json` 不存在、且库里超过 3 个 24 小时前的会话）才需要扫。分流判据在 `scanDecision()`，标记文件 `~/.dsh/.dsh-rem.json` 保证「同一个库只摆一次扫描提示」——之后新开的工作区不扫，靠定期整理即可。

不需要扫描时，`init()` 当场把三件安装做完（快照/自检/定时脚本），首启直接结束，红提示不出现。

需要扫描时，首启不是一句提醒，是一个**四步状态机**：

| 步骤 | key | 归零判据 |
|---|---|---|
| 全量扫描历史对话 | `scan` | `archive.scanState().remaining === 0` |
| 打记忆快照 | `backup` | `memory_backups/<时间戳>/` 存在 |
| 跑一遍自检 | `doctor` | `doctor().ok === true` |
| 生成定时导出脚本 | `tick` | `memory/scripts/tick.cmd` 存在 |

三条设计约束：

1. **提示写进 AGENTS.md**，不是写进工具返回。工具返回只活一轮；AGENTS.md 每轮都进上下文，所以状态机里只要还有未完成项，模型每轮都能看见。提法是「先办完用户这一轮的事，再顺口问一句要不要开始」——写在每轮必读的地方，但不抢用户当轮的指令。
2. **状态单独存 `memory/.onboarding.json`**（`fullScan` + `steps` 逐项 `pending|done|skipped|failed`）。中断后 `status` 就能算出「还差哪步」，已经扫过的会话靠台账跳过，不会重扫。`skip` 只标跳过、不挡收尾；`failed` 仍算未完成，逼着重试或显式跳过。
3. **`done` 有门禁**：`pendingTotal > 0 || remaining > 0 || pendingSteps.length > 0` 一律拒绝并列出还差什么。只有全清零才摘提示并重建 AGENTS.md。`triage_commit` 也会在台账全零但安装没做完时拒绝自动收尾。

提示的剩余数是**活的**：`mem.mjs archive` 每跑一轮就把新的 `remaining` 通过 `build({ live })` 写回 AGENTS.md 顶部，模型每轮看到的数字就是当前真实进度。

不联网、不自动注册计划任务：`setup` 只生成 `tick.cmd`/`tick.sh`，挂不挂由用户自己决定。

## 4 铁律（照抄）

1. 会话进行中**只**允许 append 缓冲，绝不改 L1/L2
2. L1 必须 100% 静态（build 会硬校验并拒绝）
3. L2/L3 永不自动注入
4. 缓冲满 20 条就 triage
5. **凭据永不进 L2/L3**，只写指针 `见 secrets 索引 #N`
6. 写入门槛：只有用户明确说「记下来」才写「我的表达偏好 / 我犯的错对应的规矩」；客观内容（事实/成果/踩坑）可随手写
7. 改 L1、改用户偏好规矩 → 必须先问

## 5 插件要复刻什么

### 5.1 必须做（否则是空壳）

| 功能 | 对应原系统 | 实现要点 |
|---|---|---|
| **原文归档** | `conv_export.py` | 读 `~/.dsh/sessions/**/session.v4.jsonl.zstd`，Node 24 自带 `zlib.zstdDecompressSync`；抽出 user/assistant 文本，跳过 reasoning/system/工具细节；写 `L3_RAW/<日期>-<短id>.md` |
| **台账** | `conv_scan_ledger.json` | `memory/.ledger.json`，记 `{sessionId: {archivedAt, refinedAt}}` |
| **备料** | `conv_scan.py --check` + `mem_brief.py` | `memory_dream` 返回：未提炼会话清单 + 缓冲 + L0 + memo，**不读全文**，只给清单和行数 |
| **L3 写法** | 规则+冒号+事故 | 模板和提示词都要改，禁止三行式 |
| **triage 语义** | 读清单→对照→留丢 | 不是「追加摘要」，是「同主题合并、过时改写」 |

### 5.2 不做

- **digests**：原系统已停用（2026-11-25）
- **recall_map**：手工维护会漂移，且 grep 能兜底。若要，做成自动从 L2 的 `## 节` 生成
- **向量检索**：原系统就是全文匹配

### 5.3 依赖系统、插件不该碰的

- `~/.dsh/AGENTS.md` 的注入机制（`dsh-agent-instructions` 负责）
- 会话原始 `.zstd`（只读，永不改）
- 备份/镜像（`mem-backup.ps1`、`mem-mirror.ps1`）：插件不碰

## 6 与第一版的主要差异

| | 第一版 | 复刻版 |
|---|---|---|
| 原文 | 无 | 自动归档 + 台账 |
| 整理输入 | buffer 20 条 | 未提炼会话 + buffer + L0 + memo |
| 整理输出 | `l3Summary` + `l2Append`（追加） | 按主题重整（可改可删可合并） |
| L3 条目 | 结论/理由/后果 | 规则 + 冒号 + 事故 |
| 增量判据 | 距上次 7 天 | 台账里没有的会话 |
| 备料 | 无 | 0 token 清单 |

## 7 未决

- **第一次全量**怎么触发：`mem.mjs init` 之后自动列全部历史会话？还是让用户说一句「整理旧账」？
  - 倾向：`init` 只建骨架，`memory_dream` 第一次自然就会列出「全部未提炼会话」（因为台账是空的），不需要特殊逻辑。**这一点要验证。**
- **重整的粒度**：一次重写整个 L3（822 行）太贵；按 `## 节` 重写可行，但跨节合并做不了
  - 待定：先做「按节重写」，跨节合并留给人工
- **插件和原系统的路径冲突**：用户的 `memory/` 已有真实数据，插件 `init` 必须**检测到已有文件就不动**
  - 已实现（`readIfExists` 返回非 null 就不覆盖），但要补一条：**检测到已有 memory/ 时，提示「这是别人的记忆，不要 init」**

## 8 P2 后补充：智能 L2 Patch 与 dream 流水线（2026-12-11）

- **不再有「## 自动整理」垃圾桶节**：`src/ops.mjs` 提供 `add / replace / merge / archive` 四种局部操作，只动 `##` 命中节；`replace/merge/archive` 的锚点在节内必须唯一，否则报错；`add` 只在节不存在时才新建同名 `##` 节。
- `triage.commit({ops})`：先按 ops 改 L2，被覆盖/合并/移除的旧条目带时间戳归档进 L3，再走 sha256 备份与缓冲归档。
- `cli.mjs dream --run`（`src/dream.mjs`）：读 buffer+memo 去噪 → 动态读 L2 标题并按关键词挑 1~3 个相关节 → 一次轻量 LLM 调用产出 `{"ops":[...]}` → 默认写 `memory/proposals/<stamp>.{json,md}`；`memory/config.json` 里 `autoApply:true`（或 `--auto`）时直接 commit。配置项：`model/apiBase/apiKeyEnv/maxSections/sectionChars/materialsChars`。
- `index.js` 的根会话判定改为 fail-closed：`rootOf` 抛错时不注册 L1 section、不写缓冲；`agent/created` 不再注册 section，只在 `agent/pre-step` 与 `session/event(user/message)` 做节同步。
- 预算口径：`GLOBAL_L1_CORE.md + L1_CORE_MEMORY.md` 合计 ≤ 1800B（`triage.commit` 硬拒绝，读取时不截断）。
