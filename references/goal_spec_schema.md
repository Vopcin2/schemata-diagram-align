# Compact Graph Spec & File-Backed `/api/doc` Reference

## 1. Compact Graph Spec (`nodes` + optional `groups` + `edges`)

No pixel coordinates (`x`, `y`, `width`, `height`) or port IDs are needed. The local compiler (`build_diagram.mjs` / `schemata_ctl.mjs apply`) auto-layers nodes topologically, clusters groups, sizes blocks to text, widens horizontal gaps so edge labels never clip, allocates non-overlapping ports, and routes feedback edges cleanly.

```json
{
  "name": "Goal Alignment",
  "theme": "dark",
  "groups": [
    { "id": "plan", "label": "1. Design & Sign-Off", "accent": "#2563EB" },
    { "id": "build", "label": "2. Build & Verify", "accent": "#059669" }
  ],
  "nodes": [
    { "id": "goal", "kind": "terminal", "label": "Target Outcome", "subtitle": "Scope & limits", "group": "plan", "status": "done" },
    { "id": "arch", "kind": "system", "label": "Architecture", "subtitle": "Contracts & modules", "group": "plan", "status": "active" },
    { "id": "gate", "kind": "decision", "label": "User Sign-Off", "subtitle": "Edit live on localhost", "group": "plan", "status": "decision" },
    { "id": "code", "kind": "service", "label": "Implementation", "subtitle": "Code & scripts", "group": "build", "status": "planned" },
    { "id": "test", "kind": "process", "label": "Verification", "subtitle": "Typecheck & tests", "group": "build", "status": "planned" }
  ],
  "edges": [
    { "from": "goal", "to": "arch", "label": "Requirements" },
    { "from": "arch", "to": "gate", "label": "Proposed Plan", "animated": true },
    { "from": "gate", "to": "arch", "label": "Revise", "feedback": true, "color": "#DC2626" },
    { "from": "gate", "to": "code", "label": "Approved", "color": "#059669", "animated": true },
    { "from": "code", "to": "test", "label": "Build Output" }
  ]
}
```

### Node Fields
- `id` (required): Short unique identifier.
- `label` (required): Primary block title.
- `kind` (optional, default `process`): `process`, `system`, `service`, `io`, `decision`, `database`, `queue`, `terminal`, `cloud`, `junction`, `note`.
- `subtitle` (optional): Concise secondary text or file path.
- `group` (optional): ID referencing an entry in `groups`.
- `status` (optional): Semantic color + badge (`done` `#059669`, `active` `#2563EB`, `blocked` `#E11D48`, `planned` `#64748B`, `decision` `#D97706`).
- `accent` (optional): Hex accent override.

### Edge Fields
- `from`, `to` (required): Node IDs.
- `label` (optional): Wire pill label (horizontal gaps widen automatically to fit).
- `style` (optional): `solid` (default), `dashed`, `dotted`.
- `color` (optional): Hex stroke color.
- `animated` (optional): `true` enables directional signal motion.
- `feedback` (optional): `true` routes overhead or left-margin return loop.

*(Legacy `lanes` format is also supported for explicit row ordering.)*

## 2. File-Backed Multi-Port Server API (`f:\Block_diagramV1\server.mjs`)

Each `start --project <slug> --port <n> --doc <path.json>` instance exposes:
- `GET /api/health` — Returns `{ ok, app: "schemata", pid, port, project, file, version, diagramName, blockCount, edgeCount }`.
- `GET /api/doc` — Returns `{ ok, project, doc, version, syncEnabled, document }`.
- `PUT /api/doc` — Saves the updated diagram to `--doc` on disk and increments `version`; open browser tabs poll `/api/health` every 1.5s and auto-refresh seamlessly.
- `POST /api/shutdown` — Loopback-only graceful shutdown used by `stop` and `stop-all`.
