// RideLab UI controller.
import { api } from './api.js';
import { Trainer, DemoTrainer, rememberTrainer, restoreTrainer } from './ftms.js';
import { HeartRateMonitor, DemoHrm } from './hrm.js';
import { LIBRARY, rampTestWorkout, flatten, targetAt, segmentIndexAt, withCooldown, totalSeconds } from './workouts.js';
import { buildRide, rampFailed, powerZone, ZONE_COLORS, fmtTime } from './metrics.js';
import { drawProfile } from './graph.js';

const $ = (s) => document.querySelector(s);
const FRESH_MS = 4000;
let lastTrainer = null;
const S = { settings: null, trainer: null, hrm: null, live: {}, ride: null, pending: null, unsaved: null, worker: null, timer: null, wake: null };

/* ---------- small helpers ---------- */
const setText = (sel, txt) => { const el = $(sel); if (el) el.textContent = txt; };
const openDlg = (d) => (d.showModal ? d.showModal() : d.setAttribute('open', ''));
const closeDlg = (d) => (d.close ? d.close() : d.removeAttribute('open'));
const demo = () => !!$('#demo').checked;
const fresh = (k) => { const x = S.live[k]; return x && performance.now() - x.t < FRESH_MS ? x.v : null; };
const liveHr = () => fresh('hr') ?? fresh('hrT');
const newId = () => `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6)}`;
const num = (x, d = '--') => (x == null ? d : Math.round(x));

function show(view) {
  for (const v of ['home', 'ride', 'summary']) $(`#view-${v}`).hidden = v !== view;
}

function explain(err) {
  const m = (err && err.message) || String(err);
  if (/not allowed to access|not permitted to access|optionalServices/i.test(m)) return 'Click Connect trainer and select the device again so Chrome grants access to the new trainer services.';
  if (/No Services matching|no services/i.test(m)) return 'The selected device did not expose the required Bluetooth service. Select the correct device and try again.';
  if (/adapter|powered|unavailable/i.test(m)) return 'Bluetooth looks switched off or unavailable. Turn Bluetooth on, and check System Settings > Privacy & Security > Bluetooth allows Google Chrome.';
  if (/GATT|NetworkError|disconnect|timed out/i.test(m)) return `${m} Wake the device, close other cycling apps and try again.`;
  return m;
}

/* ---------- devices ---------- */
function paintDevice(kind, dev) {
  const st = dev ? dev.state : 'disconnected';
  const label = kind === 'trainer' ? 'Trainer' : 'HR';
  $(`#${kind}Dot`).className = `dot ${st}`;
  const names = { disconnected: 'not connected', connecting: 'connecting…', connected: dev?.name || 'connected', reconnecting: 'connection lost, reconnecting…', error: 'error' };
  setText(`#${kind}Text`, `${label}: ${names[st] || st}`);
  const busy = ['connected', 'connecting', 'reconnecting'].includes(st);
  if (kind === 'trainer') {
    $('#btnReconnect').hidden = busy || demo() || !lastTrainer;
    setText('#btnReconnect', 'Reconnect ' + (lastTrainer?.name || 'last trainer'));
    const canSetPower = st === 'connected' && dev.protocol !== 'power';
    const canSetGrade = canSetPower && dev.protocol !== 'fec';
    $('#btnErg').disabled = $('#ergW').disabled = !canSetPower;
    $('#btnGrade').disabled = $('#gradeR').disabled = !canSetGrade;
    $('#ergW').min = dev?.protocol === 'fec' ? '50' : '0';
  }
  setText(`#btn${kind === 'trainer' ? 'Trainer' : 'Hrm'}`, busy ? 'Disconnect' : kind === 'trainer' ? 'Connect trainer' : 'Connect HR strap');
}

