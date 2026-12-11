// KPMN Tracer Mobile – Editor (Bedienung, Video, Zeitleiste, Export).
import { Shot, KIND, DEFAULT_STYLE, DEFAULT_TEXT_STYLE, BUILTIN_STYLES, DEFAULT_FLIGHT_SECONDS } from './core.js';
import { renderOverlay } from './render.js';

const $ = (id) => document.getElementById(id);
const APP_VERSION = 'mobile-0.1.0';
const LS_STYLE = 'kpmn-mobile-style';
const LS_TEXT = 'kpmn-mobile-text';
const LS_PRESETS = 'kpmn-mobile-presets';
const LS_PROJ = 'kpmn-mobile-proj:';
const COLORS = ['#ff2a2a', '#ffd400', '#ffffff', '#2aa8ff', '#C6F432', '#ff7a00', '#ff3df2', '#00e5a0'];

const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* voll oder gesperrt */ } };

// ------------------------------------------------------------------ Zustand
const video = $('video');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
const S = {
  file: null, name: '', fileSize: 0, srcW: 0, srcH: 0, fps: 30, fpsGuessed: true, frames: 0, w: 0, h: 0, duration: 0,
  frame: 0, playing: false,
  shots: [], sel: null,
  style: { ...DEFAULT_STYLE, ...lsGet(LS_STYLE, {}) },
  text: { ...DEFAULT_TEXT_STYLE, ...lsGet(LS_TEXT, {}) },
  tool: 'edit', wizard: null, tab: 'shot',
  view: { z: 1, tx: 0, ty: 0 }, fit: 1,
  undo: [], redo: [],
  presetName: null,
  exportRange: 'all', exportRes: 1080,
};
const shot = () => S.shots.find((s) => s.id === S.sel) || null;

// ------------------------------------------------------------------ Hilfsfunktionen
let toastT = 0;
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
const fmtTime = (s) => s.toFixed(2).replace('.', ',') + ' s';
const frameTime = (f) => f / S.fps;

// ------------------------------------------------------------------ Rückgängig
function snapshot() {
  return JSON.stringify({ shots: S.shots.map((s) => s.toDict()), style: S.style, text: S.text, sel: S.sel });
}
function restore(json) {
  const d = JSON.parse(json);
  S.shots = d.shots.map(Shot.fromDict); S.style = d.style; S.text = d.text;
  S.sel = S.shots.some((s) => s.id === d.sel) ? d.sel : (S.shots[0]?.id ?? null);
}
let pendingSnap = null;
function beginEdit() { if (pendingSnap === null) pendingSnap = snapshot(); }
function commit() {
  const before = pendingSnap; pendingSnap = null;
  if (before !== null && before !== snapshot()) {
    S.undo.push(before); if (S.undo.length > 80) S.undo.shift(); S.redo = [];
  }
  persist(); syncUndo();
}
// Kurzform für einmalige Änderungen
function change(fn) { beginEdit(); fn(); commit(); refresh(); }
function syncUndo() { $('btn-undo').disabled = !S.undo.length; $('btn-redo').disabled = !S.redo.length; }
$('btn-undo').onclick = () => { if (!S.undo.length) return; S.redo.push(snapshot()); restore(S.undo.pop()); persist(); syncUndo(); refresh(); };
$('btn-redo').onclick = () => { if (!S.redo.length) return; S.undo.push(snapshot()); restore(S.redo.pop()); persist(); syncUndo(); refresh(); };

let persistT = 0;
function persist() {
  lsSet(LS_STYLE, S.style); lsSet(LS_TEXT, S.text);
  if (!S.file) return;
  clearTimeout(persistT);
  persistT = setTimeout(() => lsSet(projKey(), savedState()), 300);
}
const projKey = () => LS_PROJ + S.name + ':' + S.fileSize;

// ------------------------------------------------------------------ Video laden
// In der Android-App bereitet die App das Video nativ vor (siehe window.KPMNNative), im Browser direkt.
const nativeVideo = !!(window.KPMNAndroid && window.KPMNAndroid.pickVideo);
function openVideo() { if (nativeVideo) window.KPMNAndroid.pickVideo(); else $('file-video').click(); }
const savedState = () => ({ fps: S.fps, fpsGuessed: S.fpsGuessed, w: S.w, shots: S.shots.map((s) => s.toDict()), sel: S.sel, saved: Date.now() });
$('btn-open').onclick = openVideo;
$('btn-open-project').onclick = () => $('file-project').click();
$('file-video').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) loadVideo(f); };
$('file-project').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importProject(f); };

let pendingImport = null;
// Rückmeldungen der Android-App beim Vorbereiten (Vorschau-Kopie in 1080p H.264)
window.KPMNNative = {
  onStart(info) {
    const src = info.srcW && info.srcH ? `${info.srcW}×${info.srcH}` : '';
    busy('Video wird vorbereitet …', [src, info.fps ? fpsText(info.fps) + ' fps' : '', info.hdr ? 'HDR → SDR' : ''].filter(Boolean).join(' · '));
    busyCancel = () => { window.KPMNAndroid.cancelVideo(); busyDone(); };
  },
  onProgress(p) { busyProgress(p / 100, `Vorschau-Kopie wird erstellt … ${p} %`); },
  async onReady(info) {
    busyProgress(1, 'Wird geladen …');
    try {
      const blob = await (await fetch(info.url + '?t=' + Date.now())).blob();
      busyDone();
      await loadVideo(blob, info);
    } catch (e) { busyDone(); toast('Vorschau-Kopie konnte nicht geladen werden', 5000); }
  },
  onError(msg) { busyDone(); toast(msg, 7000); },
  onCancel() {},
};

async function loadVideo(file, meta = null) {
  stop();
  S.file = file; S.name = meta?.name || file.name || 'clip.mp4'; S.fileSize = meta?.size || file.size || 0;
  if (video.src) URL.revokeObjectURL(video.src);
  video.src = URL.createObjectURL(file);
  $('clipinfo').textContent = 'Lade ' + S.name + ' …';
  try {
    await new Promise((res, rej) => {
      video.onloadeddata = res;
      video.onerror = () => rej(new Error(nativeVideo ? 'Die Vorschau-Kopie lässt sich nicht abspielen.' : 'Dieses Video kann der Browser nicht abspielen (oft HEVC/HDR) – in der Android-App wird es automatisch umgewandelt.'));
    });
  } catch (err) { toast(err.message, 5000); $('clipinfo').textContent = 'Kein Video geladen'; return; }
  S.w = video.videoWidth; S.h = video.videoHeight; S.duration = video.duration;
  // Originalgröße (für die Projektdatei der Desktop-App); die Vorschau-Kopie ist ggf. kleiner
  S.srcW = meta?.srcW || S.w; S.srcH = meta?.srcH || S.h;
  $('empty').hidden = true; $('editor').hidden = false;
  const saved = lsGet(projKey(), null);
  if (saved && saved.fps && !(meta?.fps && saved.fpsGuessed)) { S.fps = saved.fps; S.fpsGuessed = !!saved.fpsGuessed; } else if (meta?.fps) { S.fps = meta.fps; S.fpsGuessed = false; } else { S.fps = await detectFps(); S.fpsGuessed = true; }
  S.frames = Math.max(1, Math.floor(S.duration * S.fps + 1e-6));
  S.undo = []; S.redo = []; syncUndo();
  S.shots = []; S.sel = null; S.wizard = null; S.tool = 'edit';
  if (pendingImport) { applyProject(pendingImport); pendingImport = null; toast('Projekt übernommen'); } else if (saved) {
    S.shots = (saved.shots || []).map(Shot.fromDict); S.sel = saved.sel ?? S.shots[0]?.id ?? null;
    const k = saved.w ? S.w / saved.w : 1; // anders große Vorschau als beim Speichern
    if (Math.abs(k - 1) > 1e-6) S.shots.forEach((x) => { x.anchors.forEach((a) => { a.x *= k; a.y *= k; }); x.offsets.forEach((o) => { o.dx *= k; o.dy *= k; }); });
    if (S.shots.length) toast('Gespeicherte Schläge zu diesem Clip geladen');
  }
  updateClipInfo();
  layout(); resetView();
  await seek(S.shots.length && shot() ? shot().impact_frame : 0);
  refresh();
  if (!S.shots.length) toast('Spule zum Schlagmoment und tippe „Neuer Schlag“', 4000);
}

