#!/usr/bin/env node
/**
 * Schemata Token-Minimal Multi-Port Controller
 *
 * Commands:
 *   start     --project <slug> [--port <n>] [--doc <path.json>] [--spec <spec.json>] [--open] [--foreground]
 *   apply     (--project <slug> | --port <n> | --doc <path.json>) (--spec <file> | --spec-json <json>) [--svg <out.svg>] [--mmd <out.mmd>]
 *   summary   (--project <slug> | --port <n> | --doc <path.json>) [--format text|mermaid]
 *   list
 *   open      --project <slug> | --port <n>
 *   export    (--project <slug> | --port <n> | --doc <path.json>) [--json <out>] [--svg <out>] [--mmd <out>]
 *   stop      --project <slug> | --port <n> | --all
 *   stop-all
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  compileGoalSpec,
  exportFormats,
  formatCompactMermaid,
  formatCompactSummary,
} from './build_diagram.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(__dirname, '..');
const REGISTRY_PATH = path.join(SKILL_ROOT, '.instances.json');
const SCHEMATA_APP_DIR = process.env.SCHEMATA_APP_DIR || 'f:/Block_diagramV1';
const SERVER_SCRIPT = path.join(SCHEMATA_APP_DIR, 'server.mjs');
const DIST_DIR = path.join(SCHEMATA_APP_DIR, 'dist');
const DEFAULT_BASE_PORT = 8080;
const MAX_PORT = 8250;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(tok);
    }
  }
  return { command: positional[0] || 'help', flags };
}

function readRegistry() {
  try {
    if (!fs.existsSync(REGISTRY_PATH)) return { instances: [] };
    const parsed = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
    if (parsed && Array.isArray(parsed.instances)) return parsed;
  } catch {
    // ignore corrupt registry
  }
  return { instances: [] };
}

function writeRegistry(reg) {
  fs.mkdirSync(path.dirname(REGISTRY_PATH), { recursive: true });
  fs.writeFileSync(REGISTRY_PATH, JSON.stringify(reg, null, 2), 'utf8');
}

function httpRequest(method, urlStr, bodyObj = null, timeout = 2500) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const body = bodyObj !== null ? JSON.stringify(bodyObj) : null;
    const headers = {};
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers,
        timeout,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-JSON
          }
          resolve({ status: res.statusCode || 0, text, json });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout'));
    });
    if (body !== null) req.write(body);
    req.end();
  });
}

async function probeHealth(port) {
  try {
    const res = await httpRequest('GET', `http://127.0.0.1:${port}/api/health`, null, 1200);
    if (res.status === 200 && res.json && res.json.ok && res.json.app === 'schemata') {
      return res.json;
    }
  } catch {
    // not listening or not schemata
  }
  return null;
}

function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => resolve(false));
    srv.listen(port, host, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function findFreePort(reservedPorts, preferred = DEFAULT_BASE_PORT) {
  for (let p = preferred; p <= MAX_PORT; p++) {
    if (reservedPorts.has(p)) continue;
    const freeLocal = await isPortFree(p, '127.0.0.1');
    if (!freeLocal) continue;
    const freeAll = await isPortFree(p, '0.0.0.0');
    if (freeAll) return p;
  }
  throw new Error(`No free port available between ${preferred} and ${MAX_PORT}.`);
}

function openBrowserWindow(url) {
  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return true;
  }
  if (process.platform === 'darwin') {
    const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  }
  const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
  child.unref();
  return true;
}

async function pruneAndRefreshRegistry() {
  const reg = readRegistry();
  const live = [];
  for (const inst of reg.instances) {
    const health = await probeHealth(inst.port);
    if (health) {
      live.push({
        ...inst,
        pid: health.pid || inst.pid,
        project: health.project || inst.project,
        doc: health.file || inst.doc || inst.file || null,
        diagramName: health.diagramName || null,
        blockCount: health.blockCount ?? 0,
        edgeCount: health.edgeCount ?? 0,
        version: health.version ?? 1,
      });
    }
  }
  writeRegistry({ instances: live });
  return live;
}

function ensureBuilt() {
  if (!fs.existsSync(SERVER_SCRIPT)) {
    throw new Error(`Schemata server.mjs not found at ${SERVER_SCRIPT}`);
  }
  if (!fs.existsSync(DIST_DIR)) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npmCmd, ['run', 'build'], { cwd: SCHEMATA_APP_DIR, stdio: 'pipe' });
  }
}

async function waitForReady(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const health = await probeHealth(port);
    if (health) return health;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Schemata instance on port ${port} did not become ready within ${timeoutMs}ms.`);
}

async function waitForStopped(port, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const health = await probeHealth(port);
    if (!health) return true;
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}

function killPidSafely(pid) {
  if (!pid || !Number.isInteger(pid)) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // already exited
  }
}

function getDocFlag(flags) {
  const raw = flags.doc || flags.file;
  return raw ? path.resolve(String(raw)) : null;
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

function loadSpecFromFlags(flags) {
  if (flags.spec) {
    return readJsonFile(path.resolve(String(flags.spec)));
  }
  if (flags['spec-json']) {
    return JSON.parse(String(flags['spec-json']).replace(/^\uFEFF/, ''));
  }
  return null;
}

async function resolveTarget(flags) {
  const live = await pruneAndRefreshRegistry();
  if (flags.port) {
    const port = Number(flags.port);
    const found = live.find((i) => i.port === port);
    if (found) return found;
    const health = await probeHealth(port);
    if (health) {
      return {
        project: health.project || `port-${port}`,
        port,
        pid: health.pid,
        url: `http://localhost:${port}`,
        doc: health.file || null,
      };
    }
    throw new Error(`No Schemata instance running on port ${port}.`);
  }
  if (flags.project) {
    const found = live.find((i) => i.project === String(flags.project));
    if (!found) {
      throw new Error(`No live Schemata instance found for project "${flags.project}".`);
    }
    return found;
  }
  if (live.length === 1) return live[0];
  throw new Error('Specify --project <name> or --port <number>.');
}

async function cmdStart(flags) {
  ensureBuilt();
  const live = await pruneAndRefreshRegistry();
  const project = String(flags.project || 'default').trim();
  const host = String(flags.host || '127.0.0.1').trim();
  const shouldOpen = Boolean(flags.open) && !flags['no-open'];

  let boundDoc = getDocFlag(flags);
  const spec = loadSpecFromFlags(flags);
  if (spec) {
    const compiled = compileGoalSpec(spec);
    if (!boundDoc) {
      const slug = project.replace(/[^a-zA-Z0-9_-]+/g, '-');
      boundDoc = path.join(SKILL_ROOT, 'diagrams', `${slug}.schemata.json`);
    }
    fs.mkdirSync(path.dirname(boundDoc), { recursive: true });
    fs.writeFileSync(boundDoc, JSON.stringify(compiled, null, 2), 'utf8');
  }

  // Reuse existing live instance for the same project unless a different port was requested
  const existing = live.find((i) => i.project === project);
  if (existing && (!flags.port || Number(flags.port) === existing.port)) {
    if (boundDoc && fs.existsSync(boundDoc)) {
      const docObj = JSON.parse(fs.readFileSync(boundDoc, 'utf8'));
      await httpRequest('PUT', `http://127.0.0.1:${existing.port}/api/doc`, docObj);
    }
    const opened = shouldOpen ? openBrowserWindow(existing.url) : false;
    return { ok: true, reused: true, opened, instance: existing };
  }

  const reserved = new Set(live.map((i) => i.port));
  let port;
  if (flags.port) {
    port = Number(flags.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error(`Invalid port: ${flags.port}`);
    }
    const free = await isPortFree(port, '127.0.0.1');
    if (!free) {
      throw new Error(`Port ${port} is already in use. Choose another --port or omit --port to auto-assign.`);
    }
  } else {
    port = await findFreePort(reserved, DEFAULT_BASE_PORT);
  }

  if (!boundDoc) {
    const slug = project.replace(/[^a-zA-Z0-9_-]+/g, '-');
    boundDoc = path.join(SKILL_ROOT, 'diagrams', `${slug}.schemata.json`);
  }

  const env = {
    ...process.env,
    PORT: String(port),
    HOST: host,
    SCHEMATA_PROJECT: project,
    SCHEMATA_FILE: boundDoc,
  };

  const foreground = Boolean(flags.foreground);
  const child = spawn(process.execPath, [SERVER_SCRIPT], {
    cwd: SCHEMATA_APP_DIR,
    env,
    detached: !foreground,
    stdio: foreground ? 'inherit' : 'ignore',
    windowsHide: true,
  });
  if (!foreground) {
    child.unref();
  }

  const health = await waitForReady(port);
  const url = `http://localhost:${port}`;
  const record = {
    project,
    port,
    host,
    pid: health.pid || child.pid,
    url,
    doc: boundDoc,
    startedAt: new Date().toISOString(),
    diagramName: health.diagramName || null,
    blockCount: health.blockCount ?? 0,
    edgeCount: health.edgeCount ?? 0,
  };

  const nextList = live.filter((i) => i.port !== port && i.project !== project);
  nextList.push(record);
  writeRegistry({ instances: nextList });

  const opened = shouldOpen ? openBrowserWindow(url) : false;
  if (foreground) {
    console.log(JSON.stringify({ ok: true, reused: false, foreground: true, opened, instance: record }, null, 2));
    await new Promise((resolve) => {
      const cleanup = () => {
        killPidSafely(child.pid);
      };
      process.once('SIGINT', cleanup);
      process.once('SIGTERM', cleanup);
      child.once('exit', resolve);
    });
    await pruneAndRefreshRegistry();
    return { __silent: true };
  }
  return { ok: true, reused: false, opened, instance: record };
}

/**
 * Compiles a compact graph spec locally (auto-layout + ports + orthogonal routes),
 * writes the full Schemata .json (plus optional .svg/.mmd), and live-pushes via
 * PUT /api/doc to the project's running instance so the user's browser auto-refreshes.
 */
