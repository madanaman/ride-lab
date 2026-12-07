// Thin client for the local RideLab server (all data lives in the ./data folder).
const BASE = globalThis.__RIDELAB_API_BASE || '';

async function req(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'x-ridelab': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
    throw new Error(`${method} ${url}: ${msg}`);
  }
  return res.json();
}

export const api = {
  getSettings: () => req('GET', '/api/settings'),
  putSettings: (patch) => req('PUT', '/api/settings', patch),
  journalGet: () => req('GET', '/api/journal'),
  journalStart: (header) => req('POST', '/api/journal/start', { header }),
  journalAppend: (items) => req('POST', '/api/journal/append', { items }),
  journalDelete: () => req('DELETE', '/api/journal'),
  saveRide: (ride) => req('POST', '/api/rides', ride),
  listRides: () => req('GET', '/api/rides'),
};
