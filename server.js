#!/usr/bin/env node
// RideLab local server.
//  - serves the web app from ./public
//  - stores ALL data as plain files under ./data (settings, rides, in-progress journal)
// It listens on 127.0.0.1 only and has no dependencies.
import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.RIDELAB_DATA || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 8765);
const HOST = '127.0.0.1';
const MAX_BODY = 20 * 1024 * 1024;

const RIDES = path.join(DATA, 'rides');
const JOURNAL_DIR = path.join(DATA, 'journal');
const JOURNAL = path.join(JOURNAL_DIR, 'current.jsonl');
const SETTINGS = path.join(DATA, 'settings.json');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon',
};

const DEFAULT_SETTINGS = {
  ftp: 150, ftpTested: false, ftpDate: null,
  weightKg: null, maxHr: 179, rampStart: 80, rampStep: 20,
};

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const safeId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(bad('body too large', 413)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const text = await readBody(req);
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw bad('invalid JSON'); }
}

async function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, text);
  await fs.rename(tmp, file);
}

async function readJsonFile(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

function cleanSettings(input) {
  if (!input || typeof input !== 'object') throw bad('settings must be an object');
  const out = {};
  const num = (k, min, max, nullable = false) => {
    if (input[k] === undefined) return;
    if (input[k] === null && nullable) { out[k] = null; return; }
    const v = Number(input[k]);
    if (!Number.isFinite(v) || v < min || v > max) throw bad(`${k} must be between ${min} and ${max}`);
    out[k] = v;
  };
  num('ftp', 30, 600); num('weightKg', 20, 300, true); num('maxHr', 100, 230);
  num('rampStart', 30, 300); num('rampStep', 5, 50);
  if (typeof input.ftpTested === 'boolean') out.ftpTested = input.ftpTested;
  if (input.ftpDate === null || typeof input.ftpDate === 'string') {
    if (input.ftpDate !== undefined) out.ftpDate = input.ftpDate;
  }
  return out;
}

async function parseJournal() {
  let text;
  try { text = await fs.readFile(JOURNAL, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return { exists: false, header: null, items: [] }; throw e; }
  let header = null; const items = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let obj; try { obj = JSON.parse(line); } catch { continue; } // a torn last line after a crash is skipped
    if (obj && obj.header && !header) header = obj.header; else items.push(obj);
  }
  return { exists: true, header, items };
}

async function api(req, res, url) {
  const p = url.pathname;
  const m = req.method;

  if (p === '/api/settings') {
    if (m === 'GET') return json(res, 200, { ...DEFAULT_SETTINGS, ...(await readJsonFile(SETTINGS, {})) });
    if (m === 'PUT') {
      const current = { ...DEFAULT_SETTINGS, ...(await readJsonFile(SETTINGS, {})) };
      const next = { ...current, ...cleanSettings(await readJson(req)) };
      await atomicWrite(SETTINGS, JSON.stringify(next, null, 2));
      return json(res, 200, next);
    }
  }

  if (p === '/api/journal') {
    if (m === 'GET') return json(res, 200, await parseJournal());
    if (m === 'DELETE') { await fs.rm(JOURNAL, { force: true }); return json(res, 200, { ok: true }); }
  }
  if (p === '/api/journal/start' && m === 'POST') {
    const body = await readJson(req);
    if (!body.header || !safeId(body.header.id)) throw bad('header with a valid id required');
    await fs.mkdir(JOURNAL_DIR, { recursive: true });
    await fs.writeFile(JOURNAL, JSON.stringify({ header: body.header }) + '\n');
    return json(res, 200, { ok: true });
  }
  if (p === '/api/journal/append' && m === 'POST') {
    const body = await readJson(req);
    if (!Array.isArray(body.items)) throw bad('items array required');
    if (!(await parseJournal()).exists) throw bad('no journal in progress', 409);
    if (body.items.length) {
      await fs.appendFile(JOURNAL, body.items.map((i) => JSON.stringify(i)).join('\n') + '\n');
    }
    return json(res, 200, { ok: true, n: body.items.length });
  }

  if (p === '/api/rides') {
    if (m === 'POST') {
      const ride = await readJson(req);
      if (!safeId(ride.id)) throw bad('valid ride id required');
      await fs.mkdir(RIDES, { recursive: true });
      const { samples, ...meta } = ride;
      await atomicWrite(path.join(RIDES, `${ride.id}.json`), JSON.stringify(ride));
      await atomicWrite(path.join(RIDES, `${ride.id}.meta.json`), JSON.stringify(meta));
      return json(res, 200, { ok: true, id: ride.id });
    }
    if (m === 'GET') {
      let names = [];
      try { names = await fs.readdir(RIDES); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const metas = [];
      for (const n of names.filter((x) => x.endsWith('.meta.json'))) {
        try { metas.push(JSON.parse(await fs.readFile(path.join(RIDES, n), 'utf8'))); } catch { /* skip */ }
      }
      metas.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
      return json(res, 200, metas);
    }
  }
  const rideMatch = p.match(/^\/api\/rides\/([^/]+)$/);
  if (rideMatch && m === 'GET') {
    const id = rideMatch[1];
    if (!safeId(id)) throw bad('bad id');
    const ride = await readJsonFile(path.join(RIDES, `${id}.json`), null);
    if (!ride) throw bad('not found', 404);
    return json(res, 200, ride);
  }

  throw bad('not found', 404);
}

async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) throw bad('forbidden', 403);
  let st;
  try { st = await fs.stat(file); } catch { throw bad('not found', 404); }
  if (!st.isFile()) throw bad('not found', 404);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

const server = http.createServer(async (req, res) => {
  try {
    // Block DNS-rebinding: only answer requests addressed to our own localhost name.
    if (!allowedHosts.has(String(req.headers.host))) throw bad('forbidden host', 403);
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        // Custom header forces a CORS preflight for other websites, which this server never approves.
        if (req.headers['x-ridelab'] !== '1') throw bad('missing x-ridelab header', 403);
        const origin = req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}`) throw bad('bad origin', 403);
      }
      return await api(req, res, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw bad('method not allowed', 405);
    return await serveStatic(req, res, url);
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    if (!res.headersSent) json(res, status, { error: err.message });
    else res.end();
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. RideLab may already be running: open http://localhost:${PORT}`);
  } else console.error(err);
  process.exit(1);
});

await fs.mkdir(RIDES, { recursive: true });
await fs.mkdir(JOURNAL_DIR, { recursive: true });
server.listen(PORT, HOST, () => {
  console.log(`RideLab running at http://localhost:${PORT}`);
  console.log(`Data folder: ${DATA}`);
  console.log('Leave this window open while you ride. Press Ctrl+C to stop.');
});