async function cmdApply(flags) {
  const spec = loadSpecFromFlags(flags);
  let doc;
  if (spec) {
    doc = compileGoalSpec(spec);
  } else if (flags.raw && getDocFlag(flags)) {
    doc = JSON.parse(fs.readFileSync(getDocFlag(flags), 'utf8'));
  } else {
    throw new Error('Provide --spec <compact.json> or --spec-json <json>.');
  }

  let target = null;
  if (flags.project || flags.port) {
    try {
      target = await resolveTarget(flags);
    } catch {
      target = null;
    }
  }

  const outDocPath = getDocFlag(flags) || target?.doc || null;
  const files = {};
  if (outDocPath) {
    fs.mkdirSync(path.dirname(outDocPath), { recursive: true });
    fs.writeFileSync(outDocPath, JSON.stringify(doc, null, 2), 'utf8');
    files.doc = outDocPath;
  }

  const exported = await exportFormats(doc, {
    svgPath: flags.svg ? String(flags.svg) : undefined,
    mmdPath: flags.mmd ? String(flags.mmd) : undefined,
  });
  Object.assign(files, exported);

  let version = null;
  if (target) {
    const res = await httpRequest('PUT', `http://127.0.0.1:${target.port}/api/doc`, doc);
    if (res.status !== 200 || !res.json?.ok) {
      throw new Error(`Live push failed: ${res.text}`);
    }
    version = res.json.version ?? null;
  }

  return {
    ok: true,
    mode: target ? 'live' : 'file-only',
    project: target?.project || flags.project || null,
    port: target?.port || null,
    url: target?.url || null,
    name: doc.name,
    nodes: doc.blocks.filter((b) => b.kind !== 'group').length,
    groups: doc.blocks.filter((b) => b.kind === 'group').length,
    edges: doc.edges.length,
    version,
    files,
  };
}

