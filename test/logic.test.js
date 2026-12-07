import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIndoorBikeData, cmd } from '../public/js/ftms.js';
import { parseHeartRate } from '../public/js/hrm.js';
import { bestAvg, normalizedPower, tss, summarize, rampFtp, rampFailed, powerZone, buildRide, fmtTime } from '../public/js/metrics.js';
import { LIBRARY, rampTestWorkout, flatten, targetAt, withCooldown, totalSeconds } from '../public/js/workouts.js';

const dv = (bytes) => new DataView(Uint8Array.from(bytes).buffer);

test('FTMS indoor bike data: speed + cadence + power', () => {
  // flags 0x0044 = cadence(bit2) + power(bit6); bit0=0 so speed present
  const b = [0x44, 0x00, ...[3000 & 255, 3000 >> 8], ...[180, 0], ...[250, 0]];
  assert.deepEqual(parseIndoorBikeData(dv(b)), { speed: 30, cadence: 90, power: 250 });
});
test('FTMS: negative power and skipped fields, truncated packet is safe', () => {
  const full = [0x04 | 0x40 | 0x20, 0x00, 0, 0, 100, 0, 7, 0, 0xf6, 0xff]; // speed, cadence, resistance, power=-10
  assert.equal(parseIndoorBikeData(dv(full)).power, -10);
  assert.doesNotThrow(() => parseIndoorBikeData(dv([0x44, 0x00, 1])));
  assert.deepEqual(parseIndoorBikeData(dv([])), {});
});
test('FTMS: heart rate field inside bike data (bit 9)', () => {
  const b = [0x00, 0x02, 0, 0, 142]; // flags 0x0200: speed then HR
  assert.equal(parseIndoorBikeData(dv(b)).hr, 142);
});
test('FTMS commands encode little-endian', () => {
  assert.deepEqual(cmd.setPower(250), [0x05, 250, 0]);
  assert.deepEqual(cmd.setPower(300), [0x05, 0x2c, 0x01]);
  assert.deepEqual(cmd.setSim(-2.5), [0x11, 0, 0, 0x06, 0xff, 40, 51]); // -250 = 0xFF06
  assert.deepEqual(cmd.setSim(6), [0x11, 0, 0, 0x58, 0x02, 40, 51]);   // 600 = 0x0258
});
test('Heart rate parsing: 8-bit and 16-bit', () => {
  assert.equal(parseHeartRate(dv([0x00, 150])), 150);
  assert.equal(parseHeartRate(dv([0x01, 0x2c, 0x01])), 300);
  assert.equal(parseHeartRate(dv([0])), null);
});

test('bestAvg / NP / TSS', () => {
  assert.equal(bestAvg([1, 2, 3], 5), null);
  assert.equal(bestAvg([1, 1, 9, 9, 1], 2), 9);
  const flat = Array(3600).fill(200);
  assert.ok(Math.abs(normalizedPower(flat) - 200) < 1e-9);
  assert.ok(Math.abs(tss(3600, 200, 200) - 100) < 1e-9); // 1 h at FTP = 100 TSS
  assert.ok(normalizedPower([...Array(300).fill(100), ...Array(300).fill(300)]) > 200); // variability raises NP
});
test('powerZone boundaries', () => {
  assert.equal(powerZone(100, 200), 1); assert.equal(powerZone(130, 200), 2);
  assert.equal(powerZone(190, 200), 4); assert.equal(powerZone(260, 200), 6); assert.equal(powerZone(400, 200), 7);
});
test('summarize', () => {
  const samples = Array.from({ length: 120 }, (_, i) => ({ t: i + 1, p: 150, h: 120, c: 85 }));
  const s = summarize(samples, 200);
  assert.equal(s.durationSec, 120); assert.equal(s.avgPower, 150); assert.equal(s.avgHr, 120);
  assert.equal(s.best.min1, 150); assert.equal(s.best.min20, null); assert.equal(s.kJ, 18);
});

test('ramp FTP = 75% of best minute, ignores cooldown', () => {
  const samples = [];
  for (let t = 1; t <= 600; t++) samples.push({ t, p: 100 + Math.floor((t - 1) / 60) * 20 });
  // minutes 0..9 -> 100..280 W
  assert.deepEqual(rampFtp(samples), { best1min: 280, ftp: 210 });
  const withCool = [...samples, ...Array.from({ length: 120 }, (_, i) => ({ t: 601 + i, p: 50 }))];
  assert.equal(rampFtp(withCool, 600).ftp, 210);
  assert.equal(rampFtp(samples.slice(0, 30)), null);
});
test('rampFailed detects falling off the target only after the minimum time', () => {
  const mk = (t0, p, tg) => Array.from({ length: 15 }, (_, i) => ({ t: t0 + i, p, tg }));
  assert.equal(rampFailed(mk(100, 50, 200)), false);       // too early
  assert.equal(rampFailed(mk(400, 200, 200)), false);       // on target
  assert.equal(rampFailed(mk(400, 100, 200)), true);        // 50% of target
  assert.equal(rampFailed(mk(400, 0, 0)), false);           // no target (e.g. paused)
});
test('buildRide attaches a ramp result and respects cooldownAt', () => {
  const samples = [];
  for (let t = 1; t <= 300; t++) samples.push({ t, p: 100 + Math.floor((t - 1) / 60) * 20, tg: 0 });
  for (let t = 301; t <= 400; t++) samples.push({ t, p: 400, tg: 0 }); // junk after cooldown start must be ignored
  const r = buildRide({ id: 'x', name: 'Ramp', workoutId: 'ramp-test', startedAt: 'now', ftp: 150 }, samples, 300);
  assert.equal(r.result.best1minW, 180); assert.equal(r.result.ftpEstimate, 135); // 0.75 * 180
});

test('workout flattening and targets', () => {
  const def = LIBRARY.find((w) => w.id === 'tempo-30');
  assert.equal(totalSeconds(def), 30 * 60);
  const { segments, total } = flatten(def, 200);
  assert.equal(total, 1800);
  assert.equal(segments.length, 1 + 6 + 1);
  assert.equal(targetAt(segments, 0), 100);              // 50% of 200
  assert.equal(Math.round(targetAt(segments, 6 * 60 + 10)), 160); // first tempo block 80%
  assert.equal(targetAt(segments, 1800), null);
});
test('every library workout has a sensible duration', () => {
  for (const w of LIBRARY) { const m = totalSeconds(w) / 60; assert.ok(m >= 15 && m <= 60, `${w.id} ${m}`); }
  assert.equal(totalSeconds(LIBRARY.find((w) => w.id === 'reintro-15')), 15 * 60);
});
test('ramp test workout steps', () => {
  const def = rampTestWorkout(80, 20, 10);
  const { segments } = flatten(def, 999);
  assert.equal(segments[0].p0, 60);                // warm-up
  assert.equal(targetAt(segments, 180 + 5), 80);   // step 1
  assert.equal(targetAt(segments, 180 + 125), 120); // step 3
});
test('withCooldown truncates a ramp segment and appends cooldown', () => {
  const { segments } = flatten({ mode: 'watts', steps: [{ d: 100, a: 100, b: 200 }, { d: 100, a: 200 }] }, 0);
  const cut = withCooldown(segments, 50, 50, 180);
  assert.equal(cut.total, 230); assert.equal(cut.segments.length, 2);
  assert.equal(cut.segments[0].p1, 150); assert.equal(targetAt(cut.segments, 60), 50);
});
test('fmtTime', () => {
  assert.equal(fmtTime(65), '1:05'); assert.equal(fmtTime(3725), '1:02:05'); assert.equal(fmtTime(0), '0:00');
});