function wireTrainer(tr) {
  tr.on('controlError', message => {
    if (S.trainer !== tr) return;
    paintDevice('trainer', tr);
    setText('#trainerMsg', message);
    pauseRide(false, 'Resistance control failed. Stop pedalling if resistance feels wrong. Resume only for manual targets.');
  });
  tr.on('selected', device => {
    lastTrainer = device;
    rememberTrainer(device);
  });
  tr.on('data', (d) => {
    const t = performance.now();
    for (const k of ['power', 'cadence', 'speed']) if (d[k] != null) S.live[k] = { v: d[k], t };
    if (d.hr != null) S.live.hrT = { v: d.hr, t };
  });
  tr.on('state', (st, detail) => {
    if (S.trainer !== tr) return;
    paintDevice('trainer', tr);
    setText('#trainerMsg', st === 'error' ? explain({ message: detail }) + ' Try Reconnect, or use Connect trainer to choose a device.' : detail || '');
    if (st !== 'connected') {
      for (const key of ['power', 'cadence', 'speed', 'hrT']) delete S.live[key];
    }
    const r = S.ride;
    if (r && !r.finished) {
      if (st === 'reconnecting' && r.running) pauseRide(true, 'Trainer connection lost. Workout paused; reconnecting…');
      if (['disconnected', 'error'].includes(st)) {
        if (r.running) pauseRide(true);
        if (r.autoPaused) r.pauseReason = 'Trainer disconnected. Reconnect to resume.';
      }
      if (st === 'connected' && r.autoPaused) r.pauseReason = 'Trainer reconnected. Press Resume when you are ready.';
    }
  });
}

function wireHrm(h) {
  h.on('data', (d) => { S.live.hr = { v: d.hr, t: performance.now() }; });
  h.on('state', (state, detail) => {
    paintDevice('hrm', h);
    setText('#hrmMsg', state === 'error' ? explain({ message: detail }) : detail || '');
  });
}

const isBusy = (d) => d && ['connected', 'connecting', 'reconnecting'].includes(d.state);

async function toggleTrainer(device = null) {
  if (isBusy(S.trainer)) { S.trainer.disconnect(); return; }
  setText('#trainerMsg', '');
  if (!demo() && !navigator.bluetooth) { setText('#trainerMsg', 'This browser has no Web Bluetooth. Open RideLab in Google Chrome.'); return; }
  S.trainer?.disconnect();
  const trainer = S.trainer = demo() ? new DemoTrainer() : new Trainer();
  wireTrainer(trainer);
  try { await trainer.connect({ acceptAll: $('#acceptAll').checked, device }); }
  catch (err) {
    if (trainer !== S.trainer) return;
    setText('#trainerMsg', err.name === 'NotFoundError' ? 'No trainer selected. Keep the Chrome picker open until you choose your trainer.' : explain(err));
    paintDevice('trainer', trainer);
  }
}

async function toggleHrm() {
  if (isBusy(S.hrm)) { S.hrm.disconnect(); return; }
  setText('#hrmMsg', '');
  if (!demo() && !navigator.bluetooth) { setText('#hrmMsg', 'This browser has no Web Bluetooth. Open RideLab in Google Chrome.'); return; }
  S.hrm = demo() ? new DemoHrm() : new HeartRateMonitor();
  wireHrm(S.hrm);
  try { await S.hrm.connect(); }
  catch (err) { if (err?.name !== 'NotFoundError') setText('#hrmMsg', explain(err)); paintDevice('hrm', S.hrm); }
}

/* ---------- home ---------- */
function renderFtp() {
  const s = S.settings; if (!s) return;
  const tested = s.ftpTested ? `(tested ${s.ftpDate || ''})` : '(placeholder, not tested yet: do the Ramp Test first)';
  setText('#ftpLine', `FTP ${s.ftp} W ${tested}` + (s.weightKg ? `  ·  ${s.weightKg} kg` : ''));
}

function renderLibrary() {
  const host = $('#library'); host.innerHTML = '';
  const ftp = S.settings?.ftp || 150;
  const ramp = rampTestWorkout(S.settings?.rampStart ?? 80, S.settings?.rampStep ?? 20);
  const defs = [ramp, ...LIBRARY];
  for (const def of defs) {
    const card = document.createElement('div'); card.className = 'card';
    const isRamp = def.id === 'ramp-test';
    const dur = isRamp ? '~18 min' : fmtTime(totalSeconds(def));
    card.innerHTML = `<b></b><span class="meta"></span><canvas></canvas><p></p><div class="opts"></div>`;
    card.querySelector('b').textContent = def.name;
    card.querySelector('.meta').textContent = `${def.level} · ${dur}`;
    card.querySelector('p').textContent = def.description;
    const opts = card.querySelector('.opts');
    if (isRamp) {
      opts.innerHTML = `Start <input type="number" id="rampStart" min="30" max="300" step="5"> W &nbsp; Step <input type="number" id="rampStep" min="5" max="50" step="5"> W/min`;
      opts.querySelector('#rampStart').value = S.settings?.rampStart ?? 80;
      opts.querySelector('#rampStep').value = S.settings?.rampStep ?? 20;
    }
    const btn = document.createElement('button'); btn.textContent = 'Start';
    btn.onclick = () => startRide(isRamp ? readRampDef() : def);
    card.appendChild(btn);
    host.appendChild(card);
    const thumb = isRamp ? rampTestWorkout(ramp.steps[1].a, ramp.steps[2].a - ramp.steps[1].a, 14) : def;
    const f = flatten(thumb, ftp);
    drawProfile(card.querySelector('canvas'), { segments: f.segments, total: f.total, ftp });
  }
}