/**
 * Outputs a tiny (~100-250 token) plain-text or Mermaid summary of the active
 * diagram so agents can align goals without ever reading full layout JSON.
 */
async function cmdSummary(flags) {
  let doc = null;
  let meta = {};
  const docFlag = getDocFlag(flags);

  if (docFlag && !flags.project && !flags.port) {
    doc = JSON.parse(fs.readFileSync(docFlag, 'utf8'));
    meta = { project: path.basename(docFlag) };
  } else {
    let target = null;
    try {
      target = await resolveTarget(flags);
    } catch (err) {
      if (docFlag && fs.existsSync(docFlag)) {
        doc = JSON.parse(fs.readFileSync(docFlag, 'utf8'));
        meta = { project: flags.project || path.basename(docFlag), mode: 'file-only' };
      } else {
        throw err;
      }
    }
    if (target) {
      const res = await httpRequest('GET', `http://127.0.0.1:${target.port}/api/doc`);
      if (res.status !== 200 || !res.json?.ok) {
        throw new Error(`Summary read failed: ${res.text}`);
      }
      doc = res.json.document;
      meta = { project: target.project, port: target.port };
    }
  }

  const format = String(flags.format || 'text').toLowerCase();
  if (format === 'mermaid' || format === 'mmd') {
    return { __rawText: doc ? formatCompactMermaid(doc) : 'flowchart LR' };
  }
  return { __rawText: formatCompactSummary(doc, meta) };
}

