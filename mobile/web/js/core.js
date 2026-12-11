// KPMN Tracer Mobile – Kern: Flugkurve, Timing und Schlag-Modell.
// 1:1-Portierung von kpmn_tracer/trace/{path,timing,model}.py, damit Mobil und Desktop
// dieselbe Kurve zeichnen und Projektdateien austauschen können.

export const DEFAULT_FLIGHT_SECONDS = 4.0;
export const KIND = { START: 'start', APEX: 'apex', LAND: 'land', POINT: 'point' };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ---------------------------------------------------------------- FlightPath
// Stückweise kubische Hermite-Kurve durch die Ankerpunkte (Knoten nach Sehnenlänge).
export class FlightPath {
  constructor(points, knots, tangents) {
    this.points = points; this.knots = knots; this.tangents = tangents;
  }

  static build(points, apexIndex = null, launch = 0.5, descent = 0.4) {
    const P = points.map((p) => [p[0], p[1]]);
    const n = P.length;
    if (n < 2) throw new Error('a flight path needs at least two anchors');
    const seg = [];
    for (let i = 0; i < n - 1; i++) seg.push(Math.max(Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]), 1e-6));
    const total = seg.reduce((a, b) => a + b, 0);
    const knots = [0];
    for (let i = 0; i < seg.length; i++) knots.push(knots[i] + seg[i]);
    for (let i = 0; i < n; i++) knots[i] /= total;
    const m = [];
    for (let i = 0; i < n; i++) {
      let d;
      if (i === 0) {
        const k = knots[1] - knots[0];
        d = [(P[1][0] - P[0][0]) / k, (P[1][1] - P[0][1]) / k];
        if (n > 2) d = [d[0] * (1 - launch), d[1] * (1 + launch)];
      } else if (i === n - 1) {
        const k = knots[n - 1] - knots[n - 2];
        d = [(P[n - 1][0] - P[n - 2][0]) / k, (P[n - 1][1] - P[n - 2][1]) / k];
        if (n > 2) d = [d[0] * (1 - descent), d[1] * (1 + descent)];
      } else {
        const k = knots[i + 1] - knots[i - 1];
        d = [(P[i + 1][0] - P[i - 1][0]) / k, (P[i + 1][1] - P[i - 1][1]) / k];
        if (i === apexIndex) d = [d[0], 0];
      }
      m.push(d);
    }
    return new FlightPath(P, knots, m);
  }

  evaluate1(u) {
    u = clamp(u, 0, 1);
    const K = this.knots;
    let idx = 0;
    while (idx < K.length - 2 && u >= K[idx + 1]) idx++;
    const u0 = K[idx], u1 = K[idx + 1], h = u1 - u0;
    const s = (u - u0) / h, s2 = s * s, s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
    const P0 = this.points[idx], P1 = this.points[idx + 1], M0 = this.tangents[idx], M1 = this.tangents[idx + 1];
    return [
      h00 * P0[0] + h10 * h * M0[0] + h01 * P1[0] + h11 * h * M1[0],
      h00 * P0[1] + h10 * h * M0[1] + h01 * P1[1] + h11 * h * M1[1],
    ];
  }
}

// ---------------------------------------------------------------- Timing
// Handbetrieb: Geschwindigkeit v(tau) = 1 + a*exp(-tau/d) + b*tau^2, u = normiertes Integral.
export class EasingTiming {
  constructor(launch_boost = 2.5, launch_decay = 0.12, late_boost = 0.8) {
    this.launch_boost = launch_boost; this.launch_decay = launch_decay; this.late_boost = late_boost;
  }
  _integral(tau) {
    const a = this.launch_boost, d = Math.max(this.launch_decay, 1e-6), b = this.late_boost;
    return tau + a * d * (1 - Math.exp(-tau / d)) + b * tau ** 3 / 3;
  }
  uAt(tau) { return this._integral(clamp(tau, 0, 1)) / this._integral(1); }
  toDict() { return { launch_boost: this.launch_boost, launch_decay: this.launch_decay, late_boost: this.late_boost }; }
  static fromDict(d = {}) { return new EasingTiming(d.launch_boost ?? 2.5, d.launch_decay ?? 0.12, d.late_boost ?? 0.8); }
}