function updateClipInfo() {
  $('clipinfo').textContent = `${S.name} · ${S.w}×${S.h} · ${fpsText(S.fps)} fps${S.fpsGuessed ? ' (geschätzt)' : ''}`;
  $('fps-now').textContent = fpsText(S.fps) + ' fps';
}
const fpsText = (f) => (Math.abs(f - Math.round(f)) < 0.01 ? String(Math.round(f)) : f.toFixed(2).replace('.', ','));

// Bildrate schätzen: kurz stumm abspielen und die Bildzeitpunkte messen.
async function detectFps() {
  if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) return 30;
  const times = [];
  const wasMuted = video.muted;
  video.muted = true;
  try {
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const cb = (now, meta) => { times.push(meta.mediaTime); if (times.length >= 24) finish(); else video.requestVideoFrameCallback(cb); };
      video.requestVideoFrameCallback(cb);
      video.play().catch(finish);
      setTimeout(finish, 2000);
    });
  } finally { video.pause(); video.muted = wasMuted; }
  const d = [];
  for (let i = 1; i < times.length; i++) { const x = times[i] - times[i - 1]; if (x > 1e-4) d.push(x); }
  if (d.length < 4) return 30;
  d.sort((a, b) => a - b);
  const fps = 1 / d[Math.floor(d.length / 4)]; // unteres Quartil: verpasste Bilder ignorieren
  const std = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 120, 240];
  const best = std.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
  return Math.abs(best - fps) / best < 0.04 ? best : Math.round(fps);
}

// ------------------------------------------------------------------ Bühne / Ansicht
function layout() {
  const r = $('stage').getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  overlay.width = Math.round(r.width * dpr); overlay.height = Math.round(r.height * dpr);
  if (!S.w) return;
  S.fit = Math.min(r.width / S.w, r.height / S.h);
  video.style.width = S.w * S.fit + 'px'; video.style.height = S.h * S.fit + 'px';
}
function resetView() {
  const r = $('stage').getBoundingClientRect();
  S.view = { z: 1, tx: (r.width - S.w * S.fit) / 2, ty: (r.height - S.h * S.fit) / 2 };
  applyView();
}
function clampView() {
  const r = $('stage').getBoundingClientRect();
  const v = S.view, sw = S.w * S.fit * v.z, sh = S.h * S.fit * v.z;
  v.z = Math.min(12, Math.max(1, v.z));
  const fx = (lim, size, t) => (size <= lim ? (lim - size) / 2 : Math.min(0, Math.max(lim - size, t)));
  v.tx = fx(r.width, S.w * S.fit * v.z, v.tx); v.ty = fx(r.height, S.h * S.fit * v.z, v.ty);
  return sw && sh;
}
function applyView() {
  clampView();
  video.style.transform = `translate(${S.view.tx}px, ${S.view.ty}px) scale(${S.view.z})`;
  $('zoom-badge').hidden = S.view.z <= 1.01;
  $('zoom-badge').textContent = `${S.view.z.toFixed(1).replace('.', ',')}× · Doppeltipp = Einpassen`;
  draw();
}
// Bildschirm (CSS-Pixel relativ zur Bühne) <-> Videopixel
const toVideo = (x, y) => [(x - S.view.tx) / (S.fit * S.view.z), (y - S.view.ty) / (S.fit * S.view.z)];
const toScreen = (x, y) => [x * S.fit * S.view.z + S.view.tx, y * S.fit * S.view.z + S.view.ty];
// Bühnengröße ändert sich (Drehen, Hinweisleiste): Ansicht neu einpassen
new ResizeObserver(() => { if (!S.w) return; layout(); resetView(); drawTimeline(); }).observe($('stage'));

// ------------------------------------------------------------------ Zeichnen
function draw() {
  if (!S.w) return;
  const dpr = window.devicePixelRatio || 1;
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  const k = S.fit * S.view.z * dpr;
  const ox = -S.view.tx / (S.fit * S.view.z), oy = -S.view.ty / (S.fit * S.view.z);
  renderOverlay(octx, { shots: S.shots, frame: S.frame, fps: S.fps, style: S.style, textStyle: S.text, videoW: S.w, videoH: S.h, k, ox, oy });
  if (!S.playing) drawHandles(dpr);
  drawTimeline();
  updateFrameLabel();
}

function drawHandles(dpr) {
  const s = shot();
  if (!s) return;
  octx.save();
  octx.scale(dpr, dpr);
  const path = s.path();
  // gestrichelte Vorschau der ganzen Flugkurve
  if (path) {
    octx.setLineDash([6, 6]); octx.lineWidth = 1.5; octx.strokeStyle = 'rgba(255,255,255,0.55)';
    octx.beginPath();
    for (let i = 0; i <= 120; i++) {
      const p = path.evaluate1(i / 120), f = s.toFrame(p[0], p[1], S.frame), q = toScreen(f[0], f[1]);
      if (i) octx.lineTo(q[0], q[1]); else octx.moveTo(q[0], q[1]);
    }
    octx.stroke(); octx.setLineDash([]);
  }
  const col = { start: '#4ade80', apex: '#facc15', land: '#60a5fa', point: '#ffffff' };
  for (const a of s.anchors) {
    const f = s.toFrame(a.x, a.y, S.frame), q = toScreen(f[0], f[1]);
    const r = a.kind === KIND.POINT ? 7 : 10;
    octx.lineWidth = 3; octx.strokeStyle = 'rgba(0,0,0,0.6)';
    octx.beginPath(); octx.arc(q[0], q[1], r + 1, 0, Math.PI * 2); octx.stroke();
    octx.lineWidth = 2.5; octx.strokeStyle = col[a.kind] || '#fff';
    octx.beginPath(); octx.arc(q[0], q[1], r, 0, Math.PI * 2); octx.stroke();
    if (a.t != null) { octx.fillStyle = col[a.kind] || '#fff'; octx.beginPath(); octx.arc(q[0], q[1], 3, 0, Math.PI * 2); octx.fill(); }
  }
  // Ziel-Marker bei Korrektur
  for (const o of s.offsets) {
    if (o.frame !== S.frame) continue;
    const p = headRef(s, S.frame); if (!p) continue;
    const q = toScreen(p[0] + o.dx, p[1] + o.dy);
    octx.strokeStyle = '#ff6b6b'; octx.lineWidth = 2;
    octx.beginPath(); octx.moveTo(q[0] - 9, q[1]); octx.lineTo(q[0] + 9, q[1]); octx.moveTo(q[0], q[1] - 9); octx.lineTo(q[0], q[1] + 9); octx.stroke();
  }
  octx.restore();
}

// Ballposition (Referenzkoordinaten, ohne Korrektur) in Bild `frame`
function headRef(s, frame) {
  const path = s.path(); if (!path) return null;
  const dur = s.flightFrames(S.fps);
  const tau = Math.min(1, Math.max(0, (frame - s.impact_frame) / dur));
  return path.evaluate1(s.timingFn(path, dur)(tau));
}

function updateFrameLabel() {
  $('framelabel').textContent = `Bild ${S.frame} · ${fmtTime(frameTime(S.frame))}`;
}