async function cmdList() {
  const live = await pruneAndRefreshRegistry();
  return { ok: true, count: live.length, instances: live };
}

async function cmdOpen(flags) {
  const target = await resolveTarget(flags);
  const opened = openBrowserWindow(target.url);
  return { ok: true, opened, project: target.project, port: target.port, url: target.url };
}

async function cmdExport(flags) {
  let doc;
  const docFlag = getDocFlag(flags);
  if (docFlag && !flags.project && !flags.port) {
    doc = JSON.parse(fs.readFileSync(docFlag, 'utf8'));
  } else {
    const target = await resolveTarget(flags);
    const res = await httpRequest('GET', `http://127.0.0.1:${target.port}/api/doc`);
    if (res.status !== 200 || !res.json?.ok || !res.json.document) {
      throw new Error(`No diagram loaded on project "${target.project}" (port ${target.port}).`);
    }
    doc = res.json.document;
  }

  const files = {};
  if (flags.json) {
    const outJson = path.resolve(String(flags.json));
    fs.mkdirSync(path.dirname(outJson), { recursive: true });
    fs.writeFileSync(outJson, JSON.stringify(doc, null, 2), 'utf8');
    files.json = outJson;
  }
  const exported = await exportFormats(doc, {
    svgPath: flags.svg ? String(flags.svg) : undefined,
    mmdPath: flags.mmd ? String(flags.mmd) : undefined,
  });
  Object.assign(files, exported);

  return { ok: true, name: doc.name, files };
}

async function stopOne(inst) {
  try {
    await httpRequest('POST', `http://127.0.0.1:${inst.port}/api/shutdown`, {}, 1500);
  } catch {
    // Fallback to PID signal
  }
  let stopped = await waitForStopped(inst.port, 1800);
  if (!stopped && inst.pid) {
    killPidSafely(inst.pid);
    stopped = await waitForStopped(inst.port, 2000);
  }
  return { project: inst.project, port: inst.port, pid: inst.pid, stopped };
}

async function cmdStop(flags, forceAll = false) {
  const live = await pruneAndRefreshRegistry();
  let targets = [];

  if (forceAll || flags.all) {
    targets = live;
  } else if (flags.port) {
    const port = Number(flags.port);
    const existing = live.find((i) => i.port === port);
    if (existing) {
      targets = [existing];
    } else {
      const health = await probeHealth(port);
      if (health) {
        targets = [{ project: health.project || `port-${port}`, port, pid: health.pid }];
      }
    }
  } else if (flags.project) {
    targets = live.filter((i) => i.project === String(flags.project));
  } else {
    throw new Error('Specify --project <name>, --port <number>, or use stop-all.');
  }

  const stopped = [];
  for (const t of targets) {
    stopped.push(await stopOne(t));
  }

  const remaining = await pruneAndRefreshRegistry();
  return { ok: true, stopped, remainingCount: remaining.length };
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  let result;
  switch (command) {
    case 'start':
      result = await cmdStart(flags);
      break;
    case 'apply':
    case 'build':
    case 'push':
      result = await cmdApply(flags);
      break;
    case 'summary':
    case 'read':
      result = await cmdSummary(flags);
      break;
    case 'list':
    case 'status':
      result = await cmdList();
      break;
    case 'open':
      result = await cmdOpen(flags);
      break;
    case 'export':
      result = await cmdExport(flags);
      break;
    case 'stop':
      result = await cmdStop(flags, false);
      break;
    case 'stop-all':
      result = await cmdStop(flags, true);
      break;
    default:
      result = {
        ok: true,
        commands: [
          'start --project <slug> [--port <n>] [--doc <path.json>] [--spec <spec.json>] [--open]',
          'apply (--project <slug> | --port <n> | --doc <path.json>) (--spec <file> | --spec-json <json>) [--svg <out.svg>] [--mmd <out.mmd>]',
          'summary (--project <slug> | --port <n> | --doc <path.json>) [--format text|mermaid]',
          'list',
          'open --project <slug> | --port <n>',
          'export (--project <slug> | --doc <path.json>) [--json <out>] [--svg <out>] [--mmd <out>]',
          'stop --project <slug> | --port <n>',
          'stop-all',
        ],
      };
  }

  if (result && typeof result === 'object' && result.__silent) {
    return;
  }
  if (result && typeof result === 'object' && '__rawText' in result) {
    console.log(result.__rawText);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