// Gemessene Zeiten ("Ball hier"): monotone PCHIP-Interpolation wie scipy.interpolate.PchipInterpolator.
export class AnchorTiming {
  constructor(taus, us) {
    if (taus.length !== us.length || taus.length < 2) throw new Error('need matching tau/u pairs (>= 2)');
    this.x = taus; this.y = us;
    const n = taus.length, h = [], del = [];
    for (let i = 0; i < n - 1; i++) { h.push(taus[i + 1] - taus[i]); del.push((us[i + 1] - us[i]) / h[i]); }
    const d = new Array(n).fill(0);
    if (n === 2) { d[0] = d[1] = del[0]; } else {
      for (let k = 1; k < n - 1; k++) {
        if (del[k - 1] * del[k] <= 0) { d[k] = 0; continue; }
        const w1 = 2 * h[k] + h[k - 1], w2 = h[k] + 2 * h[k - 1];
        d[k] = (w1 + w2) / (w1 / del[k - 1] + w2 / del[k]);
      }
      d[0] = AnchorTiming._edge(h[0], h[1], del[0], del[1]);
      d[n - 1] = AnchorTiming._edge(h[n - 2], h[n - 3], del[n - 2], del[n - 3]);
    }
    this.d = d;
  }
  static _edge(h0, h1, m0, m1) {
    let d = ((2 * h0 + h1) * m0 - h0 * m1) / (h0 + h1);
    if (Math.sign(d) !== Math.sign(m0)) d = 0;
    else if (Math.sign(m0) !== Math.sign(m1) && Math.abs(d) > Math.abs(3 * m0)) d = 3 * m0;
    return d;
  }
  uAt(tau) {
    const x = this.x, n = x.length;
    tau = clamp(tau, x[0], x[n - 1]);
    let i = 0;
    while (i < n - 2 && tau >= x[i + 1]) i++;
    const h = x[i + 1] - x[i], t = (tau - x[i]) / h, t2 = t * t, t3 = t2 * t;
    const v = (2 * t3 - 3 * t2 + 1) * this.y[i] + (t3 - 2 * t2 + t) * h * this.d[i]
      + (-2 * t3 + 3 * t2) * this.y[i + 1] + (t3 - t2) * h * this.d[i + 1];
    return clamp(v, 0, 1);
  }
}

// ---------------------------------------------------------------- Shot
const uid = () => Math.random().toString(16).slice(2, 10);

export class Shot {
  constructor(impactFrame) {
    this.id = uid();
    this.label = '';
    this.text = '';
    this.impact_frame = impactFrame;
    this.anchors = []; // {x, y, kind, t}
    this.land_frame = null;
    this.timing = new EasingTiming();
    this.shape = { launch_steepness: 0.5, descent_steepness: 0.4 };
    this.offsets = []; // {frame, dx, dy}
    this.occlude = false;
    this.source = 'manual';
    this.confidence = null;
    this.confirmed = false;
    this.camera = { first_frame: 0, homographies: [], confidence: [], mode: 'tripod', analyzed: false };
  }

  anchor(kind) { return this.anchors.find((a) => a.kind === kind) || null; }

  setAnchor(kind, x, y) {
    const a = this.anchor(kind);
    if (a) { a.x = x; a.y = y; if (this.source === 'manual') a.t = null; return a; }
    const order = { start: 0, apex: 1, land: 2 };
    const nw = { x, y, kind, t: null };
    let idx = this.anchors.length;
    for (let i = 0; i < this.anchors.length; i++) {
      const b = this.anchors[i];
      if (b.kind in order && order[b.kind] > order[kind]) { idx = i; break; }
    }
    this.anchors.splice(idx, 0, nw);
    return nw;
  }

  // Zusatzpunkt (Draw/Fade): zwischen die beiden Nachbarn mit dem kleinsten Umweg einfügen.
  addPoint(x, y) {
    if (this.anchors.length < 2) return null;
    let best = 1, bestCost = Infinity;
    for (let i = 1; i < this.anchors.length; i++) {
      const a = this.anchors[i - 1], b = this.anchors[i];
      const cost = Math.hypot(a.x - x, a.y - y) + Math.hypot(b.x - x, b.y - y) - Math.hypot(a.x - b.x, a.y - b.y);
      if (cost < bestCost) { bestCost = cost; best = i; }
    }
    const p = { x, y, kind: KIND.POINT, t: null };
    this.anchors.splice(best, 0, p);
    return p;
  }

