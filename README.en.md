# dsh-rem

Layered memory for DSH: a few Markdown files in the workspace, about 1.4 KB injected per turn, everything else retrieved on demand.

[中文](README.md) | English

[![release](https://img.shields.io/github/v/release/him-steve/dsh-rem?label=release)](https://github.com/him-steve/dsh-rem/releases)
[![license](https://img.shields.io/github/license/him-steve/dsh-rem?label=license)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.2.x-4d6bfe)](https://github.com/deepseek-ai)

## What's new in v0.3.3 (2026-12-11)

- **Plain-file prompt polish**: the safety discipline proven in the plugin edition is now part of the plain files -- transient runtime state never invalidates configuration, always append the old L2 line to L3 before editing L2, copy exact values and skip process noise, de-duplicate before writing. L1 stays at 1750 B (limit 1800).
- **More reliable rule mounting**: adds  and  (plus a note on matching each client's section name). If older memory rules already exist, merge and de-duplicate instead of overwriting.

## New in v0.3.1 (2026-12-11)

- **One-click full history distillation**: when unimported sessions exist, a single "Distill all history (N sessions)" button runs batches of five in the background (import -> distill immediately), with live progress and pause.
- **Resume after restart**: progress lives in `memory/.onboard-job.json`, so closing the window or restarting DSH silently continues from the breakpoint. LLM credentials are validated first: no key means a clear prompt, never an empty run.

## v0.3.0 (2026-12-11)

- **Idempotent cold start**: a fresh workspace gets L0/L1/L2/L3/GLOBAL_L1/recall_map.json from bundled templates on first load, first tool call, or first panel open. Existing files are never overwritten.
- **Batched history import**: if you had many DSH sessions before installing, the panel shows a hint only when unimported sessions remain. One click imports 5 sessions: raw transcript into `L3_RAW/`, one compact summary per session into the buffer, then the normal dream flow files facts into L2.
- Import progress reuses `core/archive.mjs`'s `_ledger.json`, so it resumes across batches and never scans everything at once.

## Install

Plugin:

```
dsh plugin --profile web add github:him-steve/dsh-rem
dsh web
```

Or ask the AI inside DSH to install `github:him-steve/dsh-rem`, or search `dsh-rem` in the plugin market.

Plain-file edition (no plugin): download [`dsh-rem-v0.3.3-plain.zip`](https://github.com/him-steve/dsh-rem/releases/download/v0.3.3/dsh-rem-v0.3.3-plain.zip) and send the archive to an AI with:

> Follow the "AI auto-install protocol" in `README.md` and install this memory into the current workspace.

The agent extracts the archive, copies `memory/`, mounts the rule file (`AGENTS.md` > `CLAUDE.md` > `.cursorrules` > `.windsurfrules` > `GEMINI.md` > `.github/copilot-instructions.md`), reads `L1_CORE_MEMORY.md` and reports the path. Works with any file-capable AI tool; only DSH has been tested by the author.

## What it fixes

Open a new conversation and the model does not remember the last one: the same background is explained again, settled decisions are recommended again.

LLMs carry no cross-session state. Writing conclusions to files and injecting only the smallest necessary slice each turn is the whole of this plugin.

## Structure

| Layer | File | Enters context | Content |
| --- | --- | --- | --- |
| L1 resident | `memory/L1_CORE_MEMORY.md` | Every turn, 1800-byte cap | Retrieval order, write timing, identity, hard limits |
| L2 knowledge | `memory/L2_KNOWLEDGE.md` | On retrieval | Devices, addresses, paths, account rules, decisions |
| L3 archive | `memory/L3_ARCHIVE_MEMORY.md` | On retrieval | Events, past mistakes, reasons |
| L3_RAW | `memory/L3_RAW/` | Never | Raw conversation text, append-only |
| L0 scratchpad | `memory/L0_RECENT.md` | Last two weeks | Same-day items |

`AGENTS.md` is the file the model actually reads every turn. The plain-file edition mirrors L1 into it with `mem.mjs build`; the plugin maintains L1 itself through the panel and the tidy-up flow.

### Synonym hooks

`memory/recall_map.json` groups terms that mean the same thing. A hit on any member retrieves the whole group: asking "pve" reaches an entry that only says `192.0.2.20`.

### Global layer

`memory/GLOBAL_L1_CORE.md` is injected together with L1 under the same 1800-byte budget; put rules that hold across projects there. The panel's core-instructions editor has a GLOBAL tab.

## Usage

| Phrase | Action |
| --- | --- |
| remember: … | Appends to the buffer, no context cost |
| look up … | Searches L2/L3 after synonym expansion |
| tidy up / tidy memory | Distils buffer and unprocessed raw text into L2/L3 |
| full scan | Imports past sessions into `L3_RAW`, then distils in batches |
| import my previous memory | Reads existing AGENTS.md / CLAUDE.md and maps it into layers |
| pack | Exports a single Markdown memory pack |

Continuing work in a new window: start with "check the records first"; before closing a long conversation, write progress to L0.

Conversations are collected into the buffer automatically after redaction; when the buffer crosses the threshold a proposal is generated for review, and nothing lands until it is accepted. Hand-written conclusions go straight to the buffer with `memory_append`.

## First run

Open the "Memory" tab at the top of a conversation. If there is no L1 yet, save once from "core instructions" and the files under `memory/` are created as needed. After that:

- normal conversation is collected automatically (conclusions and decisions only, secrets redacted);
- "tidy now" generates a proposal immediately; "snapshot now" leaves a rollback point; individual snapshots can be restored from "time machine" in advanced settings;
- with a DeepSeek API key configured, the background tidy-up can run on its own; without a key it only prepares the material list and calls no model.

## History Distillation & Cold Start

When dealing with large historical transcripts or existing project documents, this system refuses naive bulk-ingestion (which inevitably causes context overflow, API timeouts, or massive detail loss). Instead, it adopts two tailored philosophies:

### 1. Plugin Edition (DSH Deep Integration): Micro-batch & Resumable
- **Micro-batching**: During initial import or cold start, the plugin slices historical chats into micro-batches (5 sessions per batch), strictly preventing context window explosions or timeouts.
- **Resumable Breakpoints**: Progress is tracked by an onboard task ledger (`memory/.onboard-job.json`). Feel free to close the app or restart; it picks up seamlessly without burning redundant tokens.
- **Silent Daily Loop**: Live transcripts stream losslessly into `L3_RAW/`, and background consolidation triggers automatically when buffers hit the threshold.

### 2. Plain-file Edition (No Plugin): Zero Daemon & Progressive Accumulation
- **Zero Daemon**: No persistent background scripts, no silent snooping on past chats, and zero idle compute overhead.
- **Progressive Accumulation (Recommended)**: No need to dig through ancient history. From day one, as the AI completes tasks, memories naturally accumulate into the buffer.
- **Active On-demand Digestion**: To digest existing codebases or docs, simply instruct the agent:
  > "Analyze the core architecture and documents in this workspace, extract key infrastructure/service/path facts into memory/temp_new_memory.log, and run a tidy-up."

## Tools and panel

Four tools are registered:

| Tool | Purpose |
| --- | --- |
| `memory_status` | Layer sizes, L1 budget, buffer count, pending proposals |
| `memory_append` | Writes one distilled conclusion to the buffer |
| `memory_recall` | Keyword search over L2/L3 and the current buffer; `scope="raw"` also reads raw text |
| `memory_triage` | `mode="prep"` returns a digest and materials; `mode="commit"` applies them by digest and archives |

`/memory` command: `status`, `recall`, `dream` (produce a proposal), `backup` (snapshot).

Web panel (the "Memory" tab at the top of a conversation):

- core instructions: edit the full L1 against its byte budget;
- tidy now: generate a proposal and accept or discard it item by item;
- undo last change: roll back to the previous snapshot;
- snapshot now: manual backup;
- knowledge: browse L2 sections and the L3 archive;
- proposals, buffer stream, advanced settings: review proposals and buffer records, tune thresholds and cooldown.

## Where the data lives

Everything is under `<workspace>/memory/`: plain Markdown, no database, no external service, no network calls.

- `memory/backups/<timestamp>/`: full snapshot, restorable from the panel ("undo last change" or the backup list);
- `memory/buffer/`: JSONL buffer waiting to be distilled;
- `memory/.last-dream`: time and counts of the last tidy-up.

Uninstalling the plugin keeps the files; only deleting the workspace removes them.

## Command line

Usable without the plugin via the bundled standalone CLI:

```
node src/cli.mjs status --root <workspace>
node src/cli.mjs recall --root <workspace> <keyword>
node src/cli.mjs append --root <workspace> <one line>
node src/cli.mjs backup --root <workspace>
node src/cli.mjs dream --root <workspace>
```

The plain-file edition copies `mem.mjs` and `archive.mjs` into `memory/scripts/`, runnable without the plugin.

## Measured

Machine: Windows 11, DSH 0.2.x, DeepSeek-V4.1-Flash.

- After warm-up: 137–290 input tokens per turn, 98.7–99.4% cache hit
- Whole session: 95.6% (first two turns are cold)
- Baseline without the plugin: 96 sessions, 99.0% hit
- Regression: 34 suites, 647 assertions, all passing; chaos: 11 rounds, 90 destructive cases, 0 failures

## What it does not do

- No semantic retrieval: keywords and synonyms, no vectors, no embeddings
- No automatic relevance judgement: selection happens during a tidy-up turn
- No reading of other workspaces unless `all: true` is explicit
- No rewriting of the user's hand-written `memory/*.md` structure
- Raw history may become unparsable if the session storage format changes

## Privacy

Reads only this workspace's `memory/` and session files; no network, no uploads, no external APIs. Archiving scans the current workspace by default; cross-workspace scanning must be enabled explicitly.

## License

MIT. Author: Steve ([github.com/him-steve](https://github.com/him-steve))