function readRampDef() {
  const start = Number($('#rampStart').value) || 80, step = Number($('#rampStep').value) || 20;
  api.putSettings({ rampStart: start, rampStep: step }).then((s) => { S.settings = s; }).catch(() => {});
  return rampTestWorkout(start, step);
}

function paintLive() {
  setText('#lPower', num(fresh('power'))); setText('#lCad', num(fresh('cadence')));
  setText('#lHr', num(liveHr())); const sp = fresh('speed'); setText('#lSpeed', sp == null ? '--' : sp.toFixed(1));
}

/* ---------- ride ---------- */
async function startRide(def) {
  if (S.ride) return;
  if (S.pending) return setText('#homeMsg', 'Save or discard the unfinished ride above first.');
  if (!S.trainer || S.trainer.state !== 'connected') return setText('#homeMsg', 'Connect your trainer first (or tick Demo mode).');
  setText('#homeMsg', '');
  const ftp = S.settings.ftp;
  const { segments, total } = flatten(def, ftp);
  const r = {
    id: newId(), def, name: def.name, ftp, segments, total, startedAt: new Date().toISOString(),
    samples: [], unsent: [], sampleSec: 0, activeMs: 0, last: performance.now(), running: true, autoPaused: false, pauseReason: '',
    cooldownAt: null, lastTarget: null, lastSendAt: 0, saveOk: true, flushing: false, finished: false,
  };
  S.ride = r;
  try {
    await api.journalStart({ id: r.id, name: r.name, workoutId: def.id, ftp, startedAt: r.startedAt, mode: def.mode, weightKg: S.settings.weightKg });
  } catch { r.saveOk = false; }
  r.last = performance.now();
  show('ride'); requestWake(); startClock(); renderRide();
}

function startClock() {
  stopClock();
  try { // a worker keeps ticking even if Chrome throttles a background tab
    const url = URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),250)'], { type: 'text/javascript' }));
    S.worker = new Worker(url); S.worker.onmessage = tick;
  } catch { S.timer = setInterval(tick, 250); }
}
function stopClock() { if (S.worker) S.worker.terminate(); S.worker = null; clearInterval(S.timer); S.timer = null; }

function tick() {
  const r = S.ride; if (!r || r.finished) return;
  const now = performance.now(); const dt = now - r.last; r.last = now;
  if (r.running) {
    r.activeMs += dt;
    const whole = Math.floor(r.activeMs / 1000);
    while (r.sampleSec < whole && !r.finished) { r.sampleSec++; recordSample(r); }
    if (!r.finished) controlTarget(r, now);
  }
  renderRide();
}

function recordSample(r) {
  const t = r.sampleSec;
  const tg = targetAt(r.segments, t - 0.5);
  const s = { t, p: num(fresh('power'), null), c: num(fresh('cadence'), null), h: num(liveHr(), null), s: fresh('speed') == null ? null : Math.round(fresh('speed') * 10) / 10, tg: tg == null ? null : Math.round(tg) };
  r.samples.push(s); r.unsent.push(s);
  if (r.unsent.length >= 3) flushJournal(r);
  if (r.def.id === 'ramp-test' && r.cooldownAt == null && rampFailed(r.samples)) startCooldown(r);
  if (r.sampleSec >= r.total) endRide({ save: true });
}

