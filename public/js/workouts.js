// Workout definitions. Steps are { d: seconds, a: start, b?: end (for ramps), label? } or { rep: n, steps: [...] }.
// mode 'ftp': a/b are fractions of FTP. mode 'watts': a/b are absolute watts.
const min = (m) => m * 60;

export const LIBRARY = [
  {
    id: 'reintro-15', name: 'Reintroduction 15', mode: 'ftp', level: 'Starter',
    description: 'Gentle 15-minute ride with a few short surges. A good first spin after a long break.',
    steps: [
      { d: min(3), a: 0.50, b: 0.65, label: 'Warm-up' },
      { d: min(2), a: 0.75, label: 'Steady' },
      { d: min(1), a: 0.55, label: 'Easy' },
      { d: min(2), a: 0.85, label: 'Tempo' },
      { d: min(1), a: 0.55, label: 'Easy' },
      { d: min(2), a: 0.90, label: 'Tempo+' },
      { d: min(1), a: 0.55, label: 'Easy' },
      { d: min(3), a: 0.55, b: 0.40, label: 'Cool-down' },
    ],
  },
  {
    id: 'endurance-30', name: 'Endurance 30', mode: 'ftp', level: 'Base',
    description: 'Steady aerobic ride at a conversational effort.',
    steps: [
      { d: min(5), a: 0.45, b: 0.60, label: 'Warm-up' },
      { d: min(20), a: 0.65, label: 'Endurance' },
      { d: min(5), a: 0.60, b: 0.45, label: 'Cool-down' },
    ],
  },
  {
    id: 'tempo-30', name: 'Tempo Blocks 30', mode: 'ftp', level: 'Base',
    description: 'Three 5-minute tempo blocks with short recoveries.',
    steps: [
      { d: min(6), a: 0.50, b: 0.65, label: 'Warm-up' },
      { rep: 3, steps: [{ d: min(5), a: 0.80, label: 'Tempo' }, { d: min(2), a: 0.55, label: 'Recover' }] },
      { d: min(3), a: 0.55, b: 0.40, label: 'Cool-down' },
    ],
  },
  {
    id: 'sweetspot-40', name: 'Sweet Spot 2x10', mode: 'ftp', level: 'Build',
    description: 'Two 10-minute sweet-spot efforts. Use after you have a tested FTP.',
    steps: [
      { d: min(8), a: 0.50, b: 0.70, label: 'Warm-up' },
      { rep: 2, steps: [{ d: min(10), a: 0.88, label: 'Sweet spot' }, { d: min(4), a: 0.55, label: 'Recover' }] },
      { d: min(4), a: 0.55, b: 0.40, label: 'Cool-down' },
    ],
  },
];

// Ramp test in absolute watts: warm-up, then +stepW every minute until you cannot continue.
export function rampTestWorkout(startW = 80, stepW = 20, steps = 40) {
  const warm = Math.max(40, startW - 20);
  const list = [{ d: min(3), a: warm, label: 'Warm-up' }];
  for (let i = 0; i < steps; i++) list.push({ d: 60, a: startW + i * stepW, label: `Step ${i + 1}` });
  return {
    id: 'ramp-test', name: 'Ramp Test (FTP)', mode: 'watts', level: 'Test',
    description: `Starts at ${startW} W and rises ${stepW} W every minute until you cannot hold the target. FTP = 75% of your best 1-minute power.`,
    steps: list,
  };
}

export function expand(steps) {
  const out = [];
  for (const s of steps) {
    if (s.rep) for (let i = 0; i < s.rep; i++) out.push(...expand(s.steps));
    else out.push(s);
  }
  return out;
}

// -> { segments: [{start,end,p0,p1,label}] in seconds and watts, total }
export function flatten(def, ftp) {
  const k = def.mode === 'watts' ? 1 : ftp;
  let t = 0; const segments = [];
  for (const s of expand(def.steps)) {
    segments.push({ start: t, end: t + s.d, p0: s.a * k, p1: (s.b ?? s.a) * k, label: s.label || '' });
    t += s.d;
  }
  return { segments, total: t };
}

export function segmentIndexAt(segments, t) {
  return segments.findIndex((s) => t >= s.start && t < s.end);
}

export function targetAt(segments, t) {
  const i = segmentIndexAt(segments, t);
  if (i < 0) return null;
  const s = segments[i];
  return s.p0 + (s.p1 - s.p0) * ((t - s.start) / (s.end - s.start));
}

// Cut the workout at `atSec` and append an easy cooldown.
export function withCooldown(segments, atSec, watts, dur = 180) {
  const out = [];
  for (const s of segments) {
    if (s.start >= atSec) break;
    if (s.end > atSec) {
      const p1 = s.p0 + (s.p1 - s.p0) * ((atSec - s.start) / (s.end - s.start));
      out.push({ ...s, end: atSec, p1 });
    } else out.push(s);
  }
  out.push({ start: atSec, end: atSec + dur, p0: watts, p1: watts, label: 'Cooldown' });
  return { segments: out, total: atSec + dur };
}

export function totalSeconds(def) {
  return expand(def.steps).reduce((a, s) => a + s.d, 0);
}