// ------------------------------------------------------------------ Zeitleiste
const tl = $('timeline'), tctx = tl.getContext('2d');
function drawTimeline() {
  if (!S.frames) return;
  const dpr = window.devicePixelRatio || 1, r = tl.getBoundingClientRect();
  if (tl.width !== Math.round(r.width * dpr)) { tl.width = Math.round(r.width * dpr); tl.height = Math.round(44 * dpr); }
  const W = r.width, H = 44;
  tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  tctx.clearRect(0, 0, W, H);
  tctx.fillStyle = '#13233F'; tctx.fillRect(0, 8, W, 28);
  const x = (f) => 8 + (W - 16) * f / Math.max(1, S.frames - 1);
  // Sekundenmarken
  tctx.fillStyle = 'rgba(255,255,255,0.18)';
  const step = S.duration > 30 ? 5 : 1;
  for (let t = 0; t <= S.duration; t += step) tctx.fillRect(x(t * S.fps), 30, 1, 6);
  for (const s of S.shots) {
    const a = x(s.impact_frame), b = x(s.impact_frame + s.flightFrames(S.fps));
    tctx.fillStyle = s.id === S.sel ? 'rgba(198,244,50,0.45)' : 'rgba(255,255,255,0.22)';
    tctx.fillRect(a, 12, Math.max(3, b - a), 20);
    tctx.fillStyle = s.id === S.sel ? '#C6F432' : '#fff';
    tctx.fillRect(a - 1, 10, 3, 24);
  }
  const px = x(S.frame);
  tctx.fillStyle = '#fff'; tctx.fillRect(px - 1.5, 2, 3, 40);
  tctx.beginPath(); tctx.arc(px, 4, 5, 0, Math.PI * 2); tctx.fill();
}
function tlFrame(e) {
  const r = tl.getBoundingClientRect();
  const f = (e.clientX - r.left - 8) / (r.width - 16) * (S.frames - 1);
  return Math.round(Math.min(S.frames - 1, Math.max(0, f)));
}
tl.addEventListener('pointerdown', (e) => {
  if (!S.frames) return;
  stop(); tl.setPointerCapture(e.pointerId); seek(tlFrame(e));
  const move = (ev) => seek(tlFrame(ev));
  const up = () => { tl.removeEventListener('pointermove', move); tl.removeEventListener('pointerup', up); tl.removeEventListener('pointercancel', up); };
  tl.addEventListener('pointermove', move); tl.addEventListener('pointerup', up); tl.addEventListener('pointercancel', up);
});

// ------------------------------------------------------------------ Abspielen / Springen
let seekBusy = false, seekWanted = null;
function seek(f) {
  f = Math.round(Math.min(S.frames - 1, Math.max(0, f)));
  S.frame = f; draw();
  seekWanted = f;
  if (seekBusy) return Promise.resolve();
  return new Promise((resolve) => {
    const go = () => {
      if (seekWanted === null) { seekBusy = false; draw(); resolve(); return; }
      const target = seekWanted; seekWanted = null; seekBusy = true;
      const t = Math.min(S.duration - 0.001, (target + 0.5) / S.fps);
      if (Math.abs(video.currentTime - t) < 1e-4) { go(); return; }
      video.addEventListener('seeked', go, { once: true });
      video.currentTime = t;
    };
    go();
  });
}
const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
function playLoop() {
  if (!S.playing) return;
  const tick = (now, meta) => {
    if (!S.playing) return;
    const t = meta ? meta.mediaTime : video.currentTime;
    S.frame = Math.min(S.frames - 1, Math.floor(t * S.fps + 0.01));
    draw();
    if (hasRVFC) video.requestVideoFrameCallback(tick); else requestAnimationFrame(() => tick());
  };
  if (hasRVFC) video.requestVideoFrameCallback(tick); else requestAnimationFrame(() => tick());
}
function play() {
  if (S.playing || !S.frames) return;
  if (S.frame >= S.frames - 2) { S.frame = 0; video.currentTime = 0; }
  S.playing = true; $('btn-play').classList.add('playing');
  video.play().then(playLoop).catch(() => stop());
}
function stop() {
  if (!S.playing) return;
  S.playing = false; $('btn-play').classList.remove('playing');
  video.pause();
  seek(Math.floor(video.currentTime * S.fps + 0.01));
}
video.addEventListener('ended', () => { if (S.playing) stop(); });
$('btn-play').onclick = () => (S.playing ? stop() : play());

// Halten = wiederholen
function repeatBtn(el, fn) {
  let t1 = 0, t2 = 0;
  const end = () => { clearTimeout(t1); clearInterval(t2); };
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); stop(); fn(); t1 = setTimeout(() => { t2 = setInterval(fn, 70); }, 350); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => el.addEventListener(ev, end));
}
repeatBtn($('btn-back'), () => seek(S.frame - 1));
repeatBtn($('btn-fwd'), () => seek(S.frame + 1));
$('btn-prev-shot').onclick = () => {
  stop();
  const prev = [...S.shots].sort((a, b) => b.impact_frame - a.impact_frame).find((s) => s.impact_frame < S.frame);
  if (prev) { S.sel = prev.id; refresh(); seek(prev.impact_frame); } else seek(0);
};
$('btn-next-shot').onclick = () => {
  stop();
  const next = [...S.shots].sort((a, b) => a.impact_frame - b.impact_frame).find((s) => s.impact_frame > S.frame);
  if (next) { S.sel = next.id; refresh(); seek(next.impact_frame); } else seek(S.frames - 1);
};

// ------------------------------------------------------------------ Berührung auf der Bühne
const stage = $('stage');
const loupe = $('loupe'), lctx = loupe.getContext('2d');
const pointers = new Map();
let gesture = null; // {type:'pinch'|'pan'|'place'|'drag', ...}
let lastTap = 0;

const PLACE_TOOLS = ['start', 'apex', 'land', 'point', 'pin', 'corr'];
function stagePos(e) { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

function hitAnchor(x, y) {
  const s = shot(); if (!s) return null;
  let best = null, bd = 30;
  for (const a of s.anchors) {
    const f = s.toFrame(a.x, a.y, S.frame), q = toScreen(f[0], f[1]);
    const d = Math.hypot(q[0] - x, q[1] - y);
    if (d < bd) { bd = d; best = a; }
  }
  return best;
}

stage.addEventListener('pointerdown', (e) => {
  if (!S.w || e.button > 0) return;
  try { stage.setPointerCapture(e.pointerId); } catch (err) { /* synthetische Ereignisse */ }
  pointers.set(e.pointerId, stagePos(e));
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    gesture = { type: 'pinch', d0: Math.hypot(a[0] - b[0], a[1] - b[1]), m0: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], v0: { ...S.view } };
    hideLoupe(); return;
  }
  if (pointers.size > 2) return;
  stop();
  const [x, y] = stagePos(e);
  const now = Date.now();
  const dbl = now - lastTap < 300; lastTap = now;
  const tool = S.wizard ? S.wizard.tool : S.tool;
  if (PLACE_TOOLS.includes(tool) && shot()) {
    gesture = { type: 'place', tool, x, y };
    showLoupe(x, y);
  } else {
    const a = S.tool === 'edit' ? hitAnchor(x, y) : null;
    if (a) { beginEdit(); gesture = { type: 'drag', anchor: a, x, y, dx: 0, dy: 0 }; showLoupe(x, y); } else if (dbl) { resetView(); gesture = null; } else {
      gesture = { type: 'pan', x, y, v0: { ...S.view } };
    }
  }
});
stage.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, stagePos(e));
  if (!gesture) return;
  const [x, y] = stagePos(e);
  if (gesture.type === 'pinch' && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const v0 = gesture.v0, z = Math.min(12, Math.max(1, v0.z * d / Math.max(10, gesture.d0)));
    // Punkt unter der Fingermitte bleibt fest
    const vx = (gesture.m0[0] - v0.tx) / v0.z, vy = (gesture.m0[1] - v0.ty) / v0.z;
    S.view = { z, tx: m[0] - vx * z, ty: m[1] - vy * z };
    applyView();
  } else if (gesture.type === 'pan') {
    S.view = { ...gesture.v0, tx: gesture.v0.tx + x - gesture.x, ty: gesture.v0.ty + y - gesture.y };
    applyView();
  } else if (gesture.type === 'place') {
    gesture.x = x; gesture.y = y; showLoupe(x, y);
  } else if (gesture.type === 'drag') {
    const s = shot(); const a = gesture.anchor;
    const [vx, vy] = toVideo(x, y); const [rx, ry] = s.toRef(vx, vy, S.frame);
    a.x = rx; a.y = ry; if (s.source === 'manual' && a.kind !== KIND.POINT) a.t = a.t ?? null;
    showLoupe(x, y); draw();
  }
});
function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (!gesture) return;
  if (gesture.type === 'pinch') { if (pointers.size === 0) gesture = null; return; }
  if (e.type === 'pointercancel') { hideLoupe(); gesture = null; return; }
  if (gesture.type === 'place') { hideLoupe(); place(gesture.tool, gesture.x, gesture.y); } else if (gesture.type === 'drag') { hideLoupe(); commit(); refresh(); }
  gesture = null;
}
stage.addEventListener('pointerup', endPointer);
stage.addEventListener('pointercancel', endPointer);
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const [x, y] = stagePos(e), v0 = S.view, z = Math.min(12, Math.max(1, v0.z * Math.exp(-e.deltaY * 0.0015)));
  S.view = { z, tx: x - (x - v0.tx) * z / v0.z, ty: y - (y - v0.ty) * z / v0.z }; applyView();
}, { passive: false });