function controlTarget(r, now) {
  const w = targetAt(r.segments, r.activeMs / 1000);
  if (w == null) return;
  const rw = Math.round(w);
  if (rw !== r.lastTarget && now - r.lastSendAt >= 900) {
    r.lastTarget = rw; r.lastSendAt = now;
    Promise.resolve(S.trainer?.setTargetPower(rw)).catch(() => {});
  }
}

async function flushJournal(r) {
  if (r.flushing || !r.unsent.length) return;
  r.flushing = true;
  const batch = r.unsent.splice(0);
  try { await api.journalAppend(batch); r.saveOk = true; }
  catch { r.unsent.unshift(...batch); r.saveOk = false; }
  finally { r.flushing = false; }
}

function pauseRide(auto = false, reason = '') {
  const r = S.ride; if (!r || r.finished || !r.running) return;
  r.running = false; r.autoPaused = auto; r.pauseReason = reason;
  flushJournal(r); r.lastTarget = null;
  Promise.resolve(S.trainer?.setTargetPower(40)).catch(() => {});
}
function resumeRide() {
  const r = S.ride; if (!r || r.finished || r.running) return;
  if (S.trainer?.state !== 'connected') { r.pauseReason = 'Trainer is not connected yet.'; return; }
  r.running = true; r.autoPaused = false; r.pauseReason = ''; r.last = performance.now();
}

function startCooldown(r) {
  if (!r || r.finished || r.cooldownAt != null) return;
  const watts = r.def.mode === 'watts' ? 50 : Math.round(0.45 * r.ftp);
  const cut = withCooldown(r.segments, r.sampleSec, watts, 180);
  r.segments = cut.segments; r.total = cut.total; r.cooldownAt = r.sampleSec;
  r.unsent.push({ ev: 'cooldown', t: r.sampleSec });
}

async function endRide({ save }) {
  const r = S.ride; if (!r || r.finished) return;
  r.finished = true; stopClock(); releaseWake();
  Promise.resolve(S.trainer?.setTargetPower(40)).catch(() => {});
  if (!save || r.samples.length === 0) {
    try { await api.journalDelete(); } catch { /* ignore */ }
    S.ride = null; show('home'); return;
  }
  await flushJournal(r);
  const header = { id: r.id, name: r.name, workoutId: r.def.id, startedAt: r.startedAt, ftp: r.ftp, weightKg: S.settings.weightKg };
  const ride = buildRide(header, r.samples, r.cooldownAt);
  S.ride = null;
  await showSummary(ride);
}

/* ---------- ride rendering ---------- */
function segText(seg, r) {
  const a = Math.round(seg.p0), b = Math.round(seg.p1);
  const pct = r.def.mode === 'ftp' ? ` (${Math.round((100 * seg.p0) / r.ftp)}${a !== b ? `→${Math.round((100 * seg.p1) / r.ftp)}` : ''}% FTP)` : '';
  return `${seg.label || 'Interval'}: ${a === b ? `${a} W` : `${a}→${b} W`}${pct}`;
}

function renderRide() {
  const r = S.ride; if (!r) return;
  const t = Math.min(r.activeMs / 1000, r.total - 0.001);
  const p = fresh('power'), tw = targetAt(r.segments, t);
  setText('#rPower', num(p)); setText('#rTarget', tw == null ? '--' : Math.round(tw));
  setText('#rDiff', p != null && tw != null ? `(${p - tw >= 0 ? '+' : ''}${Math.round(p - tw)})` : '');
  setText('#rCad', num(fresh('cadence'))); const hr = liveHr(); setText('#rHr', num(hr));
  const maxHr = S.settings.maxHr;
  setText('#rHrZone', hr ? `${Math.round((100 * hr) / maxHr)}% of max` : '');
  const sp = fresh('speed'); setText('#rSpeed', sp == null ? '--' : sp.toFixed(1));
  const i = segmentIndexAt(r.segments, t);
  if (i >= 0) {
    const seg = r.segments[i];
    setText('#rSeg', segText(seg, r)); setText('#rSegLeft', fmtTime(seg.end - t));
    const nx = r.segments[i + 1];
    setText('#rNext', nx ? `Next: ${segText(nx, r)} for ${fmtTime(nx.end - nx.start)}` : 'Last interval');
  }
  setText('#rElapsed', fmtTime(t)); setText('#rRemain', `/ ${fmtTime(r.total)}`);
  $('#rPower').style.color = p != null ? ZONE_COLORS[powerZone(p, r.ftp) - 1] : '';
  const b = $('#rBanner'); const msgs = [];
  if (!r.running) msgs.push(r.pauseReason || 'Paused');
  if (!r.saveOk) msgs.push('Warning: cannot write to the data folder. Is the RideLab window closed? Keep it open.');
  b.hidden = !msgs.length; b.textContent = msgs.join('  ·  ');
  setText('#btnPause', r.running ? 'Pause' : 'Resume');
  $('#btnCooldown').disabled = r.cooldownAt != null;
  setText('#rSave', r.saveOk ? 'Recording to your data folder every few seconds.' : '');
  drawProfile($('#rGraph'), { segments: r.segments, total: r.total, ftp: r.ftp, samples: r.samples, t });
}

