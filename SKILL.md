---
name: schemata-diagram-align
description: >-
  Builds goal-alignment and architecture block diagrams from compact JSON graph
  specs with zero-token local auto-layout, runs isolated multi-port localhost
  Schemata instances backed by project JSON files (/api/doc live sync), reads
  tiny text or Mermaid summaries, exports SVG/Mermaid files, and stops servers
  at will. Use when aligning multi-file plans, architectures, or code flows
  visually with the user across one or more concurrent projects.
---

# Schemata Goal-Alignment Diagram Skill (Token-Minimal)

Use this skill to align goals, architecture, and task dependencies visually with the user on local Schemata (`f:\Block_diagramV1`) while keeping agent token usage minimal.

## Strict Token-Saving Rules

1. **Skip tiny tasks**: Do NOT create a diagram for tiny 1–3 file tasks where diagram overhead exceeds token savings.
2. **Never read or paste full layout JSON**: Always author a compact graph spec (`nodes`, optional `groups`, `edges` — no pixel coordinates, no port IDs) and compile locally with `apply` or [build_diagram.mjs](./scripts/build_diagram.mjs).
3. **Always read via `summary`**: Use `schemata_ctl.mjs summary` (`~150–300` tokens in plain text or Mermaid) to inspect active diagrams or capture user edits. Never open or read the full `.schemata.json` layout file into context.
4. **No browser subagents or screenshots**: Never launch a `browser` subagent or take screenshots just to inspect or align on a diagram. The `localhost` window is for the human to view and edit directly; the agent aligns strictly through `apply` and `summary`.
5. **Isolate concurrent projects by port**: Use one unique `--project <slug>`, `--port <n>` (or auto-port), and `--doc <path.json>` per concurrent project. Stop instances cleanly with `stop` or `stop-all`.
6. **File-only headless mode by default**: When no human browser window is open, skip `start` and call `apply --doc <path.json> --spec ...` and `summary --doc <path.json>` directly on disk (zero server process, zero Windows teardown risk). When a live browser window IS needed on Windows, pass `--foreground` to `start` and run the command as a background daemon (`IsDaemon: true`).

## Scripts and References

- Controller: [schemata_ctl.mjs](./scripts/schemata_ctl.mjs)
- Standalone Compiler: [build_diagram.mjs](./scripts/build_diagram.mjs)
- Compact Graph Spec & `/api/doc` API: [goal_spec_schema.md](./references/goal_spec_schema.md)
- Example Compact Spec: [goal_alignment_example.json](./examples/goal_alignment_example.json)

Set `$CTL` to `C:\Users\conno\.gemini\config\skills\schemata-diagram-align\scripts\schemata_ctl.mjs`.

## Quick Commands

### 1. Headless File-Only Mode (Default for Agent-Only Alignment)

Compile, export, and read summaries directly from `--doc <path.json>` without starting an HTTP server:

```powershell
node $CTL apply --doc "C:\path\to\proj-a\goals.json" --spec "C:\path\to\proj-a\schemata.spec.json" --svg "C:\path\to\proj-a\goals.svg" --mmd "C:\path\to\proj-a\goals.mmd"
node $CTL summary --doc "C:\path\to\proj-a\goals.json"
```

### 2. Start Live Multi-Port Instances (For Human Browser Review & Editing)

Each project binds to its own `.json` file (`--doc`) and port (`/api/doc` live-syncs updates to the browser automatically). On Windows agent shells, pass `--foreground` and launch with `IsDaemon: true` so tool-session Job Objects do not terminate the server:

```powershell
node $CTL start --project "proj-a" --port 8081 --doc "C:\path\to\proj-a\goals.json" --open --foreground
node $CTL start --project "proj-b" --port 8082 --doc "C:\path\to\proj-b\goals.json" --open --foreground
```

Omit `--port` to auto-assign the next free port (`8080`–`8250`). Omit `--open` to start silently without opening a browser window.

### 3. Compile and Live-Update from a Compact Graph Spec (`apply`)

Write only logical `nodes`, optional `groups`, and `edges` (no `x`/`y`, no ports). Local auto-layout calculates grid positions, wide label gaps, ports, and orthogonal routes at zero token cost, writes `--doc` (plus optional `.svg`/`.mmd`), and auto-refreshes the open browser window:

```powershell
node $CTL apply `
  --project "proj-a" `
  --spec "C:\Users\conno\.gemini\config\skills\schemata-diagram-align\examples\goal_alignment_example.json" `
  --svg "C:\path\to\proj-a\goals.svg" `
  --mmd "C:\path\to\proj-a\goals.mmd"
```

Or pass an inline compact spec directly (`--spec-json`):

```powershell
node $CTL apply --project "proj-a" --spec-json '{"name":"Auth Goal","nodes":[{"id":"a","kind":"io","label":"Spec"},{"id":"b","kind":"service","label":"API"}],"edges":[{"from":"a","to":"b","label":"Contract"}]}'
```

### 4. Read Compact Alignment Overview (`summary`)

Read back the current state (including any human edits saved from the localhost window) in ~150–300 tokens:

```powershell
node $CTL summary --project "proj-a"
node $CTL summary --doc "C:\path\to\proj-a\goals.json"
node $CTL summary --project "proj-a" --format mermaid
```

### 5. Inspect, Open, Export, and Terminate Instances

```powershell
node $CTL list
node $CTL open --project "proj-a"
node $CTL export --project "proj-a" --svg "goals.svg" --mmd "goals.mmd"
node $CTL stop --project "proj-a"
node $CTL stop-all
```

## Validation Checks

- `start`, `apply`, `list`, `export`, `stop`, and `stop-all` print compact JSON with `"ok": true`.
- `summary` prints plain text (`--format text`) or Mermaid (`--format mermaid`) directly so agents can read it in one glance with minimal tokens.
- Confirm `list` returns `"count": 0` after `stop-all`.