// Lupe: vergrößerter Ausschnitt über dem Finger mit Fadenkreuz
function showLoupe(x, y) {
  const r = stage.getBoundingClientRect();
  loupe.hidden = false;
  const lx = Math.min(r.width - 124, Math.max(4, x - 60));
  let ly = y - 150; if (ly < 4) ly = Math.min(r.height - 124, y + 40);
  loupe.style.left = lx + 'px'; loupe.style.top = ly + 'px';
  const Z = 3; // Vergrößerung gegenüber der aktuellen Ansicht
  const dpr = window.devicePixelRatio || 1;
  const src = 120 / Z; // CSS-Pixel der Bühne im Ausschnitt
  lctx.setTransform(1, 0, 0, 1, 0, 0);
  lctx.fillStyle = '#000'; lctx.fillRect(0, 0, 240, 240);
  const [vx, vy] = toVideo(x - src / 2, y - src / 2);
  const vs = src / (S.fit * S.view.z);
  try { lctx.drawImage(video, vx, vy, vs, vs, 0, 0, 240, 240); } catch (err) { /* Video noch nicht bereit */ }
  lctx.drawImage(overlay, (x - src / 2) * dpr, (y - src / 2) * dpr, src * dpr, src * dpr, 0, 0, 240, 240);
  lctx.strokeStyle = '#C6F432'; lctx.lineWidth = 2;
  lctx.beginPath(); lctx.moveTo(120, 96); lctx.lineTo(120, 144); lctx.moveTo(96, 120); lctx.lineTo(144, 120); lctx.stroke();
}
function hideLoupe() { loupe.hidden = true; }

// Punkt setzen (Wizard oder Werkzeug)
function place(tool, x, y) {
  const s = shot(); if (!s) return;
  const [vx, vy] = toVideo(x, y);
  if (vx < 0 || vy < 0 || vx > S.w || vy > S.h) { toast('Bitte ins Video tippen'); return; }
  const [rx, ry] = s.toRef(vx, vy, S.frame);
  beginEdit();
  if (tool === 'start' || tool === 'apex' || tool === 'land') {
    s.setAnchor(tool, rx, ry);
  } else if (tool === 'point') {
    if (!s.addPoint(rx, ry)) { toast('Erst Start und Landung setzen'); }
  } else if (tool === 'pin') {
    if (!s.pinBall(rx, ry, S.frame, S.fps)) toast('„Ball hier“ geht nur zwischen Schlag und Landung');
    else toast(`Ball in Bild ${S.frame} gesetzt`);
  } else if (tool === 'corr') {
    const h = headRef(s, S.frame);
    if (!h) toast('Erst Start und Landung setzen');
    else { s.setOffset(S.frame, vx - h[0], vy - h[1]); toast(`Korrektur in Bild ${S.frame}`); }
  }
  commit();
  if (S.wizard && S.wizard.tool === tool) wizardNext();
  refresh();
}

// ------------------------------------------------------------------ Schritt-für-Schritt beim neuen Schlag
const WIZ = [
  { tool: 'start', text: 'Tippe auf den <b>Ball</b> (Startpunkt). Finger auf dem Display lassen und mit der Lupe genau ausrichten, dann loslassen.' },
  { tool: 'apex', text: 'Tippe auf den <b>höchsten Punkt</b> der Flugkurve.', alt: 'Überspringen' },
  { tool: 'land', text: 'Tippe auf den <b>Landepunkt</b>.' },
  { tool: 'landtime', text: 'Spule zu dem Bild, in dem der Ball <b>landet</b>, und tippe „Landung hier“.', action: 'Landung hier', alt: '' },
];
function startWizard(step = 0) {
  S.wizard = { step, tool: WIZ[step].tool };
  showWizard();
}
function showWizard() {
  const w = S.wizard;
  document.body.classList.toggle('wizard', !!w);
  if (!w) { $('hint').hidden = true; return; }
  $('toast').classList.remove('show');
  const st = WIZ[w.step];
  $('hint').hidden = false;
  $('hint-step').textContent = `Schritt ${w.step + 1} von ${WIZ.length}`;
  $('hint-text').innerHTML = st.text;
  $('hint-action').hidden = !st.action; $('hint-action').textContent = st.action || '';
  const alt = st.tool === 'landtime' ? `${DEFAULT_FLIGHT_SECONDS} s Flugzeit` : st.alt;
  $('hint-alt').hidden = !alt; $('hint-alt').textContent = alt || '';
  $('hint-cancel').textContent = st.tool === 'landtime' ? 'Später' : 'Abbrechen';
}
function wizardNext() {
  const w = S.wizard; if (!w) return;
  if (w.step + 1 >= WIZ.length) { S.wizard = null; showWizard(); toast('Fertig! Punkte lassen sich ziehen – ▶ zum Ansehen.', 3500); refresh(); return; }
  w.step += 1; w.tool = WIZ[w.step].tool; showWizard();
  if (w.tool === 'landtime') {
    const s = shot();
    if (s && s.land_frame == null) seek(Math.min(S.frames - 1, s.impact_frame + Math.round(S.fps * 2)));
  }
}
$('hint-action').onclick = () => { if (S.wizard?.tool === 'landtime') { setLandHere(); wizardNext(); } };
$('hint-alt').onclick = () => {
  const w = S.wizard; if (!w) return;
  if (w.tool === 'landtime') { change(() => { shot().land_frame = shot().impact_frame + DEFAULT_FLIGHT_SECONDS * S.fps; }); }
  wizardNext();
};
$('hint-cancel').onclick = () => {
  const w = S.wizard; S.wizard = null; showWizard();
  const s = shot();
  if (w && w.tool !== 'landtime' && s && !s.isComplete()) { change(() => { S.shots = S.shots.filter((x) => x !== s); S.sel = S.shots[0]?.id ?? null; }); toast('Schlag verworfen'); }
  refresh();
};

function setLandHere() {
  const s = shot(); if (!s) return;
  if (S.frame <= s.impact_frame) { toast('Die Landung muss nach dem Schlag liegen'); return; }
  change(() => {
    s.land_frame = S.frame;
    const land = s.anchor(KIND.LAND); if (land) land.t = null;
  });
  toast(`Flugzeit ${fmtTime((S.frame - s.impact_frame) / S.fps)}`);
}