/* ---------- summary ---------- */
async function showSummary(ride) {
  S.unsaved = ride; show('summary');
  setText('#sName', `${ride.name} complete`);
  const sm = ride.summary;
  const stat = (v, l) => `<div><b>${v ?? '--'}</b><span>${l}</span></div>`;
  $('#sStats').innerHTML = [
    stat(fmtTime(sm.durationSec), 'duration'), stat(sm.avgPower, 'avg power (W)'), stat(sm.normalizedPower, 'normalized power (W)'),
    stat(sm.intensityFactor, 'intensity factor'), stat(sm.tss, 'TSS'), stat(sm.kJ, 'kJ'),
    stat(sm.avgHr, 'avg HR'), stat(sm.maxHr, 'max HR'), stat(sm.maxPower, 'max power (W)'),
    stat(sm.best.s5, 'best 5 s (W)'), stat(sm.best.min1, 'best 1 min (W)'), stat(sm.best.min5, 'best 5 min (W)'),
  ].join('');
  const box = $('#sResult');
  if (ride.result?.type === 'ramp') {
    box.hidden = false;
    box.innerHTML = `<div>Best 1-minute power <b>${ride.result.best1minW} W</b></div><div>Estimated FTP <b>${ride.result.ftpEstimate} W</b></div>`;
    const btn = document.createElement('button'); btn.textContent = `Use ${ride.result.ftpEstimate} W as my FTP`;
    btn.onclick = async () => {
      try {
        S.settings = await api.putSettings({ ftp: ride.result.ftpEstimate, ftpTested: true, ftpDate: new Date().toISOString().slice(0, 10) });
        btn.disabled = true; btn.textContent = 'FTP updated'; renderFtp(); renderLibrary();
      } catch (e) { setText('#sSave', e.message); }
    };
    box.appendChild(btn);
  } else box.hidden = true;
  await trySave();
}

async function trySave() {
  const ride = S.unsaved; if (!ride) return;
  try {
    await api.saveRide(ride); await api.journalDelete();
    setText('#sSave', `Saved to your data folder (data/rides/${ride.id}.json).`);
    $('#btnSaveRetry').hidden = true; S.unsaved = null;
  } catch (e) {
    setText('#sSave', `Could not save: ${e.message}. Your ride is still safe in the recovery journal.`);
    $('#btnSaveRetry').hidden = false;
  }
}

/* ---------- recovery of an unfinished ride ---------- */
async function checkPending() {
  try {
    const j = await api.journalGet();
    const samples = j.items.filter((i) => i.t != null && i.ev == null);
    if (j.exists && j.header && samples.length) {
      const cd = j.items.find((i) => i.ev === 'cooldown');
      S.pending = { header: j.header, samples, cooldownAt: cd ? cd.t : null };
    } else {
      S.pending = null; if (j.exists) await api.journalDelete().catch(() => {});
    }
  } catch { S.pending = null; }
  const el = $('#pending'); el.hidden = !S.pending;
  if (S.pending) setText('#pendingText', `Unfinished ride found: "${S.pending.header.name}", ${fmtTime(S.pending.samples[S.pending.samples.length - 1].t)} recorded (the app or Chrome closed mid-ride).`);
}

/* ---------- wake lock ---------- */
async function requestWake() { try { if ('wakeLock' in navigator) S.wake = await navigator.wakeLock.request('screen'); } catch { /* ignore */ } }
function releaseWake() { try { S.wake?.release(); } catch { /* ignore */ } S.wake = null; }