  isComplete() { return !!(this.anchor(KIND.START) && this.anchor(KIND.LAND)); }

  path() {
    if (this.anchors.length < 2 || !this.isComplete()) return null;
    const pts = this.anchors.map((a) => [a.x, a.y]);
    const apex = this.anchors.findIndex((a) => a.kind === KIND.APEX);
    return FlightPath.build(pts, apex >= 0 ? apex : null, this.shape.launch_steepness, this.shape.descent_steepness);
  }

  flightFrames(fps) {
    const land = this.anchor(KIND.LAND);
    if (land && land.t != null && land.t > 0) return land.t;
    if (this.land_frame != null && this.land_frame > this.impact_frame) return this.land_frame - this.impact_frame;
    return DEFAULT_FLIGHT_SECONDS * fps;
  }

  timedPairs(path, dur) {
    const pairs = [[0, 0]];
    this.anchors.forEach((a, i) => {
      if (a.t != null && a.kind !== KIND.START && a.t > 0 && a.t < dur) pairs.push([a.t / dur, path.knots[i]]);
    });
    pairs.push([1, 1]);
    pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const clean = [pairs[0]];
    for (const [tau, u] of pairs.slice(1)) {
      const last = clean[clean.length - 1];
      if (tau > last[0] + 1e-9 && u > last[1] + 1e-9) clean.push([tau, u]);
    }
    const last = clean[clean.length - 1];
    if (!(last[0] === 1 && last[1] === 1) && last[0] < 1) clean[clean.length - 1] = [1, 1];
    return clean.length > 2 ? clean : null;
  }