// ------------------------------------------------------------------ Aktionen
const actions = {
  'new-shot': () => {
    stop();
    if (S.shots.some((s) => s.impact_frame === S.frame)) { toast('In diesem Bild beginnt schon ein Schlag'); return; }
    const s = new Shot(S.frame);
    change(() => { S.shots.push(s); S.shots.sort((a, b) => a.impact_frame - b.impact_frame); S.sel = s.id; });
    setTab('shot'); startWizard(0);
  },
  'impact-here': () => {
    const s = shot(); if (!s) return;
    const fl = s.flightFrames(S.fps);
    change(() => { s.impact_frame = S.frame; if (s.land_frame != null) s.land_frame = S.frame + fl; });
    toast(`Schlagmoment = Bild ${S.frame}`);
  },
  'land-here': setLandHere,
  'goto-impact': () => { const s = shot(); if (s) { stop(); seek(s.impact_frame); } },
  'redo-points': () => {
    const s = shot(); if (!s) return;
    change(() => { s.anchors = []; s.offsets = []; });
    seek(s.impact_frame); startWizard(0);
  },
  'del-point': () => {
    const s = shot(); if (!s) return;
    const n = s.anchors.filter((a) => a.kind === KIND.POINT).length;
    if (!n) { toast('Keine Zusatzpunkte vorhanden'); return; }
    change(() => { s.anchors = s.anchors.filter((a) => a.kind !== KIND.POINT); s.offsets = []; });
    toast(`${n} Zusatzpunkt(e) und Korrekturen gelöscht`);
  },
  'del-shot': () => {
    const s = shot(); if (!s) return;
    confirmDlg('Schlag löschen?', 'Punkte, Text und Korrekturen dieses Schlags werden entfernt.', 'Löschen', () => {
      change(() => { S.shots = S.shots.filter((x) => x !== s); S.sel = S.shots[0]?.id ?? null; });
      S.wizard = null; showWizard();
    });
  },
  'clear-pins': () => {
    const s = shot(); if (!s) return;
    change(() => { s.anchors = s.anchors.filter((a) => !(a.kind === KIND.POINT && a.t != null)); s.anchors.forEach((a) => { a.t = null; }); });
  },
  'save-preset': () => promptDlg('Preset speichern', 'Name', S.presetName && !BUILTIN_STYLES[S.presetName] ? S.presetName : '', (name) => {
    if (!name) return;
    const p = lsGet(LS_PRESETS, {}); p[name] = { ...S.style }; lsSet(LS_PRESETS, p);
    S.presetName = name; refresh(); toast(`Preset „${name}“ gespeichert`);
  }),
  'del-preset': () => {
    const p = lsGet(LS_PRESETS, {}); delete p[S.presetName]; lsSet(LS_PRESETS, p); S.presetName = null; refresh();
  },
  'export-video': () => exportVideo(),
  'export-jpg': () => exportStill('image/jpeg'),
  'export-png': () => exportStill('image/png'),
  'export-project': () => exportProject(),
  'open-video': () => { closeSheet(); openVideo(); },
  'import-project': () => { closeSheet(); $('file-project').click(); },
  'set-fps': () => { closeSheet(); fpsDialog(); },
  'reset-project': () => {
    closeSheet();
    confirmDlg('Projekt zurücksetzen?', 'Alle Schläge dieses Clips werden verworfen. Der Stil bleibt.', 'Zurücksetzen', () => {
      change(() => { S.shots = []; S.sel = null; }); S.wizard = null; showWizard();
    });
  },
  'help': () => { closeSheet(); helpDlg(); },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (b && actions[b.dataset.act]) { e.preventDefault(); actions[b.dataset.act](); }
});

// ------------------------------------------------------------------ Menü & Dialoge
$('btn-menu').onclick = () => { $('sheet').hidden = false; $('sheet-bg').hidden = false; };
function closeSheet() { $('sheet').hidden = true; $('sheet-bg').hidden = true; }
$('sheet-bg').onclick = closeSheet;

function dialog(title, bodyHtml, buttons) {
  $('dlg-title').textContent = title; $('dlg-body').innerHTML = bodyHtml;
  const box = $('dlg-actions'); box.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.className = 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : '');
    el.textContent = b.label;
    el.onclick = () => { if (b.fn && b.fn() === false) return; $('dialog-bg').hidden = true; };
    box.appendChild(el);
  }
  $('dialog-bg').hidden = false;
}
$('dialog-bg').addEventListener('click', (e) => { if (e.target === $('dialog-bg')) $('dialog-bg').hidden = true; });
function confirmDlg(title, text, ok, fn) { dialog(title, `<p>${text}</p>`, [{ label: 'Abbrechen' }, { label: ok, primary: true, fn }]); }
function promptDlg(title, label, value, fn) {
  dialog(title, `<div class="field"><label for="dlg-in">${label}</label><input type="text" id="dlg-in" maxlength="40"></div>`,
    [{ label: 'Abbrechen' }, { label: 'OK', primary: true, fn: () => fn($('dlg-in').value.trim()) }]);
  $('dlg-in').value = value; setTimeout(() => $('dlg-in').focus(), 50);
}
function fpsDialog() {
  const opts = [24, 25, 30, 50, 60, 120, 240];
  dialog('Bildrate', `<p>Bilder pro Sekunde des Videos. ${S.fpsGuessed ? 'Der Wert wurde geschätzt.' : ''} Zeitlupen vom iPhone werden meist mit 30 fps abgespielt.</p>
    <div class="chips" id="fps-chips">${opts.map((f) => `<button class="chip${Math.abs(f - S.fps) < 0.1 ? ' on' : ''}" data-fps="${f}">${f}</button>`).join('')}</div>
    <div class="field"><label for="dlg-fps">Eigener Wert</label><input type="text" inputmode="decimal" id="dlg-fps" value="${fpsText(S.fps)}"></div>`,
  [{ label: 'Abbrechen' }, { label: 'Übernehmen', primary: true, fn: () => {
    const v = parseFloat($('dlg-fps').value.replace(',', '.'));
    if (!(v >= 1 && v <= 1000)) { toast('Bitte eine Zahl zwischen 1 und 1000'); return false; }
    setFps(v);
  } }]);
  $('fps-chips').onclick = (e) => { const c = e.target.closest('[data-fps]'); if (c) $('dlg-fps').value = c.dataset.fps; };
}
function setFps(v) {
  // Schläge zeitlich festhalten: Bildnummern umrechnen
  const r = v / S.fps;
  beginEdit();
  for (const s of S.shots) {
    s.impact_frame = Math.round(s.impact_frame * r);
    if (s.land_frame != null) s.land_frame *= r;
    s.anchors.forEach((a) => { if (a.t != null) a.t *= r; });
    s.offsets.forEach((o) => { o.frame = Math.round(o.frame * r); });
  }
  S.fps = v; S.fpsGuessed = false; S.frames = Math.max(1, Math.floor(S.duration * S.fps + 1e-6));
  commit(); updateClipInfo(); seek(Math.round(S.frame * r)); refresh();
}
function helpDlg() {
  dialog('Kurzanleitung', `<ol>
    <li><b>Video öffnen</b> – am besten vom Stativ gefilmt.</li>
    <li>Mit der Zeitleiste oder ‹ › zum <b>letzten Bild vor dem Treffmoment</b> (Ball liegt noch ruhig).</li>
    <li><b>+ Neuer Schlag</b>, dann Ball, höchsten Punkt und Landepunkt antippen. Beim Antippen zeigt eine Lupe die genaue Stelle.</li>
    <li>Zur Landung spulen und <b>Landung hier</b> tippen.</li>
    <li>▶ abspielen. Liegt der Tracer daneben: Punkte ziehen, unter <b>Kurve</b> Form und Tempo anpassen, oder mit <b>Ball hier</b> in einzelnen Bildern auf den Ball tippen.</li>
    <li>Unter <b>Stil</b> und <b>Text</b> gestalten, unter <b>Export</b> als Video oder Bild speichern.</li>
  </ol>
  <p>Zoomen: zwei Finger. Verschieben: ein Finger. Doppeltipp: einpassen.<br>Automatische Ballerkennung und Kamera-Tracking gibt es (noch) nur in der Desktop-App – Projektdatei exportieren und dort weitermachen.</p>`,
  [{ label: 'Alles klar', primary: true }]);
}

