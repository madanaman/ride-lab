// Pure training-metric helpers (no browser APIs, fully unit-tested).
export const ZONE_COLORS = ['#7d8794', '#3aa0ff', '#36c275', '#e8c53a', '#f0902d', '#e5484d', '#b44bd6'];
export const ZONE_NAMES = ['Recovery', 'Endurance', 'Tempo', 'Threshold', 'VO2max', 'Anaerobic', 'Neuromuscular'];

export const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

// Coggan power zones, 1..7
export function powerZone(watts, ftp) {
  const r = watts / ftp;
  if (r < 0.55) return 1;
  if (r < 0.75) return 2;
  if (r < 0.90) return 3;
  if (r < 1.05) return 4;
  if (r < 1.20) return 5;
  if (r < 1.50) return 6;
  return 7;
}

// Best average over any window of `w` consecutive 1-second values; null if the data is shorter than the window.
export function bestAvg(values, w) {
  if (values.length < w || w < 1) return null;
  let sum = 0;
  for (let i = 0; i < w; i++) sum += values[i];
  let best = sum;
  for (let i = w; i < values.length; i++) { sum += values[i] - values[i - w]; if (sum > best) best = sum; }
  return best / w;
}

// Normalized Power: 30 s rolling average, 4th-power mean, 4th root.
export function normalizedPower(values) {
  if (values.length < 30) return mean(values);
  let sum = 0; for (let i = 0; i < 30; i++) sum += values[i];
  let acc = Math.pow(sum / 30, 4), n = 1;
  for (let i = 30; i < values.length; i++) { sum += values[i] - values[i - 30]; acc += Math.pow(sum / 30, 4); n++; }
  return Math.pow(acc / n, 0.25);
}

export const intensityFactor = (np, ftp) => (ftp > 0 ? np / ftp : 0);
export const tss = (durationSec, np, ftp) => (ftp > 0 ? (durationSec * np * (np / ftp)) / (ftp * 3600) * 100 : 0);

export function summarize(samples, ftp) {
  const power = samples.map((s) => s.p ?? 0);
  const durationSec = samples.length ? samples[samples.length - 1].t : 0;
  const np = normalizedPower(power);
  const hrs = samples.map((s) => s.h).filter((x) => x > 0);
  const cads = samples.map((s) => s.c).filter((x) => x > 0);
  const round = (x) => (x == null ? null : Math.round(x));
  return {
    durationSec,
    avgPower: round(mean(power)),
    normalizedPower: round(np),
    intensityFactor: Math.round(intensityFactor(np, ftp) * 100) / 100,
    tss: Math.round(tss(durationSec, np, ftp) * 10) / 10,
    kJ: Math.round(power.reduce((a, b) => a + b, 0) / 1000),
    maxPower: power.length ? Math.max(...power) : 0,
    avgHr: round(mean(hrs)) || null,
    maxHr: hrs.length ? Math.max(...hrs) : null,
    avgCadence: round(mean(cads)) || null,
    best: { s5: round(bestAvg(power, 5)), min1: round(bestAvg(power, 60)), min5: round(bestAvg(power, 300)), min20: round(bestAvg(power, 1200)) },
  };
}

// Ramp test: FTP is estimated as 75% of the best 1-minute power (only the test part, not the cooldown).
export function rampFtp(samples, endT = Infinity) {
  const power = samples.filter((s) => s.t <= endT).map((s) => s.p ?? 0);
  const best = bestAvg(power, 60);
  if (best == null) return null;
  return { best1min: Math.round(best), ftp: Math.round(best * 0.75) };
}

// True when the rider has clearly fallen off the ramp (power well below target for ~15 s).
export function rampFailed(samples, { minT = 240, win = 15, ratio = 0.7 } = {}) {
  if (samples.length < win) return false;
  const last = samples.slice(-win);
  if (last[last.length - 1].t < minT) return false;
  const tg = last.map((s) => s.tg ?? 0);
  if (tg.some((x) => x <= 0)) return false;
  return mean(last.map((s) => s.p ?? 0)) < ratio * mean(tg);
}

export function buildRide(h, samples, cooldownAt = null) {
  const summary = summarize(samples, h.ftp);
  const ride = {
    id: h.id, name: h.name, workoutId: h.workoutId, startedAt: h.startedAt,
    durationSec: summary.durationSec, ftpUsed: h.ftp, weightKg: h.weightKg ?? null,
    cooldownAt, summary, samples,
  };
  if (h.workoutId === 'ramp-test') {
    const rf = rampFtp(samples, cooldownAt ?? Infinity);
    if (rf) ride.result = { type: 'ramp', best1minW: rf.best1min, ftpEstimate: rf.ftp };
  }
  return ride;
}

export function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? `${h}:` : '') + `${mm}:${String(s).padStart(2, '0')}`;
}
