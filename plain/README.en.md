# dsh-rem (plain-file edition, no plugin)

Layered long-term memory for AI agents, split by cost of access: a few plain text files. No plugin, no database, no network requests.

[中文](README.md) | English

## Setup

Send this document together with the `memory/` directory and `AGENTS.sample.md` to an AI (archive upload or individual files both work), plus:

> Follow the "AI auto-install protocol" in `README.md` and install this memory into the current workspace.

No extraction to a specific location, no manual renaming or moving.

## AI auto-install protocol

Execute in order. The files may arrive as a directory, an archive or attachments; location does not matter.

1. **Obtain the files**
   Extract an archive to a temporary directory first. Confirm `memory/` and `AGENTS.sample.md` are present.

2. **Place the memory directory**
   Check whether `memory/` exists at the workspace root.
   - Absent: copy the whole `memory/` directory to the workspace root.
   - Present: fill in only the missing layer files (`L0`–`L3`, `recall_map.json`, `temp_new_memory.log`); do not overwrite existing data.

3. **Mount the rule entry**
   Detect the workspace rule file by priority: `AGENTS.md` > `CLAUDE.md` > `.cursorrules` > `.windsurfrules` > `GEMINI.md` > `.github/copilot-instructions.md`. For client-specific files, match the section name used by that client (e.g. the `## 记忆` heading is `## Memory` for an English rule file; keep the client's own section naming).
   - File exists without a memory contract: append the `## 记忆系统维护契约（AI 必读）` section from `AGENTS.sample.md` to the end of the file; never overwrite existing rules.
   - The workspace already documents memory rules: keep the valid rules, de-duplicate against this spec, and never blindly overwrite.
   - No rule file at all: create `AGENTS.md` from `AGENTS.sample.md` (other clients use their own filename).

4. **Load the constraints and report**
   Read `memory/L1_CORE_MEMORY.md` and report the mount path and ready state to the user.

## File roles

| File | Purpose | Read when |
| --- | --- | --- |
| `memory/L1_CORE_MEMORY.md` | Resident rules: retrieval order, write timing, identity, hard limits | Every turn |
| `memory/L2_KNOWLEDGE.md` | Settled facts: devices, addresses, paths, project state | On a retrieval hit |
| `memory/L3_ARCHIVE_MEMORY.md` | Decisions, reasons, past conclusions | On keyword search |
| `memory/L0_RECENT.md` | Last 14 days of short-lived items | Query touches the last 14 days |
| `memory/L3_RAW/` | Raw conversation text | Summary conflicts with facts |
| `memory/recall_map.json` | Synonym table, expands keywords before retrieval | Before retrieval |
| `memory/temp_new_memory.log` | Unprocessed buffer, one line per item | Cleared during a tidy-up |
| `memory/.last-dream` | Date of the last tidy-up | Deciding whether a tidy-up is due |

## Daily use

- "remember …": appends to the buffer.
- "tidy up": distils the buffer into L2 / L3 / L0, clears it, updates the date.
- Looking up older material: read L2 first, then search L3, then the raw text.

## Difference from the plugin edition

The plugin edition (`dsh-rem`) additionally provides, all requiring code:

- A minimal Web panel: layer sizes, buffer progress, last tidy-up, one-click tidy and snapshot rollback
- Lossless per-turn raw sessions in `L3_RAW/` (automatic capture, no detail dropped)
- Background auto tidy (threshold, cooldown, child-process isolation) and resumable "distil history"
- Tool-level hard guards: write protection for L1/L2/L3/AGENTS, sha256 snapshots, 20% shrink circuit breaker

The plain-file edition omits these and relies on the rules in `L1_CORE_MEMORY.md`. It depends on no plugin and no platform, and can be moved wholesale.

## Migration

Copy the directory. External memory is Markdown too; point at a directory and it can be merged.

## License

MIT. Author: Steve ([github.com/him-steve](https://github.com/him-steve)).