// ------------------------------------------------------------------ Bedienfeld
function setTab(t) {
  S.tab = t;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.dataset.pane !== t; });
  $('panel').scrollTop = 0;
}
document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });

// Schieberegler: get/set auf Objekt (Stil, Text oder Schlag)
const sliders = [];
function slider(id, label, { min, max, step, get, set, fmt = (v) => String(v).replace('.', ','), shotBound = false }) {
  const box = $(id);
  box.innerHTML = `<label>${label} <output></output></label><input type="range" min="${min}" max="${max}" step="${step}">`;
  const input = box.querySelector('input'), out = box.querySelector('output');
  const sync = () => {
    const v = get(); box.hidden = v === undefined;
    if (v === undefined) return;
    input.value = v; out.textContent = fmt(+v);
  };
  input.addEventListener('pointerdown', beginEdit);
  input.addEventListener('input', () => { beginEdit(); set(+input.value); out.textContent = fmt(+input.value); S.presetName = shotBound ? S.presetName : null; draw(); });
  input.addEventListener('change', () => { commit(); refresh(); });
  sliders.push(sync);
}
const st = (key) => ({ get: () => S.style[key], set: (v) => { S.style[key] = v; } });
const tx = (key) => ({ get: () => S.text[key], set: (v) => { S.text[key] = v; } });
const pct = (v) => Math.round(v * 100) + ' %';
const sec = (v) => v.toFixed(1).replace('.', ',') + ' s';

slider('f-flight', 'Flugzeit', { min: 0.3, max: 12, step: 0.05, fmt: sec, shotBound: true,
  get: () => { const s = shot(); return s ? +(s.flightFrames(S.fps) / S.fps).toFixed(2) : undefined; },
  set: (v) => { const s = shot(); s.land_frame = s.impact_frame + v * S.fps; const l = s.anchor(KIND.LAND); if (l) l.t = null; } });
slider('f-launch', 'Abflug steil', { min: 0, max: 0.95, step: 0.01, fmt: pct, shotBound: true,
  get: () => shot()?.shape.launch_steepness, set: (v) => { shot().shape.launch_steepness = v; } });
slider('f-descent', 'Landung steil', { min: 0, max: 0.95, step: 0.01, fmt: pct, shotBound: true,
  get: () => shot()?.shape.descent_steepness, set: (v) => { shot().shape.descent_steepness = v; } });
slider('f-boost', 'Tempo nach dem Schlag', { min: 0, max: 8, step: 0.1, shotBound: true,
  get: () => shot()?.timing.launch_boost, set: (v) => { shot().timing.launch_boost = v; } });
slider('f-late', 'Tempo beim Abstieg', { min: 0, max: 3, step: 0.05, shotBound: true,
  get: () => shot()?.timing.late_boost, set: (v) => { shot().timing.late_boost = v; } });
slider('f-width', 'Dicke', { min: 1, max: 24, step: 0.5, ...st('width') });
slider('f-taper', 'Verjüngung zum Ball', { min: 0, max: 1, step: 0.05, fmt: pct, ...st('taper') });
slider('f-tail', 'Schweiflänge', { min: 0.1, max: 3, step: 0.05, fmt: sec, get: () => (S.style.mode === 'tail' ? S.style.tail_seconds : undefined), set: (v) => { S.style.tail_seconds = v; } });
slider('f-glow', 'Glow-Stärke', { min: 0, max: 3, step: 0.05, ...st('glow_strength') });
slider('f-glowr', 'Glow-Radius', { min: 0, max: 40, step: 1, ...st('glow_radius') });
slider('f-core', 'Weißer Kern', { min: 0, max: 1, step: 0.05, fmt: pct, ...st('core_highlight') });
slider('f-hold', 'Stehen lassen nach Landung', { min: 0, max: 6, step: 0.1, fmt: sec, ...st('hold_seconds') });
slider('f-fade', 'Ausblenden', { min: 0, max: 4, step: 0.1, fmt: sec, ...st('fade_out_seconds') });
slider('f-opacity', 'Deckkraft', { min: 0.1, max: 1, step: 0.05, fmt: pct, ...st('opacity') });
slider('f-delay', 'Verzögerung', { min: 0, max: 4, step: 0.1, fmt: sec, ...tx('delay_s') });
slider('f-tsize', 'Schriftgröße', { min: 16, max: 120, step: 1, ...tx('size') });
slider('f-boxop', 'Deckkraft der Hinterlegung', { min: 0, max: 1, step: 0.05, fmt: pct, get: () => (S.text.box ? S.text.box_opacity : undefined), set: (v) => { S.text.box_opacity = v; } });

function swatches(id, list, get, set, allowNone) {
  const box = $(id);
  const render = () => {
    const cur = get();
    box.innerHTML = (allowNone ? `<button class="chip${cur == null ? ' on' : ''}" data-c="">wie Linie</button>` : '')
      + list.map((c) => `<button class="swatch${cur && cur.toLowerCase() === c.toLowerCase() ? ' on' : ''}" style="background:${c}" data-c="${c}" aria-label="Farbe ${c}"></button>`).join('')
      + `<input type="color" value="${cur || '#ffffff'}" aria-label="Eigene Farbe">`;
  };
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]'); if (!b) return;
    change(() => { set(b.dataset.c || null); S.presetName = null; });
  });
  box.addEventListener('input', (e) => { if (e.target.type === 'color') { beginEdit(); set(e.target.value); S.presetName = null; draw(); } });
  box.addEventListener('change', (e) => { if (e.target.type === 'color') { commit(); refresh(); } });
  sliders.push(render);
}
swatches('color-swatches', COLORS, () => S.style.color, (c) => { S.style.color = c; });
swatches('glow-swatches', ['#ff2a2a', '#ffd400', '#7fb8ff', '#ffffff', '#C6F432'], () => S.style.glow_color, (c) => { S.style.glow_color = c || null; }, true);
swatches('tcolor-swatches', ['#ffffff', '#0B1528', '#C6F432', '#ffd400', '#ff2a2a'], () => S.text.color, (c) => { S.text.color = c; });

function segment(id, attr, get, set) {
  const box = $(id);
  box.addEventListener('click', (e) => { const b = e.target.closest(`[data-${attr}]`); if (b) set(b.dataset[attr]); });
  sliders.push(() => box.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset[attr] === String(get()))));
}
segment('mode-seg', 'mode', () => S.style.mode, (v) => change(() => { S.style.mode = v; S.presetName = null; }));
segment('trigger-seg', 'trigger', () => S.text.trigger, (v) => change(() => { S.text.trigger = v; }));
segment('tool-seg', 'tool', () => S.tool, (v) => { S.tool = v; S.wizard = null; showWizard(); refresh(); });
segment('range-seg', 'range', () => S.exportRange, (v) => { S.exportRange = v; refresh(); });
segment('res-seg', 'res', () => S.exportRes, (v) => { S.exportRes = +v; refresh(); });

