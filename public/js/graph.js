// Workout profile + live power trace, drawn on a <canvas>.
import { ZONE_COLORS, powerZone } from './metrics.js';

export function drawProfile(canvas, { segments, total, ftp, samples = [], t = null }) {
  const ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
  if (!ctx || !total) return;
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  const w = canvas.clientWidth || 600, h = canvas.clientHeight || 160;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const peak = Math.max(ftp, ...segments.flatMap((s) => [s.p0, s.p1]), ...samples.map((s) => s.p || 0)) * 1.1;
  const x = (sec) => (sec / total) * w;
  const y = (watts) => h - (watts / peak) * (h - 4);

  for (const s of segments) {
    ctx.beginPath();
    ctx.moveTo(x(s.start), h); ctx.lineTo(x(s.start), y(s.p0));
    ctx.lineTo(x(s.end), y(s.p1)); ctx.lineTo(x(s.end), h); ctx.closePath();
    ctx.fillStyle = ZONE_COLORS[powerZone((s.p0 + s.p1) / 2, ftp) - 1] + 'aa';
    ctx.fill();
  }

  ctx.setLineDash([4, 4]); ctx.strokeStyle = '#ffffff55'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, y(ftp)); ctx.lineTo(w, y(ftp)); ctx.stroke(); ctx.setLineDash([]);

  if (samples.length) {
    ctx.beginPath(); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.6;
    samples.forEach((s, i) => { const px = x(s.t), py = y(s.p || 0); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
    ctx.stroke();
  }
  if (t != null) {
    ctx.strokeStyle = '#ffd60a'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x(t), 0); ctx.lineTo(x(t), h); ctx.stroke();
  }
}
