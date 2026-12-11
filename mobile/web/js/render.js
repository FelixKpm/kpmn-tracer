// Tracer-Zeichnung mit Canvas 2D (Portierung von kpmn_tracer/render/{tracer,text}.py).
// Ebenen von hinten nach vorn: Schatten, Glow, Linie, weißer Kern, Kopf-Punkt, Text.
// Koordinaten der Schläge sind Pixel des Originalvideos; `k` skaliert auf die Zielfläche.

import { KIND } from './core.js';

const REFERENCE_SHORT_SIDE = 1080;
const TAIL_CHUNKS = 12;
const FAR = 20000; // Trick für Glow/Schatten: Bild außerhalb zeichnen, nur der Schatten landet sichtbar

function makeCanvas() {
  return typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(8, 8) : document.createElement('canvas');
}
const scratch = { core: makeCanvas(), tint: makeCanvas() };

function sized(c, w, h) {
  if (c.width < w || c.height < h) { c.width = Math.max(w, c.width); c.height = Math.max(h, c.height); }
  return c;
}

function hexRgba(hex, a) {
  let c = (hex || '#ffffff').replace('#', '');
  if (c.length === 3) c = c.split('').map((x) => x + x).join('');
  const n = parseInt(c, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// Was ist von `shot` in Bild `frame` zu sehen? (null = nichts)
export function shotGeometry(shot, frame, fps, style, scalePx) {
  const path = shot.path();
  if (!path || frame < shot.impact_frame) return null;
  const dur = shot.flightFrames(fps);
  const tau = (frame - shot.impact_frame) / dur;
  const after = (frame - shot.impact_frame - dur) / fps;
  let alpha = style.opacity;
  if (after > 0) {
    if (after > style.hold_seconds + style.fade_out_seconds) return null;
    if (after > style.hold_seconds) alpha *= 1 - (after - style.hold_seconds) / Math.max(style.fade_out_seconds, 1e-6);
  }
  if (alpha <= 0) return null;
  const uAt = shot.timingFn(path, dur);
  let uHead = uAt(Math.min(tau, 1));
  let uTail = 0;
  if (style.mode === 'tail') {
    const tailTau = tau - style.tail_seconds * fps / dur;
    if (tailTau >= 1) return null;
    uTail = uAt(Math.max(tailTau, 0));
  }
  if (uHead - uTail < 1e-4) {
    if (tau >= 1) return null;
    uHead = Math.min(1, uTail + 1e-4);
  }
  const count = Math.max(8, Math.floor(500 * (uHead - uTail)));
  const pts = [], widths = [], ramp = [];
  const w0 = style.width * scalePx;
  for (let i = 0; i < count; i++) {
    const u = uTail + (uHead - uTail) * i / (count - 1);
    const p = path.evaluate1(u);
    pts.push(shot.toFrame(p[0], p[1], frame));
    widths.push(Math.max(w0 * (1 - style.taper * u), 0.6));
    ramp.push(style.mode === 'tail' ? (i / (count - 1)) ** 0.8 : 1);
  }
  const head = style.head_dot && tau < 1 ? pts[pts.length - 1] : null;
  return { pts, widths, ramp, alpha, head };
}

function strokePolygon(ctx, pts, widths, k, ox, oy) {
  const n = pts.length;
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1e-9;
    dx /= l; dy /= l;
    const hw = widths[i] * k / 2;
    const x = (pts[i][0] - ox) * k, y = (pts[i][1] - oy) * k;
    left.push([x - dy * hw, y + dx * hw]);
    right.push([x + dy * hw, y - dx * hw]);
  }
  ctx.beginPath();
  ctx.moveTo(left[0][0], left[0][1]);
  for (let i = 1; i < n; i++) ctx.lineTo(left[i][0], left[i][1]);
  for (let i = n - 1; i >= 0; i--) ctx.lineTo(right[i][0], right[i][1]);
  ctx.closePath();
  ctx.fill();
  for (const i of [0, n - 1]) {
    ctx.beginPath();
    ctx.arc((pts[i][0] - ox) * k, (pts[i][1] - oy) * k, Math.max(0.5, widths[i] * k / 2), 0, Math.PI * 2);
    ctx.fill();
  }
}

function dot(ctx, p, r, k, ox, oy) {
  ctx.beginPath();
  ctx.arc((p[0] - ox) * k, (p[1] - oy) * k, Math.max(0.5, r * k), 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Zeichnet alle Schläge in `ctx`.
 * @param ctx Ziel (bereits mit Video oder transparent)
 * @param k   Zielpixel pro Videopixel
 * @param ox,oy linke obere Ecke des sichtbaren Ausschnitts in Videopixeln (Zoom/Vorschau)
 */
export function renderOverlay(ctx, { shots, frame, fps, style, textStyle, videoW, videoH, k = 1, ox = 0, oy = 0 }) {
  const scalePx = Math.min(videoW, videoH) / REFERENCE_SHORT_SIDE; // Stil-Pixel -> Videopixel
  for (const shot of shots) {
    const geo = shotGeometry(shot, frame, fps, style, scalePx);
    if (geo) drawStroke(ctx, geo, style, scalePx, k, ox, oy);
  }
  if (textStyle) for (const shot of shots) if (shot.text && shot.text.trim()) drawText(ctx, shot, frame, fps, textStyle, style, scalePx, k, ox, oy);
}

function drawStroke(ctx, geo, s, sp, k, ox, oy) {
  // Begrenzungsrahmen (in Zielpixeln) inkl. Glow-/Schattenrand
  const marginV = s.width * sp + 3.5 * s.glow_radius * sp + 4
    + (s.shadow ? Math.max(Math.abs(s.shadow_offset[0]), Math.abs(s.shadow_offset[1])) * sp + 3 * s.shadow_blur * sp : 0);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of geo.pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  x0 -= marginV; y0 -= marginV; x1 += marginV; y1 += marginV;
  const W = Math.ceil((x1 - x0) * k) + 2, H = Math.ceil((y1 - y0) * k) + 2;
  if (W <= 2 || H <= 2 || W > 16384 || H > 16384) return;

  // 1) Linie als weiße Maske
  const core = sized(scratch.core, W, H);
  const c = core.getContext('2d');
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, W, H);
  c.fillStyle = '#fff';
  const n = geo.pts.length;
  if (geo.ramp.every((r) => r >= 0.999)) {
    strokePolygon(c, geo.pts, geo.widths, k, x0, y0);
  } else {
    for (let j = 0; j < TAIL_CHUNKS; j++) {
      const a = Math.floor(j * (n - 1) / TAIL_CHUNKS), b = Math.floor((j + 1) * (n - 1) / TAIL_CHUNKS);
      if (b <= a) continue;
      c.globalAlpha = geo.ramp[b];
      strokePolygon(c, geo.pts.slice(a, b + 1), geo.widths.slice(a, b + 1), k, x0, y0);
    }
    c.globalAlpha = 1;
  }
  const wEnd = geo.widths[n - 1];
  if (geo.head) dot(c, geo.head, wEnd * 0.9 + sp, k, x0, y0);

  // 2) eingefärbte Linie
  const tint = sized(scratch.tint, W, H);
  const t = tint.getContext('2d');
  t.setTransform(1, 0, 0, 1, 0, 0);
  t.globalCompositeOperation = 'copy';
  t.drawImage(core, 0, 0, W, H, 0, 0, W, H);
  t.globalCompositeOperation = 'source-in';
  t.fillStyle = s.color;
  t.fillRect(0, 0, W, H);
  t.globalCompositeOperation = 'source-over';

  const dx = (x0 - ox) * k, dy = (y0 - oy) * k;
  const vis = geo.alpha;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const blurOf = (sigmaV) => 2 * sigmaV * sp * k; // shadowBlur ~ 2*Sigma
  const shadowPass = (color, blur, offX = 0, offY = 0) => {
    ctx.shadowColor = color; ctx.shadowBlur = blur;
    ctx.shadowOffsetX = FAR + offX; ctx.shadowOffsetY = offY;
    ctx.drawImage(core, 0, 0, W, H, dx - FAR, dy, W, H);
  };
  if (s.shadow) {
    ctx.globalAlpha = vis;
    shadowPass(`rgba(0,0,0,${s.shadow_opacity})`, Math.max(0.01, blurOf(s.shadow_blur)),
      s.shadow_offset[0] * sp * k, s.shadow_offset[1] * sp * k);
  }
  if (s.glow_strength > 0 && s.glow_radius > 0) {
    const gc = s.glow_color || s.color;
    let rest = s.glow_strength;
    while (rest > 0.01) {
      ctx.globalAlpha = vis * Math.min(1, rest);
      shadowPass(hexRgba(gc, 1), blurOf(s.glow_radius));
      rest -= 1;
    }
    ctx.globalAlpha = vis * Math.min(1, s.glow_strength * 0.5);
    shadowPass(hexRgba(gc, 1), blurOf(s.glow_radius * 0.35));
  }
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0;
  ctx.globalAlpha = vis;
  ctx.drawImage(tint, 0, 0, W, H, dx, dy, W, H);

  // 3) weißer Kern + Kopf
  if (s.core_highlight > 0 || geo.head) {
    ctx.translate(dx, dy);
    ctx.fillStyle = '#fff';
    if (s.core_highlight > 0) {
      ctx.globalAlpha = vis * s.core_highlight;
      const hw = geo.widths.map((w) => w * 0.38);
      if (geo.ramp.every((r) => r >= 0.999)) strokePolygon(ctx, geo.pts, hw, k, x0, y0);
      else {
        for (let j = 0; j < TAIL_CHUNKS; j++) {
          const a = Math.floor(j * (n - 1) / TAIL_CHUNKS), b = Math.floor((j + 1) * (n - 1) / TAIL_CHUNKS);
          if (b <= a) continue;
          ctx.globalAlpha = vis * s.core_highlight * geo.ramp[b];
          strokePolygon(ctx, geo.pts.slice(a, b + 1), hw.slice(a, b + 1), k, x0, y0);
        }
      }
    }
    if (geo.head) {
      ctx.globalAlpha = vis;
      dot(ctx, geo.head, wEnd * 0.5 + 0.5 * sp, k, x0, y0);
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------- Text
export function textAlpha(shot, frame, fps, ts, tracer) {
  const dur = shot.flightFrames(fps);
  const trig = shot.impact_frame + (ts.trigger === 'land' ? dur : 0);
  const t = (frame - trig) / fps - ts.delay_s;
  if (t < 0) return [0, 0];
  const prog = Math.min(1, t / Math.max(ts.anim_s, 1e-6));
  const after = (frame - shot.impact_frame - dur) / fps;
  let fade = 1;
  if (after > tracer.hold_seconds) fade = Math.max(0, 1 - (after - tracer.hold_seconds) / Math.max(tracer.fade_out_seconds, 1e-6));
  const ease = 1 - (1 - prog) ** 3;
  return [ease * fade * tracer.opacity, ease];
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawText(ctx, shot, frame, fps, ts, tracer, sp, k, ox, oy) {
  if (!shot.isComplete()) return;
  const [alpha, prog] = textAlpha(shot, frame, fps, ts, tracer);
  if (alpha <= 0) return;
  const px = Math.max(6, ts.size * sp * k);
  const fam = ts.font_family && ts.font_family !== 'system-ui'
    ? `"${ts.font_family}", system-ui, sans-serif` : 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.font = `${ts.bold ? '700' : '400'} ${px}px ${fam}`;
  const lines = shot.text.split('\n');
  const lh = px * 1.25;
  const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const padX = px * 0.45, padY = px * 0.22;
  const w = tw + 2 * padX, h = lh * lines.length + 2 * padY;
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  let x, y;
  if (ts.position === 'apex' || ts.position === 'land') {
    const a = shot.anchor(ts.position === 'apex' ? KIND.APEX : KIND.LAND) || shot.anchors[shot.anchors.length - 1];
    const p = shot.toFrame(a.x, a.y, frame);
    const cx = (p[0] + ts.offset[0] * sp - ox) * k, cy = (p[1] + ts.offset[1] * sp - oy) * k;
    x = cx - w / 2; y = cy - h / 2;
  } else {
    const m = 40 * sp * k;
    x = ts.position.endsWith('left') ? m : cw - w - m;
    y = ts.position.startsWith('top') ? m : ch - h - m;
  }
  y += (1 - prog) * ts.slide_px * sp * k;
  x = Math.min(Math.max(x, 0), Math.max(0, cw - w));
  y = Math.min(Math.max(y, 0), Math.max(0, ch - h));
  ctx.globalAlpha = alpha;
  if (ts.box) {
    ctx.fillStyle = hexRgba(ts.box_color, ts.box_opacity);
    roundRect(ctx, x, y, w, h, h * 0.3 / Math.max(1, lines.length));
    ctx.fill();
  }
  ctx.fillStyle = ts.color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => ctx.fillText(l, x + w / 2, y + padY + lh * (i + 0.5)));
  ctx.restore();
}