function toggle(id, get, set) {
  const el = $(id);
  el.addEventListener('change', () => change(() => set(el.checked)));
  sliders.push(() => { el.checked = !!get(); });
}
toggle('sw-head', () => S.style.head_dot, (v) => { S.style.head_dot = v; S.presetName = null; });
toggle('sw-shadow', () => S.style.shadow, (v) => { S.style.shadow = v; S.presetName = null; });
toggle('sw-box', () => S.text.box, (v) => { S.text.box = v; });

const POS = { apex: 'Am Apex', land: 'Am Landepunkt', top_left: 'Oben links', top_right: 'Oben rechts', bottom_left: 'Unten links', bottom_right: 'Unten rechts' };
$('pos-chips').innerHTML = Object.entries(POS).map(([k, v]) => `<button class="chip" data-pos="${k}">${v}</button>`).join('');
$('pos-chips').onclick = (e) => {
  const b = e.target.closest('[data-pos]'); if (!b) return;
  change(() => {
    S.text.position = b.dataset.pos;
    S.text.offset = b.dataset.pos === 'land' ? [0, -70] : [0, -60];
  });
};
sliders.push(() => $('pos-chips').querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.pos === S.text.position)));
const QUICK = ['Driver', 'Holz 3', 'Hybrid', '7-Eisen', 'Wedge', '· 150 m'];
$('text-quick').innerHTML = QUICK.map((q) => `<button class="chip" data-q="${q}">${q}</button>`).join('');
$('text-quick').onclick = (e) => {
  const b = e.target.closest('[data-q]'); const s = shot(); if (!b || !s) return;
  const q = b.dataset.q;
  change(() => { s.text = q.startsWith('·') ? (s.text.trim() + ' ' + q).trim() : q; });
};
$('shot-text').addEventListener('focus', beginEdit);
$('shot-text').addEventListener('input', () => { const s = shot(); if (!s) return; beginEdit(); s.text = $('shot-text').value; draw(); });
$('shot-text').addEventListener('change', () => { commit(); refresh(); });

function renderPresets() {
  const own = lsGet(LS_PRESETS, {});
  const all = [...Object.keys(BUILTIN_STYLES), ...Object.keys(own)];
  $('preset-chips').innerHTML = all.map((n) => `<button class="chip${n === S.presetName ? ' on' : ''}" data-preset="${n.replace(/"/g, '&quot;')}">${n}</button>`).join('');
  $('btn-del-preset').hidden = !(S.presetName && own[S.presetName]);
}
$('preset-chips').onclick = (e) => {
  const b = e.target.closest('[data-preset]'); if (!b) return;
  const n = b.dataset.preset, own = lsGet(LS_PRESETS, {});
  const p = BUILTIN_STYLES[n] ? { ...DEFAULT_STYLE, ...BUILTIN_STYLES[n] } : { ...DEFAULT_STYLE, ...own[n] };
  change(() => { S.style = p; }); S.presetName = n; refresh();
};

const TOOL_NOTES = {
  edit: 'Punkte mit dem Finger verschieben (grün = Ball, gelb = Apex, blau = Landung).',
  pin: 'Zu einem Bild im Flug spulen und auf den Ball tippen – der Tracer-Kopf ist dann genau dort. 2–3 Bilder direkt nach dem Schlag reichen meist.',
  point: 'Tippe auf die Kurve, um einen Zusatzpunkt für Draw/Fade einzufügen.',
  corr: 'Bei wackeliger Kamera: im Problem-Bild dorthin tippen, wo der Ball sein soll. Wird zwischen den Bildern weich verteilt.',
};

function refresh() {
  const s = shot();
  // Schlag-Chips
  $('shot-chips').innerHTML = S.shots.map((x, i) => `<button class="chip${x.id === S.sel ? ' on' : ''}" data-shot="${x.id}">Schlag ${i + 1} · ${fmtTime(x.impact_frame / S.fps)}${x.isComplete() ? '' : ' ⚠'}</button>`).join('');
  $('shot-none').hidden = !!s; $('shot-edit').hidden = !s;
  $('tool-note').textContent = TOOL_NOTES[S.tool];
  document.querySelectorAll('.pane[data-pane=curve], .pane[data-pane=text]').forEach((p) => p.classList.toggle('no-shot', !s));
  $('pin-note').hidden = !(s && s.anchors.some((a) => a.t != null));
  if (document.activeElement !== $('shot-text')) $('shot-text').value = s ? s.text : '';
  sliders.forEach((f) => f());
  renderPresets();
  draw();
}
$('shot-chips').onclick = (e) => {
  const b = e.target.closest('[data-shot]'); if (!b) return;
  S.sel = b.dataset.shot; S.wizard = null; showWizard();
  const s = shot(); stop(); seek(s.impact_frame); refresh(); persist();
};

// ------------------------------------------------------------------ Export
let busyCancel = null;
function busy(title, text) { $('busy').hidden = false; $('busy-title').textContent = title; $('busy-text').textContent = text || ''; $('busy-bar').style.width = '0'; }
function busyProgress(p, text) { $('busy-bar').style.width = Math.round(p * 100) + '%'; if (text) $('busy-text').textContent = text; }
function busyDone() { $('busy').hidden = true; busyCancel = null; }
$('busy-cancel').onclick = () => busyCancel && busyCancel();

const baseName = () => S.name.replace(/\.[^.]+$/, '') || 'clip';

async function afterSave(res, label) {
  const share = res.share;
  dialog('Gespeichert', `<p>${label} liegt in <b>${res.where}</b>.</p>`, [
    ...(share ? [{ label: 'Teilen', fn: () => { share(); } }] : []),
    { label: 'OK', primary: true },
  ]);
}

async function exportStill(mime) {
  if (!S.w) return;
  stop(); await seek(S.frame);
  const c = document.createElement('canvas'); c.width = S.w; c.height = S.h;
  const ctx = c.getContext('2d');
  ctx.drawImage(video, 0, 0, S.w, S.h);
  renderOverlay(ctx, { shots: S.shots, frame: S.frame, fps: S.fps, style: S.style, textStyle: S.text, videoW: S.w, videoH: S.h });
  const blob = await new Promise((r) => c.toBlob(r, mime, 0.92));
  if (!blob) { toast('Bild konnte nicht erstellt werden'); return; }
  const ext = mime === 'image/png' ? 'png' : 'jpg';
  try { afterSave(await window.KPMNSave.saveBlob(blob, `${baseName()}_tracer_${S.frame}.${ext}`, mime), 'Das Bild'); } catch (e) { toast(e.message); }
}

function exportProject() {
  const fr = fpsFraction(S.fps);
  const d = {
    format: 'kpmn-tracer-project', format_version: 1, app_version: APP_VERSION,
    source: S.name,
    video: {
      path: S.name, codec: 'unknown', coded_width: S.srcW, coded_height: S.srcH, rotation: 0,
      avg_fps: fr, r_fps: fr, target_fps: fr, is_vfr: false, frame_count_src: S.frames, duration: S.duration,
      start_time: 0, pix_fmt: 'yuv420p', bit_depth: 8, color_transfer: 'bt709', color_primaries: 'bt709',
      color_space: 'bt709', hdr_format: null, has_audio: true, audio_sample_rate: null, frame_intervals_ms: {}, audio_start_time: 0,
    },
    frame_count: S.frames, vfr_mode: 'frames',
    style: { ...S.style }, text_style: { ...S.text, font_family: S.text.font_family === 'system-ui' ? 'Segoe UI' : S.text.font_family },
    shots: S.shots.map((s) => scaledShot(s.toDict(), S.srcW / S.w)), ball_start_hint: null, settings: { created_by: 'KPMN Tracer Mobile' },
  };
  const blob = new Blob([JSON.stringify(d, null, 1)], { type: 'application/json' });
  window.KPMNSave.saveBlob(blob, `${S.name}.kpmntrace.json`, 'application/json')
    .then((r) => afterSave(r, 'Die Projektdatei')).catch((e) => toast(e.message));
}
function scaledShot(d, k) {
  d.anchors.forEach((a) => { a.x *= k; a.y *= k; });
  d.offsets.forEach((o) => { o.dx *= k; o.dy *= k; });
  return d;
}
function fpsFraction(f) {
  const ntsc = { 23.976: '24000/1001', 29.97: '30000/1001', 59.94: '60000/1001', 119.88: '120000/1001' };
  for (const [k, v] of Object.entries(ntsc)) if (Math.abs(f - k) < 0.005) return v;
  return Number.isInteger(f) ? `${f}/1` : `${Math.round(f * 1000)}/1000`;
}

