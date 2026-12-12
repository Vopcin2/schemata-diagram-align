#!/usr/bin/env node
/**
 * Schemata Compact Graph Spec Compiler, Auto-Layout Engine & Summary Formatter
 *
 * Accepts a compact token-efficient JSON spec containing only logical nodes,
 * optional groups (or lanes), and edges — with ZERO manual pixel coordinates or
 * port IDs required — and computes clean grid-snapped positions, wide horizontal
 * label gaps, non-overlapping ports, and orthogonal routes locally at zero token cost.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const SCHEMATA_APP_DIR = process.env.SCHEMATA_APP_DIR || 'f:/Block_diagramV1';
const GRID = 20;

const STATUS_ACCENTS = {
  done: '#059669',
  active: '#2563EB',
  blocked: '#E11D48',
  planned: '#64748B',
  decision: '#D97706',
};

const KIND_ACCENTS = {
  process: '#2563EB',
  system: '#0D9488',
  io: '#D97706',
  decision: '#D97706',
  database: '#0D9488',
  queue: '#EA580C',
  terminal: '#0EA5E9',
  service: '#2563EB',
  cloud: '#7C3AED',
  junction: '#64748B',
  group: '#64748B',
  note: '#CA8A04',
};

const VALID_KINDS = new Set(Object.keys(KIND_ACCENTS));

function snap(n) {
  return Math.round(n / GRID) * GRID;
}

function slugId(raw, fallback) {
  const cleaned = String(raw || fallback)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

function estimateLabelWidth(text) {
  if (!text) return 0;
  return Math.ceil(String(text).length * 7.4 + 38);
}

function estimateBlockSize(block) {
  const kind = VALID_KINDS.has(block.kind) ? block.kind : 'process';
  if (kind === 'junction') {
    return {
      width: block.width ? snap(block.width) : 60,
      height: block.height ? snap(block.height) : 60,
    };
  }
  const labelW = String(block.label || '').length * 8.4 + 52;
  const subW = String(block.subtitle || '').length * 6.6 + 48;
  const baseMin = kind === 'decision' ? 230 : 200;
  const autoW = Math.min(340, Math.max(baseMin, Math.max(labelW, subW)));
  const autoH = kind === 'decision' ? 110 : block.subtitle ? 86 : 76;
  return {
    width: block.width ? snap(block.width) : snap(autoW),
    height: block.height ? snap(block.height) : snap(autoH),
  };
}

/**
 * Topologically orders a subset of nodes using edges whose endpoints both live
 * in that subset. Ignores cycle back-edges and preserves author order on ties.
 */