/* ---------- settings ---------- */
function openSettings() {
  $('#sFtp').value = S.settings.ftp; $('#sWeight').value = S.settings.weightKg ?? ''; $('#sMaxHr').value = S.settings.maxHr;
  setText('#sErr', ''); openDlg($('#dlgSettings'));
}
async function saveSettings() {
  const patch = { ftp: Number($('#sFtp').value), maxHr: Number($('#sMaxHr').value), weightKg: $('#sWeight').value === '' ? null : Number($('#sWeight').value) };
  if (patch.ftp !== S.settings.ftp) { patch.ftpTested = false; patch.ftpDate = null; }
  try { S.settings = await api.putSettings(patch); closeDlg($('#dlgSettings')); renderFtp(); renderLibrary(); }
  catch (e) { setText('#sErr', e.message); }
}

/* ---------- init ---------- */
async function init() {
  $('#btnTrainer').onclick = () => toggleTrainer();
  $('#btnReconnect').onclick = () => toggleTrainer(lastTrainer);
  restoreTrainer().then(device => {
    lastTrainer ??= device;
    paintDevice('trainer', S.trainer);
  });
  $('#btnHrm').onclick = toggleHrm;
  $('#btnSettings').onclick = () => S.settings && openSettings();
  $('#setCancel').onclick = () => closeDlg($('#dlgSettings'));
  $('#setSave').onclick = saveSettings;
  $('#demo').onchange = () => {
    S.trainer?.disconnect();
    S.hrm?.disconnect();
    setText('#trainerMsg', '');
    setText('#hrmMsg', '');
    paintDevice('trainer', S.trainer);
  };
  $('#btnErg').onclick = () => {
    const input = $('#ergW');
    if (input.reportValidity()) S.trainer?.setTargetPower(Number(input.value));
  };
  $('#btnGrade').onclick = () => S.trainer?.setGrade(Number($('#gradeR').value) || 0);
  $('#gradeR').oninput = () => setText('#gradeV', `${$('#gradeR').value}%`);
  $('#btnPause').onclick = () => (S.ride?.running ? pauseRide() : resumeRide());
  $('#btnCooldown').onclick = () => startCooldown(S.ride);
  $('#btnEnd').onclick = () => openDlg($('#dlgEnd'));
  $('#endKeep').onclick = () => closeDlg($('#dlgEnd'));
  $('#endSave').onclick = () => { closeDlg($('#dlgEnd')); endRide({ save: true }); };
  $('#endDiscard').onclick = () => { closeDlg($('#dlgEnd')); endRide({ save: false }); };
  $('#btnHome').onclick = () => { show('home'); checkPending(); };
  $('#btnSaveRetry').onclick = trySave;
  $('#pendingSave').onclick = async () => {
    const p = S.pending; if (!p) return;
    S.unsaved = buildRide(p.header, p.samples, p.cooldownAt); S.pending = null; $('#pending').hidden = true;
    await showSummary(S.unsaved);
  };
  $('#pendingDiscard').onclick = async () => { await api.journalDelete().catch(() => {}); S.pending = null; $('#pending').hidden = true; };
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && S.ride && !$('#dlgEnd').open && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); S.ride.running ? pauseRide() : resumeRide(); }
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.ride && !S.ride.finished) requestWake(); });
  window.addEventListener('beforeunload', (e) => { if (S.ride && !S.ride.finished) { e.preventDefault(); e.returnValue = ''; } });
  if (!navigator.bluetooth) setText('#trainerMsg', 'Web Bluetooth is not available in this browser. Use Google Chrome for real devices, or tick Demo mode to try the app.');

  try { S.settings = await api.getSettings(); }
  catch (e) { setText('#homeMsg', `Cannot reach the RideLab server (${e.message}). Start it with "Start RideLab.command".`); S.settings = { ftp: 150, ftpTested: false, ftpDate: null, weightKg: null, maxHr: 179, rampStart: 80, rampStep: 20 }; }
  renderFtp(); renderLibrary(); paintDevice('trainer', S.trainer); paintDevice('hrm', S.hrm);
  await checkPending();
  setInterval(() => {
    paintLive();
    if (S.hrm && S.hrm.powerHint !== undefined) S.hrm.powerHint = fresh('power') || 0;
  }, 500);
}

init();
