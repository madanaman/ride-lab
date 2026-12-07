import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 18700 + Math.floor(Math.random() * 500);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ridelab-test-'));
let child;

function raw(method, url, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: url, headers: { host: `127.0.0.1:${PORT}`, ...headers } }, (res) => {
      let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, text: d, json: () => JSON.parse(d) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}
const call = (m, u, body) => raw(m, u, { headers: { 'x-ridelab': '1', 'content-type': 'application/json' }, body });

before(async () => {
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), RIDELAB_DATA: DATA } });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (String(d).includes('running')) resolve(); });
    child.on('exit', (c) => reject(new Error('server exited ' + c)));
    setTimeout(() => reject(new Error('server start timeout')), 8000);
  });
});
after(() => { child.kill(); });

test('serves the app and rejects path traversal', async () => {
  const idx = await raw('GET', '/');
  assert.equal(idx.status, 200); assert.match(idx.text, /RideLab/);
  assert.equal((await raw('GET', '/js/main.js')).status, 200);
  assert.notEqual((await raw('GET', '/../server.js')).status, 200);
  assert.notEqual((await raw('GET', '/%2e%2e/server.js')).status, 200);
  assert.equal((await raw('GET', '/nope.html')).status, 404);
});

test('rejects wrong Host header (DNS rebinding) and requests without the custom header', async () => {
  assert.equal((await raw('GET', '/api/settings', { headers: { host: 'evil.example.com' } })).status, 403);
  assert.equal((await raw('PUT', '/api/settings', { body: { ftp: 200 }, headers: { 'content-type': 'application/json' } })).status, 403);
  assert.equal((await raw('PUT', '/api/settings', { body: { ftp: 200 }, headers: { 'x-ridelab': '1', origin: 'http://evil.example.com' } })).status, 403);
});

test('settings: defaults, update, validation, persistence on disk', async () => {
  let s = (await call('GET', '/api/settings')).json();
  assert.equal(s.ftp, 150); assert.equal(s.maxHr, 179);
  s = (await call('PUT', '/api/settings', { ftp: 210, weightKg: 82.5, ftpTested: true, ftpDate: '2026-11-05' })).json();
  assert.equal(s.ftp, 210);
  assert.equal(JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')).weightKg, 82.5);
  assert.equal((await call('PUT', '/api/settings', { ftp: 5 })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { ftp: 'abc' })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { weightKg: null })).status, 200);
});

test('journal: start, append, torn last line survives, delete', async () => {
  assert.equal((await call('GET', '/api/journal')).json().exists, false);
  assert.equal((await call('POST', '/api/journal/append', { items: [{ t: 1 }] })).status, 409); // no ride in progress
  assert.equal((await call('POST', '/api/journal/start', { header: { id: 'bad id!' } })).status, 400);
  await call('POST', '/api/journal/start', { header: { id: 'r1', name: 'Test', ftp: 200 } });
  await call('POST', '/api/journal/append', { items: [{ t: 1, p: 100 }, { t: 2, p: 110 }] });
  await call('POST', '/api/journal/append', { items: [{ ev: 'cooldown', t: 2 }, { t: 3, p: 90 }] });
  fs.appendFileSync(path.join(DATA, 'journal', 'current.jsonl'), '{"t":4,"p":9'); // simulate a crash mid-write
  const j = (await call('GET', '/api/journal')).json();
  assert.equal(j.exists, true); assert.equal(j.header.id, 'r1');
  assert.equal(j.items.length, 4); assert.deepEqual(j.items[2], { ev: 'cooldown', t: 2 });
  await call('DELETE', '/api/journal');
  assert.equal((await call('GET', '/api/journal')).json().exists, false);
});

test('rides: save, list (metadata only), fetch, id validation', async () => {
  const mk = (id, startedAt) => ({ id, name: 'R', startedAt, summary: { avgPower: 150 }, samples: [{ t: 1, p: 150 }] });
  assert.equal((await call('POST', '/api/rides', mk('../evil', 'a'))).status, 400);
  assert.equal((await call('POST', '/api/rides', mk('ride-a', '2026-11-01T10:00:00Z'))).status, 200);
  assert.equal((await call('POST', '/api/rides', mk('ride-b', '2026-11-03T10:00:00Z'))).status, 200);
  const list = (await call('GET', '/api/rides')).json();
  assert.deepEqual(list.map((r) => r.id), ['ride-b', 'ride-a']); // newest first
  assert.equal(list[0].samples, undefined);
  assert.equal((await call('GET', '/api/rides/ride-a')).json().samples.length, 1);
  assert.equal((await call('GET', '/api/rides/missing')).status, 404);
  assert.equal((await call('GET', '/api/rides/..%2Fsettings')).status, 400);
});