function topoSortSubset(nodes, edges) {
  const idSet = new Set(nodes.map((n) => n.id));
  const orderIndex = new Map(nodes.map((n, i) => [n.id, i]));
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  const adj = new Map(nodes.map((n) => [n.id, []]));

  for (const e of edges) {
    if (!e?.from || !e?.to || e.from === e.to || e.feedback) continue;
    if (!idSet.has(e.from) || !idSet.has(e.to)) continue;
    // Skip backward edge if it would immediately create a 2-cycle against author order
    if (adj.get(e.to).includes(e.from)) continue;
    adj.get(e.from).push(e.to);
    indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
  }

  const ready = nodes.filter((n) => (indeg.get(n.id) || 0) === 0).map((n) => n.id);
  const sortedIds = [];
  const visited = new Set();

  while (sortedIds.length < nodes.length) {
    if (ready.length === 0) {
      // Break cycle deterministically by author order
      const next = nodes.find((n) => !visited.has(n.id));
      if (!next) break;
      ready.push(next.id);
    }
    ready.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
    const cur = ready.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    sortedIds.push(cur);
    for (const nxt of adj.get(cur) || []) {
      const rem = (indeg.get(nxt) || 0) - 1;
      indeg.set(nxt, rem);
      if (rem === 0 && !visited.has(nxt)) ready.push(nxt);
    }
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  return sortedIds.map((id) => byId.get(id)).filter(Boolean);
}

/**
 * Converts a compact flat graph spec (`nodes`, optional `groups`, `edges`) into
 * structured horizontal lanes with topological ordering and automatic cycle handling.
 */
function normalizeFlatGraphToLanes(spec) {
  const rawNodes = Array.isArray(spec.nodes)
    ? spec.nodes
    : Array.isArray(spec.blocks)
      ? spec.blocks
      : [];
  const rawGroups = Array.isArray(spec.groups) ? spec.groups : [];
  const rawEdges = Array.isArray(spec.edges) ? spec.edges : [];
  const maxPerRow = Math.max(2, Math.min(6, Number(spec.maxPerRow) || 4));

  if (rawNodes.length === 0) {
    throw new Error('Compact graph spec must contain a non-empty "nodes" (or "lanes") array.');
  }

  // Case 1: Nodes reference groups -> build clean group lanes + optional upstream/downstream lanes
  const groupDefs = new Map();
  for (const g of rawGroups) {
    if (g && g.id) {
      groupDefs.set(String(g.id), {
        id: String(g.id),
        label: String(g.label || g.id),
        accent: g.accent || '#64748B',
      });
    }
  }
  for (const n of rawNodes) {
    if (n.group && !groupDefs.has(String(n.group))) {
      groupDefs.set(String(n.group), {
        id: String(n.group),
        label: String(n.group),
        accent: '#64748B',
      });
    }
  }

  if (groupDefs.size > 0) {
    const groupedMap = new Map();
    for (const gid of groupDefs.keys()) groupedMap.set(gid, []);
    const ungrouped = [];

    for (const n of rawNodes) {
      if (n.group && groupedMap.has(String(n.group))) {
        groupedMap.get(String(n.group)).push(n);
      } else {
        ungrouped.push(n);
      }
    }

    // Separate ungrouped nodes into upstream (feed into groups) vs downstream (fed by groups)
    const groupedIds = new Set(rawNodes.filter((n) => n.group).map((n) => n.id));
    const topUngrouped = [];
    const bottomUngrouped = [];
    for (const n of ungrouped) {
      const feedsGroup = rawEdges.some((e) => e.from === n.id && groupedIds.has(e.to));
      const fedByGroup = rawEdges.some((e) => e.to === n.id && groupedIds.has(e.from));
      if (feedsGroup && !fedByGroup) {
        topUngrouped.push(n);
      } else {
        bottomUngrouped.push(n);
      }
    }

    const lanes = [];
    if (topUngrouped.length > 0) {
      lanes.push({ id: 'lane_upstream', blocks: topoSortSubset(topUngrouped, rawEdges) });
    }
    for (const [gid, gdef] of groupDefs.entries()) {
      const members = groupedMap.get(gid) || [];
      if (members.length === 0) continue;
      lanes.push({
        id: gdef.id,
        label: gdef.label,
        accent: gdef.accent,
        blocks: topoSortSubset(members, rawEdges),
      });
    }
    if (bottomUngrouped.length > 0) {
      lanes.push({ id: 'lane_downstream', blocks: topoSortSubset(bottomUngrouped, rawEdges) });
    }
    return lanes;
  }

  // Case 2: Pure flat graph (no groups) -> topological order chunked cleanly into balanced rows
  const ordered = topoSortSubset(rawNodes, rawEdges);
  const lanes = [];
  for (let i = 0; i < ordered.length; i += maxPerRow) {
    lanes.push({
      id: `lane_${lanes.length}`,
      blocks: ordered.slice(i, i + maxPerRow),
    });
  }
  return lanes;
}

export function compileGoalSpec(spec) {
  if (!spec || typeof spec !== 'object') {
    throw new Error('Goal spec must be a JSON object.');
  }
  const name = String(spec.name || 'Goal Alignment Diagram').trim();
  const theme = spec.theme === 'light' ? 'light' : 'dark';
  const rawEdges = Array.isArray(spec.edges) ? spec.edges : [];
  const rawLanes =
    Array.isArray(spec.lanes) && spec.lanes.length > 0
      ? spec.lanes
      : normalizeFlatGraphToLanes(spec);

  // Index edges between adjacent blocks in the same lane to compute generous label gaps
  const pairLabelWidth = new Map();
  for (const e of rawEdges) {
    if (!e?.from || !e?.to) continue;
    const w = estimateLabelWidth(e.label || '');
    const k1 = `${e.from}->${e.to}`;
    const k2 = `${e.to}->${e.from}`;
    pairLabelWidth.set(k1, Math.max(pairLabelWidth.get(k1) || 0, w));
    pairLabelWidth.set(k2, Math.max(pairLabelWidth.get(k2) || 0, w));
  }

  const START_X = 120;
  const START_Y = 40;
  const GROUP_PAD_X = 24;
  const GROUP_PAD_TOP = 44;
  const GROUP_PAD_BOTTOM = 24;
  const LANE_GAP_Y = 104;

  const blocks = [];
  const groupBlocks = [];
  const blockMeta = new Map(); // id -> { block, laneIndex, colIndex }
  let cursorY = START_Y;
  let zCounter = 10;

  // Pass 1: Place all blocks lane-by-lane with generous gaps
  rawLanes.forEach((lane, laneIndex) => {
    const laneBlocks = Array.isArray(lane.blocks) ? lane.blocks : [];
    if (laneBlocks.length === 0) return;

    const hasGroup = Boolean(lane.label);
    const blockYBase = hasGroup ? cursorY + GROUP_PAD_TOP : cursorY;

    let cursorX = hasGroup ? START_X + GROUP_PAD_X : START_X;
    let maxRowH = 80;
    const placedInLane = [];

    laneBlocks.forEach((item, colIndex) => {
      const id = String(item.id || `b_${laneIndex}_${colIndex}`);
      const kind = VALID_KINDS.has(item.kind) ? item.kind : 'process';
      const { width, height } = estimateBlockSize(item);
      maxRowH = Math.max(maxRowH, height);

      if (colIndex > 0) {
        const prevId = placedInLane[colIndex - 1].id;
        const neededLabelW = pairLabelWidth.get(`${prevId}->${id}`) || 0;
        const gap = snap(Math.max(140, neededLabelW + 44));
        cursorX += gap;
      }

      const statusKey = item.status ? String(item.status).toLowerCase() : '';
      const accentColor =
        item.accent ||
        STATUS_ACCENTS[statusKey] ||
        KIND_ACCENTS[kind] ||
        '#2563EB';

      const statusPrefix =
        statusKey === 'done'
          ? '[DONE] '
          : statusKey === 'active'
            ? '[ACTIVE] '
            : statusKey === 'blocked'
              ? '[BLOCKED] '
              : '';
      const subtitle = item.subtitle
        ? `${statusPrefix}${item.subtitle}`
        : statusPrefix
          ? statusPrefix.trim()
          : undefined;

      const block = {
        id,
        kind,
        x: snap(cursorX),
        y: snap(blockYBase),
        width,
        height,
        label: String(item.label || id),
        ...(subtitle ? { subtitle } : {}),
        accentColor,
        borderStyle: item.borderStyle || (kind === 'cloud' ? 'dashed' : 'solid'),
        ports: [],
        zIndex: zCounter++,
      };

      placedInLane.push(block);
      blockMeta.set(id, { block, laneIndex, colIndex });
      cursorX += width;
    });

    // Vertically center shorter blocks within the same lane
    for (const b of placedInLane) {
      b.y = snap(blockYBase + (maxRowH - b.height) / 2);
      blocks.push(b);
    }

    if (hasGroup) {
      const minX = Math.min(...placedInLane.map((b) => b.x)) - GROUP_PAD_X;
      const maxX = Math.max(...placedInLane.map((b) => b.x + b.width)) + GROUP_PAD_X;
      const groupH = snap(GROUP_PAD_TOP + maxRowH + GROUP_PAD_BOTTOM);
      groupBlocks.push({
        id: slugId(lane.id, `grp_lane_${laneIndex}`),
        kind: 'group',
        x: snap(minX),
        y: snap(cursorY),
        width: snap(maxX - minX),
        height: groupH,
        label: String(lane.label),
        accentColor: lane.accent || '#64748B',
        borderStyle: 'dashed',
        ports: [],
        zIndex: laneIndex + 1,
      });
      cursorY = snap(cursorY + groupH + LANE_GAP_Y);
    } else {
      cursorY = snap(blockYBase + maxRowH + LANE_GAP_Y);
    }
  });

  // Pass 2: Choose optimal port sides for every edge & allocate spaced ports
  const portRequests = new Map();
  const edgePlans = [];

  function queuePort(blockId, side, edgeIndex, end, otherCoord) {
    const key = `${blockId}:${side}`;
    if (!portRequests.has(key)) portRequests.set(key, []);
    const list = portRequests.get(key);
    const portId = `${blockId}_${side[0]}${list.length + 1}`;
    list.push({ edgeIndex, end, otherCoord, portId });
    return portId;
  }

  rawEdges.forEach((edge, edgeIndex) => {
    const srcMeta = blockMeta.get(edge.from);
    const tgtMeta = blockMeta.get(edge.to);
    if (!srcMeta || !tgtMeta || edge.from === edge.to) return;

    const s = srcMeta.block;
    const t = tgtMeta.block;
    const sCx = s.x + s.width / 2;
    const sCy = s.y + s.height / 2;
    const tCx = t.x + t.width / 2;
    const tCy = t.y + t.height / 2;

    const isImplicitBackEdge =
      (srcMeta.laneIndex === tgtMeta.laneIndex && tCx < sCx) ||
      srcMeta.laneIndex > tgtMeta.laneIndex;
    const isFeedback = Boolean(edge.feedback) || isImplicitBackEdge;

    let srcSide;
    let tgtSide;
    let bendOffset = typeof edge.bendOffset === 'number' ? edge.bendOffset : undefined;

    if (srcMeta.laneIndex === tgtMeta.laneIndex) {
      if (tCx >= sCx && !edge.feedback) {
        srcSide = 'right';
        tgtSide = 'left';
      } else {
        srcSide = 'top';
        tgtSide = 'top';
      }
    } else if (srcMeta.laneIndex < tgtMeta.laneIndex) {
      srcSide = 'bottom';
      tgtSide = 'top';
    } else {
      // Upward cross-lane flow
      if (Math.abs(srcMeta.laneIndex - tgtMeta.laneIndex) >= 2 || edge.feedback) {
        srcSide = 'left';
        tgtSide = 'left';
        if (bendOffset === undefined) bendOffset = -60;
      } else {
        srcSide = 'top';
        tgtSide = 'bottom';
      }
    }

    const srcSortCoord = srcSide === 'top' || srcSide === 'bottom' ? tCx : tCy;
    const tgtSortCoord = tgtSide === 'top' || tgtSide === 'bottom' ? sCx : sCy;

    const sourcePortId = queuePort(s.id, srcSide, edgeIndex, 'source', srcSortCoord);
    const targetPortId = queuePort(t.id, tgtSide, edgeIndex, 'target', tgtSortCoord);

    edgePlans.push({
      id: edge.id || `e_${edgeIndex + 1}`,
      sourceBlockId: s.id,
      sourcePortId,
      targetBlockId: t.id,
      targetPortId,
      ...(edge.label ? { label: String(edge.label) } : {}),
      routing: edge.routing || 'orthogonal',
      lineStyle: edge.style || (isFeedback ? 'dashed' : 'solid'),
      ...(edge.color ? { color: edge.color } : edge.feedback ? { color: '#D97706' } : {}),
      strokeWidth: typeof edge.strokeWidth === 'number' ? edge.strokeWidth : 2,
      startMarker: edge.startMarker || 'none',
      endMarker: edge.endMarker || 'arrow',
      ...(edge.animated ? { animated: true } : {}),
      ...(bendOffset !== undefined ? { bendOffset } : {}),
    });
  });

  // Assign evenly spaced port offsets sorted by target coordinate to prevent wire crossings
  for (const [key, reqs] of portRequests.entries()) {
    const [blockId, side] = key.split(':');
    const meta = blockMeta.get(blockId);
    if (!meta) continue;
    reqs.sort((a, b) => a.otherCoord - b.otherCoord);
    const n = reqs.length;
    reqs.forEach((req, idx) => {
      const offset = n === 1 ? 0.5 : Number(((idx + 1) / (n + 1)).toFixed(2));
      meta.block.ports.push({
        id: req.portId,
        side,
        offset,
        kind: req.end === 'source' ? 'out' : 'in',
      });
    });
  }

  // Ensure every non-group block has at least basic ports for interactive editing
  for (const b of blocks) {
    const sides = new Set(b.ports.map((p) => p.side));
    if (!sides.has('left')) b.ports.push({ id: `${b.id}_l_def`, side: 'left', offset: 0.5, kind: 'in' });
    if (!sides.has('right')) b.ports.push({ id: `${b.id}_r_def`, side: 'right', offset: 0.5, kind: 'out' });
  }

  return {
    schemaVersion: 1,
    id: slugId(spec.id || name, `doc_${Date.now()}`),
    name,
    updatedAt: Date.now(),
    settings: {
      gridSize: GRID,
      snapToGrid: true,
      smartGuides: true,
      gridStyle: spec.gridStyle || 'dots',
      defaultRouting: 'orthogonal',
      showCrossingHalos: true,
      soundEffects: false,
      theme,
    },
    blocks: [...groupBlocks, ...blocks],
    edges: edgePlans,
  };
}

/**
 * Pure-Node ultra-compact Mermaid formatter (zero Vite startup cost).
 */
export function formatCompactMermaid(doc) {
  const esc = (s) => String(s || '').replace(/"/g, "'").replace(/\r?\n/g, ' ');
  const safeId = (id) => {
    const cleaned = String(id || 'n').replace(/[^a-zA-Z0-9_]/g, '_');
    return /^[0-9]/.test(cleaned) ? `n_${cleaned}` : cleaned;
  };
  const blocks = Array.isArray(doc?.blocks) ? doc.blocks : [];
  const edges = Array.isArray(doc?.edges) ? doc.edges : [];
  const groups = blocks.filter((b) => b.kind === 'group');
  const nodes = blocks.filter((b) => b.kind !== 'group');

  const lines = ['flowchart LR'];
  const assigned = new Set();

  const renderNode = (b, indent) => {
    const sid = safeId(b.id);
    const txt = b.subtitle ? `${esc(b.label)} — ${esc(b.subtitle)}` : esc(b.label);
    if (b.kind === 'decision') return `${indent}${sid}{"${txt}"}`;
    if (b.kind === 'database') return `${indent}${sid}[("${txt}")]`;
    if (b.kind === 'terminal') return `${indent}${sid}(["${txt}"])`;
    return `${indent}${sid}["${txt}"]`;
  };

  for (const g of groups) {
    const members = nodes.filter(
      (n) =>
        n.x >= g.x - 4 &&
        n.y >= g.y - 4 &&
        n.x + n.width <= g.x + g.width + 4 &&
        n.y + n.height <= g.y + g.height + 4
    );
    if (members.length === 0) continue;
    lines.push(`  subgraph ${safeId(g.id)}["${esc(g.label)}"]`);
    for (const m of members) {
      assigned.add(m.id);
      lines.push(renderNode(m, '    '));
    }
    lines.push('  end');
  }

  for (const n of nodes) {
    if (!assigned.has(n.id)) lines.push(renderNode(n, '  '));
  }

  for (const e of edges) {
    const from = safeId(e.sourceBlockId);
    const to = safeId(e.targetBlockId);
    const arrow = e.lineStyle === 'dashed' ? '-.->' : '-->';
    if (e.label) {
      lines.push(`  ${from} ${arrow}|"${esc(e.label)}"| ${to}`);
    } else {
      lines.push(`  ${from} ${arrow} ${to}`);
    }
  }
  return lines.join('\n');
}

/**
 * Pure-Node ultra-compact plain-text overview (~100-250 tokens) for agent alignment.
 */
export function formatCompactSummary(doc, meta = {}) {
  if (!doc) {
    return `# ${meta.project || 'Schemata'} (no diagram loaded)`;
  }
  const blocks = Array.isArray(doc.blocks) ? doc.blocks : [];
  const edges = Array.isArray(doc.edges) ? doc.edges : [];
  const groups = blocks.filter((b) => b.kind === 'group');
  const nodes = blocks.filter((b) => b.kind !== 'group');

  const headerMeta = [
    `${nodes.length} nodes`,
    ...(groups.length ? [`${groups.length} groups`] : []),
    `${edges.length} edges`,
    ...(meta.project ? [`project=${meta.project}`] : []),
    ...(meta.port ? [`port=${meta.port}`] : []),
  ].join(', ');

  const lines = [`# ${doc.name || 'Untitled'} (${headerMeta})`];

  if (groups.length > 0) {
    lines.push('Groups:');
    for (const g of groups) {
      lines.push(`- ${g.id}: ${g.label}`);
    }
  }

  lines.push('Nodes:');
  for (const n of nodes) {
    const sub = n.subtitle ? ` — ${n.subtitle}` : '';
    lines.push(`- ${n.id} [${n.kind}]: ${n.label}${sub}`);
  }

  if (edges.length > 0) {
    lines.push('Edges:');
    for (const e of edges) {
      const style = e.lineStyle === 'dashed' ? ' (dashed)' : '';
      const lbl = e.label ? ` : ${e.label}` : '';
      lines.push(`- ${e.sourceBlockId} -> ${e.targetBlockId}${lbl}${style}`);
    }
  }

  return lines.join('\n');
}

export async function loadSchemataIo() {
  const viteEntry = pathToFileURL(path.join(SCHEMATA_APP_DIR, 'node_modules/vite/dist/node/index.js')).href;
  const { createServer } = await import(viteEntry);
  const server = await createServer({
    root: SCHEMATA_APP_DIR,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  const mod = await server.ssrLoadModule('/src/engine/io.ts');
  return {
    mod,
    close: () => server.close(),
  };
}

export async function exportFormats(doc, { svgPath, mmdPath }) {
  const results = {};
  if (mmdPath) {
    const outMmd = path.resolve(mmdPath);
    fs.mkdirSync(path.dirname(outMmd), { recursive: true });
    fs.writeFileSync(outMmd, formatCompactMermaid(doc) + '\n', 'utf8');
    results.mmd = outMmd;
  }
  if (svgPath) {
    const loader = await loadSchemataIo();
    try {
      const outSvg = path.resolve(svgPath);
      fs.mkdirSync(path.dirname(outSvg), { recursive: true });
      fs.writeFileSync(outSvg, loader.mod.exportToSvg(doc), 'utf8');
      results.svg = outSvg;
    } finally {
      await loader.close();
    }
  }
  return results;
}

function httpPutJson(urlStr, payload) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 4000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(text));
            } catch {
              resolve({ ok: true });
            }
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${text}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
    req.write(body);
    req.end();
  });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.spec && !args['spec-json'])) {
    console.log(
      JSON.stringify({
        ok: false,
        usage:
          'node build_diagram.mjs --spec <compact.json> | --spec-json <json> [--out <diagram.json>] [--svg <out.svg>] [--mmd <out.mmd>] [--push-url http://127.0.0.1:8081]',
      })
    );
    process.exit(args.help ? 0 : 1);
  }

  const rawSpec = (args.spec
    ? fs.readFileSync(path.resolve(args.spec), 'utf8')
    : String(args['spec-json'])
  ).replace(/^\uFEFF/, '');
  const spec = JSON.parse(rawSpec);
  const doc = compileGoalSpec(spec);

  const files = {};
  const outPath = args.out || args.doc;
  if (outPath) {
    const outJson = path.resolve(String(outPath));
    fs.mkdirSync(path.dirname(outJson), { recursive: true });
    fs.writeFileSync(outJson, JSON.stringify(doc, null, 2), 'utf8');
    files.json = outJson;
  }

  const exported = await exportFormats(doc, {
    svgPath: args.svg,
    mmdPath: args.mmd,
  });
  Object.assign(files, exported);

  let pushed = null;
  if (args['push-url']) {
    const base = String(args['push-url']).replace(/\/+$/, '');
    pushed = await httpPutJson(`${base}/api/doc`, doc);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        id: doc.id,
        name: doc.name,
        blocks: doc.blocks.length,
        edges: doc.edges.length,
        files,
        pushed,
      },
      null,
      2
    )
  );
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isCli) {
  main().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    process.exit(1);
  });
}