async function importProject(file) {
  let d;
  try { d = JSON.parse(await file.text()); } catch (e) { toast('Keine gültige JSON-Datei'); return; }
  if (d.format !== 'kpmn-tracer-project') { toast('Das ist keine KPMN-Tracer-Projektdatei'); return; }
  if (!S.file) { pendingImport = d; toast('Jetzt das passende Video auswählen', 4000); openVideo(); return; }
  beginEdit(); applyProject(d); commit(); refresh(); toast('Projekt übernommen');
}
function applyProject(d) {
  if (d.style) S.style = { ...DEFAULT_STYLE, ...d.style };
  if (d.text_style) S.text = { ...DEFAULT_TEXT_STYLE, ...d.text_style, font_family: 'system-ui' };
  // Desktop-Koordinaten liegen in Anzeigepixeln des Originals – bei anderer Auflösung skalieren
  const vw = d.video ? ((d.video.rotation === 90 || d.video.rotation === 270) ? d.video.coded_height : d.video.coded_width) : S.w;
  const sx = vw ? S.w / vw : 1;
  const src = d.video && d.video.target_fps ? frac(d.video.target_fps) : S.fps;
  const fr = src ? S.fps / src : 1;
  S.shots = (d.shots || []).map((x) => {
    const s = Shot.fromDict(x);
    s.anchors.forEach((a) => { a.x *= sx; a.y *= sx; if (a.t != null) a.t *= fr; });
    s.offsets.forEach((o) => { o.dx *= sx; o.dy *= sx; o.frame = Math.round(o.frame * fr); });
    s.impact_frame = Math.round(s.impact_frame * fr); if (s.land_frame != null) s.land_frame *= fr;
    return s;
  });
  S.sel = S.shots[0]?.id ?? null;
  if ((d.shots || []).some((x) => x.camera && x.camera.mode === 'tracked')) toast('Hinweis: Kamera-Tracking aus der Desktop-App wird mobil nicht verwendet', 4500);
}
const frac = (v) => { if (typeof v === 'number') return v; const [a, b] = String(v).split('/').map(Number); return b ? a / b : a; };

// Video mit eingebranntem Tracer: Echtzeit-Aufnahme (Canvas + Ton) mit MediaRecorder
let audioGraph = null;
function ensureAudio() {
  if (audioGraph) return audioGraph;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try {
    const ctx = new AC();
    const src = ctx.createMediaElementSource(video);
    const speaker = ctx.createGain();
    src.connect(speaker); speaker.connect(ctx.destination);
    const dest = ctx.createMediaStreamDestination();
    src.connect(dest);
    audioGraph = { ctx, speaker, dest };
  } catch (e) { audioGraph = null; }
  return audioGraph;
}
function pickMime() {
  const c = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4',
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return c.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

async function exportVideo() {
  if (!S.w) return;
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) { toast('Video-Export wird auf diesem Gerät nicht unterstützt – Bild-Export geht.', 4500); return; }
  stop();
  let a = 0, b = S.frames - 1;
  if (S.exportRange === 'shots') {
    if (!S.shots.length) { toast('Noch kein Schlag angelegt'); return; }
    const end = Math.max(...S.shots.map((s) => s.impact_frame + s.flightFrames(S.fps) + (S.style.hold_seconds + S.style.fade_out_seconds + 0.3) * S.fps));
    a = Math.max(0, Math.min(...S.shots.map((s) => s.impact_frame)) - Math.round(S.fps));
    b = Math.min(S.frames - 1, Math.ceil(end));
  }
  const short = Math.min(S.w, S.h);
  const scale = S.exportRes && short > S.exportRes ? S.exportRes / short : 1;
  const W = Math.round(S.w * scale / 2) * 2, H = Math.round(S.h * scale / 2) * 2;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const mime = pickMime();
  const stream = c.captureStream(Math.min(60, Math.round(S.fps)));
  const ag = ensureAudio();
  if (ag) { try { await ag.ctx.resume(); } catch (e) { /* ohne Ton */ } ag.dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t)); }
  const bps = Math.round(Math.min(40e6, W * H * Math.min(60, S.fps) * 0.12));
  let rec;
  try { rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: bps, audioBitsPerSecond: 160000 }); } catch (e) { toast('Aufnahme konnte nicht gestartet werden'); return; }
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  let cancelled = false;
  busy('Video wird erstellt …', `${W}×${H} · läuft in Echtzeit`);
  window.KPMNAndroid?.keepAwake?.(true);
  await seek(a);
  const startT = a / S.fps, endT = (b + 1) / S.fps;
  const drawFrame = (t) => {
    const f = Math.min(S.frames - 1, Math.floor(t * S.fps + 0.01));
    ctx.drawImage(video, 0, 0, W, H);
    renderOverlay(ctx, { shots: S.shots, frame: f, fps: S.fps, style: S.style, textStyle: S.text, videoW: S.w, videoH: S.h, k: W / S.w });
    busyProgress((t - startT) / (endT - startT), `${W}×${H} · ${fmtTime(t - startT)} von ${fmtTime(endT - startT)}`);
  };
  drawFrame(video.currentTime);
  const finished = new Promise((resolve) => { rec.onstop = resolve; });
  if (ag) ag.speaker.gain.value = 0;
  rec.start(1000);
  let ended = false;
  const finish = () => { if (ended) return; ended = true; video.pause(); if (rec.state !== 'inactive') rec.stop(); };
  busyCancel = () => { cancelled = true; finish(); };
  video.addEventListener('ended', finish, { once: true });
  const tick = (now, meta) => {
    if (ended) return;
    const t = meta ? meta.mediaTime : video.currentTime;
    if (t >= endT - 0.5 / S.fps) { drawFrame(t); finish(); return; }
    drawFrame(t);
    if (hasRVFC) video.requestVideoFrameCallback(tick); else requestAnimationFrame(() => tick());
  };
  try { await video.play(); } catch (e) { finish(); }
  if (hasRVFC) video.requestVideoFrameCallback(tick); else requestAnimationFrame(() => tick());
  await finished;
  if (ag) ag.speaker.gain.value = 1;
  window.KPMNAndroid?.keepAwake?.(false);
  stream.getTracks().forEach((t) => { if (t.kind === 'video') t.stop(); });
  busyDone();
  await seek(Math.floor(video.currentTime * S.fps));
  if (cancelled) { toast('Export abgebrochen'); return; }
  const type = (rec.mimeType || mime || 'video/webm').split(';')[0];
  const blob = new Blob(chunks, { type });
  if (!blob.size) { toast('Es wurde nichts aufgenommen'); return; }
  const ext = type.includes('mp4') ? 'mp4' : 'webm';
  busy('Speichern …', `${(blob.size / 1048576).toFixed(1).replace('.', ',')} MB`);
  try {
    const res = await window.KPMNSave.saveBlob(blob, `${baseName()}_tracer.${ext}`, type);
    busyDone(); afterSave(res, 'Das Video');
  } catch (e) { busyDone(); toast(e.message); }
}

// ------------------------------------------------------------------ Start
window.addEventListener('pagehide', () => { if (S.file) lsSet(projKey(), savedState()); });
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
// Für automatische Tests: Zustand von außen erreichbar
window.__kpmn = { S, seek, refresh, place, actions, loadVideo };
refresh();
