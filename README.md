# Schemata Diagram Align

Agent skill (`SKILL.md`) and zero-dependency Node.js CLI toolkit for building goal-alignment and architecture block diagrams from compact JSON graph specs with local auto-layout, multi-port localhost Schemata live sync, compact text or Mermaid summaries, and SVG/Mermaid exports.

## Features

- **Zero-Token Local Auto-Layout (`scripts/build_diagram.mjs`)**: Compiles compact `groups`, `nodes`, and `edges` (or legacy `lanes`) into grid-snapped (`20px`) Schemata documents with automatic horizontal label-gap widening, port assignment, and orthogonal wire routing.
- **Headless File-Only Mode**: Run `apply --doc`, `summary --doc`, and `export --doc` directly on disk without starting any background server process.
- **Multi-Port Localhost Controller (`scripts/schemata_ctl.mjs`)**: Runs isolated per-project Schemata instances across ports `8080`–`8250` (tracked in gitignored `.instances.json`) with `/api/doc` live browser sync and `/api/shutdown` cleanup.
- **Compact Summaries**: Reads current diagram state (including human edits made in the browser) in `text` or `mermaid` format (~150–300 tokens) without loading full layout JSON into context.

## Requirements

- **Node.js** (ESM; zero npm dependencies required in this repository).
- **For live localhost servers (`start`, `open`, `stop`) and `--svg` export**: A local checkout of [`Vopcin2/schemata-block-diagram`](https://github.com/Vopcin2/schemata-block-diagram) with dependencies installed (`vite`) and `dist/` built, pointed to by `SCHEMATA_APP_DIR` (defaults to `f:/Block_diagramV1`). Headless JSON compilation, `summary`, and `.mmd` export run standalone without `SCHEMATA_APP_DIR`.

## CLI Commands

### Controller (`scripts/schemata_ctl.mjs`)

- **Headless compile, export, and summary**:

```powershell
node scripts/schemata_ctl.mjs apply `
  --doc ".\goals.json" `
  --spec ".\examples\goal_alignment_example.json" `
  --svg ".\goals.svg" `
  --mmd ".\goals.mmd"

node scripts/schemata_ctl.mjs summary --doc ".\goals.json"
```

- **Start an isolated live browser instance** (pass `--foreground` in Windows agent shells):

```powershell
node scripts/schemata_ctl.mjs start --project "proj-a" --port 8081 --doc ".\goals.json" --open --foreground
```

- **Available `schemata_ctl.mjs` commands**:
  - `start --project <slug> [--port <n>] [--doc <path.json>] [--spec <spec.json>] [--open] [--foreground]`
  - `apply` (aliases: `build`, `push`) `(--project <slug> | --port <n> | --doc <path.json>) (--spec <file> | --spec-json <json>) [--svg <out.svg>] [--mmd <out.mmd>]`
  - `summary` (alias: `read`) `(--project <slug> | --port <n> | --doc <path.json>) [--format text|mermaid]`
  - `list` (alias: `status`)
  - `open --project <slug> | --port <n>`
  - `export (--project <slug> | --port <n> | --doc <path.json>) [--json <out>] [--svg <out>] [--mmd <out>]`
  - `stop --project <slug> | --port <n> | --all`
  - `stop-all`

### Standalone Compiler (`scripts/build_diagram.mjs`)

Compile a compact spec directly and optionally push it to a running Schemata server:

```powershell
node scripts/build_diagram.mjs `
  --spec ".\examples\goal_alignment_example.json" `
  --out ".\goals.json" `
  --mmd ".\goals.mmd"
```

Supports `--spec <compact.json>`, `--spec-json <json>`, `--out` (or `--doc`), `--svg <out.svg>`, `--mmd <out.mmd>`, and `--push-url http://127.0.0.1:8081`.

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `SCHEMATA_APP_DIR` | `f:/Block_diagramV1` | Path to local `schemata-block-diagram` checkout used for `server.mjs`, `dist/`, and SSR SVG rendering |

## Repository Contents

- `SKILL.md` — Agent instructions, token-saving rules, and quick command reference
- `scripts/schemata_ctl.mjs` — Multi-port instance manager, live `/api/doc` updater, and summary/export CLI
- `scripts/build_diagram.mjs` — Compact JSON spec compiler, grid auto-layout engine, and Mermaid/SVG exporter
- `references/goal_spec_schema.md` — Compact graph spec format (`groups`, `nodes`, `edges`, `lanes`) and server `/api/*` API reference
- `examples/goal_alignment_example.json` — Example goal-alignment compact graph spec