  // Liefert eine Funktion tau -> u (vermeidet Neuaufbau pro Abfrage).
  timingFn(path, dur) {
    const pairs = dur ? this.timedPairs(path, dur) : null;
    if (pairs) {
      const at = new AnchorTiming(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
      return (tau) => at.uAt(tau);
    }
    return (tau) => this.timing.uAt(tau);
  }

  // "Ball hier": Ball war in Bild `frame` an (x, y) (Referenzkoordinaten).
  pinBall(x, y, frame, fps) {
    const t = frame - this.impact_frame;
    const dur = this.flightFrames(fps);
    if (t <= 0 || t >= dur || !this.isComplete()) return null;
    if (this.land_frame == null) this.land_frame = this.impact_frame + dur;
    for (const a of this.anchors) {
      if (a.t != null && Math.abs(a.t - t) < 0.5 && a.kind === KIND.POINT) { a.x = x; a.y = y; return a; }
    }
    for (const a of this.anchors) {
      if ((a.kind === KIND.APEX || a.kind === KIND.POINT) && a.t == null && Math.hypot(a.x - x, a.y - y) < 12) {
        a.x = x; a.y = y; a.t = t; return a;
      }
    }
    const nw = { x, y, kind: KIND.POINT, t };
    const path = this.path();
    const fn = this.timingFn(path, dur);
    const N = 2001, taus = [], us = [];
    for (let i = 0; i < N; i++) { taus.push(i / (N - 1)); us.push(fn(i / (N - 1))); }
    const interpTau = (k) => {
      let j = 0;
      while (j < N - 2 && us[j + 1] < k) j++;
      const du = us[j + 1] - us[j];
      return du > 1e-12 ? taus[j] + (k - us[j]) / du * (taus[j + 1] - taus[j]) : taus[j];
    };
    const est = this.anchors.map((a, i) => (a.t != null ? a.t : interpTau(path.knots[i]) * dur));
    let idx = this.anchors.length - 1;
    for (let i = 1; i < this.anchors.length; i++) if (est[i] > t) { idx = i; break; }
    this.anchors.splice(idx, 0, nw);
    return nw;
  }

  offsetAt(frame) {
    if (!this.offsets.length) return [0, 0];
    const kf = [...this.offsets].sort((a, b) => a.frame - b.frame);
    if (frame <= kf[0].frame) return [kf[0].dx, kf[0].dy];
    const last = kf[kf.length - 1];
    if (frame >= last.frame) return [last.dx, last.dy];
    let i = 0;
    while (frame > kf[i + 1].frame) i++;
    const s = (frame - kf[i].frame) / (kf[i + 1].frame - kf[i].frame);
    return [kf[i].dx + s * (kf[i + 1].dx - kf[i].dx), kf[i].dy + s * (kf[i + 1].dy - kf[i].dy)];
  }

  // Referenz -> Bild (Stativ: nur manuelle Korrekturen) und zurück.
  toFrame(x, y, frame) { const o = this.offsetAt(frame); return [x + o[0], y + o[1]]; }
  toRef(x, y, frame) { const o = this.offsetAt(frame); return [x - o[0], y - o[1]]; }

  setOffset(frame, dx, dy) {
    const k = this.offsets.find((o) => o.frame === frame);
    if (k) { k.dx = dx; k.dy = dy; } else this.offsets.push({ frame, dx, dy });
  }

  toDict() {
    return {
      id: this.id, label: this.label, text: this.text, impact_frame: this.impact_frame,
      anchors: this.anchors.map((a) => ({ x: a.x, y: a.y, kind: a.kind, t: a.t ?? null })),
      land_frame: this.land_frame, timing: this.timing.toDict(), shape: { ...this.shape },
      camera: { ...this.camera }, offsets: this.offsets.map((o) => ({ ...o })),
      occlude: this.occlude, source: this.source, confidence: this.confidence, confirmed: this.confirmed,
    };
  }

  static fromDict(d) {
    const s = new Shot(Math.round(d.impact_frame));
    s.id = d.id || uid();
    s.label = d.label || '';
    s.text = d.text || '';
    s.anchors = (d.anchors || []).map((a) => ({ x: +a.x, y: +a.y, kind: a.kind || 'point', t: a.t ?? null }));
    s.land_frame = d.land_frame ?? null;
    s.timing = EasingTiming.fromDict(d.timing);
    s.shape = { launch_steepness: 0.5, descent_steepness: 0.4, ...(d.shape || {}) };
    s.offsets = (d.offsets || []).map((o) => ({ frame: o.frame, dx: o.dx, dy: o.dy }));
    s.occlude = !!d.occlude;
    s.source = d.source || 'manual';
    s.confidence = d.confidence ?? null;
    s.confirmed = !!d.confirmed;
    // Kamerapfade aus der Desktop-App werden mobil nicht ausgewertet (Stativannahme).
    return s;
  }
}

// ---------------------------------------------------------------- Styles
export const DEFAULT_STYLE = {
  color: '#ff2a2a', width: 7.0, taper: 0.6, opacity: 1.0, core_highlight: 0.6,
  glow_color: null, glow_radius: 14.0, glow_strength: 1.2,
  shadow: false, shadow_opacity: 0.45, shadow_offset: [3.0, 4.0], shadow_blur: 4.0,
  mode: 'full', tail_seconds: 0.6, head_dot: true, hold_seconds: 0.8, fade_out_seconds: 1.0,
};

export const DEFAULT_TEXT_STYLE = {
  font_family: 'system-ui', size: 44.0, bold: true, color: '#ffffff', box: true, box_color: '#000000',
  box_opacity: 0.55, position: 'apex', offset: [0.0, -60.0], trigger: 'impact', delay_s: 0.6, anim_s: 0.4, slide_px: 18.0,
};

// Mitgelieferte Styles wie in kpmn_tracer/project/presets.py
export const BUILTIN_STYLES = {
  'TV Rot': {},
  'Gelb Schweif': { color: '#ffd400', mode: 'tail', tail_seconds: 0.8, glow_strength: 1.0 },
  'Weiß dezent': { color: '#ffffff', glow_color: '#7fb8ff', width: 5.0, core_highlight: 0.0, glow_strength: 0.8 },
  'Blau mit Schatten': { color: '#2aa8ff', shadow: true, width: 8.0 },
};
