(() => {
'use strict';

const $ = (s, c = document) => c.querySelector(s);
// The page speaks the language of its document: German at /, English at /en/. Its files lie beside this script.
const EN = /^en/i.test(document.documentElement.lang), T = (de, en) => (EN ? en : de);
const ASSETS = document.currentScript && document.currentScript.src ? new URL('../', document.currentScript.src).href : 'assets/';
const $$ = (s, c = document) => [...c.querySelectorAll(s)];
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => t * t * (3 - 2 * t);
const sstep = (a, b, x) => smooth(clamp((x - a) / (b - a)));
const easeIO = t => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
const fract = x => x - Math.floor(x);
let RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const FINE = matchMedia('(hover:hover) and (pointer:fine)').matches;
/* How much this device can be asked to do.
   2  everything.
   1  light: fewer pixels, shorter shadows, no net of light in the water, less grass.
   0  a still: the beach is drawn once, complete, and again only when the page is scrolled. Nothing moves.
   A first guess comes from what the device says about itself; after that the frame rate decides (see render()).
   Adding ?q=0, ?q=1 or ?q=2 to the address forces one, for looking at them. */
const TIER = { level: 2, forced: false };
{
  const mem = navigator.deviceMemory || 8, cores = navigator.hardwareConcurrency || 8, q = new URLSearchParams(location.search).get('q');
  const small = matchMedia('(pointer:coarse)').matches || Math.min(screen.width, screen.height) < 600;
  if (q !== null && /^[012]$/.test(q)) { TIER.level = +q; TIER.forced = true; }
  else if (mem <= 2 || cores <= 2) TIER.level = 0;
  else if (small || mem <= 4 || cores <= 4 || (navigator.connection && navigator.connection.saveData)) TIER.level = 1;
}
const still = () => { TIER.level = 0; RM = true; document.documentElement.classList.add('is-still'); };   // a still does not move
if (TIER.level === 0) still();
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

const S = {
  vw: innerWidth, vh: innerHeight,
  sy: scrollY, ss: scrollY, vel: 0,
  mx: innerWidth * .5, my: innerHeight * .5, pv: 0, pk: 0, pdy: 0, ptr: false, pmov: 0, pstill: 0, lastAct: performance.now(),
  t: 0, intro: 0, ready: false, readyAt: 0,
};

/* The same value noise as in the shaders, so JS knows where the water is. */
function hash2(x, y) { let px = fract(x * .1031), py = fract(y * .1030); const d = px * (py + 33.33) + py * (px + 33.33); px += d; py += d; return fract((px + py) * py); }
function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y); let fx = x - ix, fy = y - iy; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  return lerp(lerp(hash2(ix, iy), hash2(ix + 1, iy), fx), lerp(hash2(ix, iy + 1), hash2(ix + 1, iy + 1), fx), fy);
}

/* Sun: low, from the upper left. It sinks a little as the page goes on. */
const SUN = { lx: -.6, ly: .8, el: .34 };

/* ═══════════════ Controller ═══════════════
   Scrolling and pointer movement disturb one second-order system (ω = 6, ζ = 0.4).
   At the fourth step that history is scratched into the sand as a curve: the real one, not a drawn one. */
const C = { x: 0, v: 0, hist: new Float32Array(240), head: 0, acc: 0, quiet: 0, watch: false };
function stepCtrl(dt, kick) {
  C.v += kick;
  const n = Math.max(1, Math.ceil(dt / .008)), h = dt / n;
  for (let i = 0; i < n; i++) { C.v += (-36 * C.x - 4.8 * C.v) * h; C.x += C.v * h; }
  C.x = clamp(C.x, -1.4, 1.4);
  C.acc += dt;
  while (C.acc >= 1 / 60) { C.acc -= 1 / 60; C.head = (C.head + 1) % 240; C.hist[C.head] = C.x; }
  if (Math.abs(C.x) < .012 && Math.abs(C.v) < .05) C.quiet += dt; else C.quiet = 0;
}
const sampleAt = u => C.hist[(C.head - Math.round(u * 239) + 480) % 240];

/* ═══════════════ The marble's little brain: a fruit fly's ═══════════════
   Bernd steers the way a fruit fly steers. In the fly's central complex a ring of eight columns (E-PG) holds the
   heading as one bump of activity, a second ring (FC2) holds where the goal lies, and PFL3 neurons on each side read
   the heading shifted by 45° to their side together with the goal: the side that sees the goal closer fires more, and
   the difference is the turn. Five feelers ahead stand for the fly's looming detectors: what comes close on one side
   turns it to the other. The descending neurons smooth the turn, so that none starts or stops at once.
   A small mushroom body spreads what it senses (the feelers, where the goal lies and how far, and how it is turning
   just now) over 200 Kenyon cells, of which only the most active tenth fire. What each of them says towards turning
   it has from birth: those weights were worked out beforehand, on the ways this very page asks of it at six window
   sizes and on made-up beaches (tools/fly/build.mjs; the page's own code is what is run there).
   And it goes on learning. When it touches something, dopamine strengthens what the cells that fired just before say
   towards turning away from it. That is kept in this browser, from one visit to the next; unused, it fades over a
   while of rolling, back to what it was born with. Nothing leaves the browser. */
const FLY = (() => {
  const G = { cx: .6857, th: .8679, loom: .2407, pow: 2.7149, front: 4.3488, sharp: 6.1004, keep: 1.091, mb: .2, lr: 1.0135 };
  const WH = [-1, -.45, 0, .45, 1], REACH = 240, TAU = .16, NKC = 200, TOP = 20, NS = 9, KEY = 'bernd-fly-2';
  const COL = Array.from({ length: 8 }, (_, i) => i * Math.PI / 4);
  // the Kenyon cells: each listens to three senses, with a sign and a threshold; always the same ones, so what was learnt fits
  let sd = 20240917; const rnd = () => { sd = (sd * 1664525 + 1013904223) >>> 0; return sd / 4294967296; };
  const pick = new Uint8Array(NKC * 3), sgn = new Float32Array(NKC * 3), thr = new Float32Array(NKC);
  for (let k = 0; k < NKC; k++) { for (let j = 0; j < 3; j++) { pick[k * 3 + j] = Math.floor(rnd() * NS); sgn[k * 3 + j] = rnd() < .5 ? -1 : 1; } thr[k] = .2 + .6 * rnd(); }
  // born with: what each Kenyon cell says towards turning (to larger angles), in 64ths
  const D0 = Float32Array.from(atob('ARX/AQ/rBPsGDQUC+wEF9QwEAQT9AAP8+AcMC/H/AAYC+Pb3Dfv6//zzCAYCHQoK+wvvC/oD//kH/vwB8uIAAf0I9vn0CxEMDv8JD/0ABf8C9wcECPP8BAr/Av4K+en4/wD5BAb87O4CBffz+gADDQj//P4CBgPw+vn7+BL87Q/+//gFBP4A8/ARBv7y9gLtCQbzDPoIAAT+/v8CBQUTA/4BFAP1A/gB9gH0/QD5/f77/xT68gIEDAD8CPT/A/gEAw4FCfv//fk='), c => (c.charCodeAt(0) << 24 >> 24) / 64);
  // What its hand knows: ornaments, each a row of weights. One ring of an ornament is a sum of four wave shapes round the
  // circle (round · pointed or fat · arches · in twos); the row says how much of each, and how the rings follow one another.
  // Columns: the four weights | power of the pointed shape | depth and number of slow swells | twist from ring to ring (in
  // half petals) | petals doubling outwards | inner rings smaller by | ring spacing (× depth) | fixed depth in px (0: sized
  // to the room) | squareness | how wide a petal is for its depth (0: any number of petals in the range) | petals from, to |
  // rings from, to | deepest, px (for a stone of radius 15; a larger one draws everything larger)
  const HAND = [
    [1, 0, 0, 0, 1, 0, 2, 1, 0, .22, .62, 0, 0, 2.2, 6, 30, 2, 3, 44],        // a wreath of petals, row behind row
    [0, 1, 0, 0, .78, 0, 2, 1, 0, .25, .66, 0, 0, 2.2, 6, 26, 2, 3, 46],      // a lotus
    [1, 0, 0, 0, 1, 0, 2, 0, 0, 0, 0, .01, 0, 0, 2, 2, 2, 3, 1],              // the plain rings of a raked garden
    [1, 0, 0, 0, 1, 0, 2, 1, 0, 0, 2.6, 0, 0, 3.6, 8, 48, 2, 3, 16],          // ripples
    [0, 0, 1, 0, 1, 0, 2, 1, 0, 0, 1, 0, 0, 3.2, 8, 40, 2, 3, 30],            // scales, like the tiles of a roof
    [.6, 0, 0, .4, 1, 0, 2, 1, 0, .2, .7, 0, 0, 3.2, 5, 20, 1, 2, 42],        // blossom: broad petals with a notch
    [0, 1, 0, 0, 1.7, 0, 2, 1, 0, .45, 0, 0, 0, 2.6, 8, 30, 2, 2, 40],        // a sun: long rays, and short ones between
    [0, 1, 0, 0, 4.5, 0, 2, 1, 0, .5, 0, 0, 0, 0, 8, 8, 2, 2, 50],            // a compass rose: eight long points, and eight short ones between
    [1, 0, 0, 0, 1, 0, 2, 1, 0, 0, 0, 0, 0, 4.4, 6, 40, 2, 2, 30],            // a rope: two strands crossing
    [1, 0, 0, 0, 1, 0, 2, .667, 0, 0, 0, 0, 0, 5.2, 6, 36, 3, 3, 32],         // a plait of three
    [1, 0, 0, 0, 1, .8, 4, 1, 0, 0, 1.7, 0, 0, 3.4, 8, 44, 2, 3, 24],         // a shell: ripples that swell and ebb
    [.5, .5, 0, 0, .8, 0, 2, 0, 1, 0, 1.12, 0, 0, 2.6, 3, 8, 2, 3, 42],       // a mandala: twice the petals with every ring
    [0, 0, 1, 0, 1, 0, 2, 0, 0, 0, 1.2, 0, 0, 2.8, 8, 30, 1, 1, 36],          // an arcade of round arches
    [1, 0, 0, 0, 1, 0, 2, .667, 0, 0, .5, 0, 0, 4.2, 6, 24, 3, 3, 30],        // three waves, each a third further round
    [.35, .65, 0, 0, 1.5, 0, 2, 1, 0, .3, .8, 0, 0, 2.4, 6, 24, 2, 3, 44],    // buds, growing outwards
    [1, 0, 0, 0, 1, 0, 2, 1, 0, 0, 1.6, 0, .55, 4, 8, 30, 1, 1, 20],          // a gear wheel
    [0, 1, 0, 0, .8, 0, 2, 1, 0, 0, 2.4, 0, 0, 3.4, 8, 48, 1, 2, 16],         // a string of beads
    [.7, 0, .3, 0, 1, .45, 5, 1, 0, 0, .7, 0, 0, 2.6, 10, 30, 2, 3, 42],      // petals that breathe: every few of them larger
    [1, 0, 0, 0, 1, 0, 2, 0, 0, 0, 1.5, 0, 0, 3.6, 8, 36, 2, 3, 22],          // waves raked side by side
  ];
  const wL = new Float32Array(NKC), wR = new Float32Array(NKC), elig = new Float32Array(NKC), act = new Float32Array(NKC), tmp = new Float32Array(NKC);
  const sense = new Float32Array(NS), mem = { lessons: 0, visits: 0, dirty: true, last: -1e9, order: null, next: 0 };
  try { const m = JSON.parse(localStorage.getItem(KEY) || 'null'); if (m && m.L && m.L.length === NKC) { wL.set(m.L); wR.set(m.R); mem.lessons = m.lessons || 0; mem.visits = m.visits || 0; if (Array.isArray(m.o) && m.o.length === HAND.length) { mem.order = m.o; mem.next = m.n || 0; } } } catch {}
  mem.visits++;
  let om = 0, lastStep = -1e9;
  // five feelers: how far ahead, as a share of their reach, is the nearest thing (boxes grown by the marble's own size)
  function feel(X, Y, h, m, boxes, w) {
    for (let k = 0; k < 5; k++) {
      let dx = Math.cos(h + WH[k]), dy = Math.sin(h + WH[k]), best = REACH;
      if (Math.abs(dx) < 1e-6) dx = 1e-6; if (Math.abs(dy) < 1e-6) dy = 1e-6;
      for (const o of boxes) {
        if (o.off) continue;
        const ax = (o.x - m - X) / dx, bx = (o.x + o.w + m - X) / dx, ay = (o.y - m - Y) / dy, by = (o.y + o.h + m - Y) / dy;
        const tn = Math.max(Math.min(ax, bx), Math.min(ay, by)), tf = Math.min(Math.max(ax, bx), Math.max(ay, by));
        if (tf >= Math.max(tn, 0)) best = Math.min(best, Math.max(tn, 0));
      }
      w[k] = best / REACH;
    }
  }
  const bump = (ang, i) => Math.max(Math.cos(ang - COL[i]), 0);
  // how fast to turn (rad/s, towards larger angles) when heading h, with the point it is making for in direction gd, far px away
  function step(h, gd, wh, dt, far) {
    const now = performance.now(); if (now - lastStep > 250) { om = 0; elig.fill(0); } lastStep = now;
    let right = 0, left = 0;                                       // PFL3, right and left
    for (let i = 0; i < 8; i++) { const g = bump(gd, i); right += Math.max(bump(h + Math.PI / 4, i) + g - G.th, 0); left += Math.max(bump(h - Math.PI / 4, i) + g - G.th, 0); }
    const near = k => Math.pow(1 - wh[k], G.pow);                 // looming
    // straight ahead: towards the more open side, and once it has begun to turn it stays with that side (no dithering)
    let cmd = G.cx * (right - left) - G.loom * (near(3) + near(4) - near(0) - near(1)) + G.front * near(2) * Math.tanh(G.sharp * (wh[4] - wh[0]) + G.keep * om + .02);
    const rel = gd - h; sense.set(wh); sense[5] = Math.sin(rel); sense[6] = Math.cos(rel); sense[7] = Math.min(far / REACH, 1); sense[8] = om / 3.2;
    for (let k = 0; k < NKC; k++) { let a = -thr[k]; for (let j = 0; j < 3; j++) a += sense[pick[k * 3 + j]] * sgn[k * 3 + j]; act[k] = a; }
    tmp.set(act); tmp.sort(); const cut = Math.max(tmp[NKC - TOP], 0);   // the APL neuron: only the most active tenth fire
    const ke = Math.exp(-dt / .6), fade = Math.exp(-dt / 600); let mb = 0;
    for (let k = 0; k < NKC; k++) {
      const on = act[k] >= cut && act[k] > 0 ? 1 : 0; elig[k] = elig[k] * ke + on;
      if (on) mb += D0[k] + wR[k] - wL[k];
      wL[k] *= fade; wR[k] *= fade;
    }
    cmd += G.mb * mb;
    om += (3.2 * Math.tanh(cmd) - om) * (1 - Math.exp(-dt / TAU));   // no turn starts or stops at once
    return om;
  }
  // it touched something: on its left (side > 0) or right (side < 0). Dopamine: what fired just before turns it away next time.
  function punish(side) {
    const now = performance.now(); if (now - mem.last < 400) return; mem.last = now;
    const lr = G.lr * .05;
    for (let k = 0; k < NKC; k++) if (elig[k] > .01) { if (side > 0) wR[k] = Math.min(2, wR[k] + lr * elig[k]); else wL[k] = Math.min(2, wL[k] + lr * elig[k]); }
    mem.lessons++; mem.dirty = true;
  }
  // A new ornament for a band of sand `band` px deep: the next of what its hand knows — in an order of its own, which it
  // keeps from visit to visit, so that it does not repeat itself — with its weights a little different every time.
  function ornament(band, br) {
    if (!mem.order) { mem.order = HAND.map((_, i) => i); for (let i = mem.order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [mem.order[i], mem.order[j]] = [mem.order[j], mem.order[i]]; } }
    let h = null;
    for (let k = 0; k < HAND.length && !h; k++) { const q = HAND[mem.order[mem.next++ % HAND.length]]; if (band >= (q[11] ? 2.3 * br : 13 * br / 15 * (1 + (q[16] - 1) * q[10]) / .86)) h = q; }   // … that fits the room
    return shape(h || HAND[0]);
  }
  function shape(h) {
    mem.dirty = true; const kind = HAND.indexOf(h);
    const jit = v => v * (.9 + .2 * Math.random()), W = [jit(h[0]), jit(h[1]), jit(h[2]), jit(h[3])], P = jit(h[4]);
    // the range of the sum, so that a petal's deepest point is 1 and its shallowest 0
    let lo = 1e9, hi = -1e9;
    for (let i = 0; i < 96; i++) { const t = i * 6.2832 / 96, c = .5 - .5 * Math.cos(t), sh = Math.sin(.5 * t), f = W[0] * c + W[1] * Math.pow(c + .012, P) + W[2] * Math.sqrt(sh * sh + .2) + W[3] * (.5 - .5 * Math.cos(2 * t)); lo = Math.min(lo, f); hi = Math.max(hi, f); }
    const rg = Math.max(hi - lo, 1e-3), g = 1 + 1.4 * h[12];                    // square waves: steeper, and cut off flat
    return { W, V: [P, h[5], h[5] ? h[6] + Math.floor(Math.random() * 2) : 2, h[7]], dbl: h[8], G: h[9], dk: h[10], flat: h[11], sq: h[12], asp: h[13] * (.9 + .28 * Math.random()), nLo: h[14], nHi: h[15],
      L: h[16] + Math.floor(Math.random() * (h[17] - h[16] + 1)), Amax: h[18], off: lo + rg * (.5 - .5 / g), scl: g / rg, kind };
  }
  function save() {
    if (!mem.dirty) return; mem.dirty = false;
    try { localStorage.setItem(KEY, JSON.stringify({ L: Array.from(wL, v => Math.round(v * 1000) / 1000), R: Array.from(wR, v => Math.round(v * 1000) / 1000), lessons: mem.lessons, visits: mem.visits, o: mem.order, n: mem.next })); } catch {}
  }
  addEventListener('pagehide', save);
  setInterval(() => { mem.dirty = mem.dirty || mem.lessons > 0; save(); }, 20000);
  return { feel, step, punish, save, ornament, shape, hand: HAND, reset: () => { om = 0; elig.fill(0); }, whiskers: new Float32Array(5), get lessons() { return mem.lessons; }, get visits() { return mem.visits; } };
})();

/* ═══════════════ Swash ═══════════════
   A thin sheet of water runs up the beach from the top of the page and drains
   back. The front follows the ballistic swash model: it decelerates uniformly on
   the way up and accelerates on the way back, so its position is a parabola in
   time. Run-up heights differ from wave to wave. */
const WAVE = { on: false, y: 0, u: 0, seed: .37, t0: 0, max: 0, up: 2.3, hold: .35, down: 6.2, next: 6.5, laps: 0, need: 2.4 };   // u: how fast the sheet moves (px/s, + up the beach)
function stepWave(t) {
  if (!S.ready) return;
  if (!WAVE.on) {
    // the sea leaves the circle alone until the stone has been round it two or three times
    if (t > WAVE.next && S.sy < S.vh * .9 && !RM && WAVE.laps >= WAVE.need) {
      WAVE.on = true; WAVE.t0 = t; WAVE.seed = Math.random();
      WAVE.max = S.vh * (Math.random() < .6 ? .62 + Math.random() * .12 : .34 + Math.random() * .16);
    }
    WAVE.y = 0; WAVE.u = 0; return;
  }
  const s = t - WAVE.t0;
  if (s < WAVE.up) { const k = 1 - s / WAVE.up; WAVE.y = WAVE.max * (1 - k * k); WAVE.u = WAVE.max * 2 * k / WAVE.up; }
  else if (s < WAVE.up + WAVE.hold) { WAVE.y = WAVE.max; WAVE.u = 0; }
  else { const k = (s - WAVE.up - WAVE.hold) / WAVE.down; WAVE.y = WAVE.max * (1 - k * k); WAVE.u = -WAVE.max * 2 * k / WAVE.down; }
  if (s > WAVE.up + WAVE.hold + WAVE.down) { WAVE.on = false; WAVE.y = 0; WAVE.u = 0; WAVE.next = t + 9 + Math.random() * 8; WAVE.laps = 0; WAVE.need = 2 + Math.random(); }
}
function frontY(x, t) {   // document px; mirrors the GLSL
  const lob = .8 + .32 * vnoise(x * .0031 + WAVE.seed * 17, WAVE.seed * 3.1);
  const reach = lerp(.56, 1, sstep(.3, .8, x / S.vw));
  return WAVE.y * lob * reach + 16 * (vnoise(x * .017, t * .33 + WAVE.seed * 9) - .5) + 5 * (vnoise(x * .07 + 3, t * .7) - .5);
}
const waterAt = (x, yDoc, t) => (WAVE.on ? frontY(x, t) - yDoc : -1e3);

/* ═══════════════ Sand ═══════════════
   Three passes per frame:
   1 TRACKS  persistent maps, scrolled with the document in whole texels:
             R displacement (grooves and rims), G wetness, B foam left behind.
             A finger or the stone digs a groove and throws up rims; walls steeper
             than the angle of repose slide; wind heals slowly; water levels it.
   2 HEIGHT  dune swell + wind ripples (procedural, document space) + tracks
             (circles, snail and headings are in the tracks) + the stones' hollows.
   3 SHADE   normals from the height map, grain detail, a low sun with shadows
             ray-marched through the height map, cavity occlusion, pine shadows,
             the water sheet with foam, wet sand, and the amber with its shadow
             and caustic. */
function initSand() {
  const canvas = $('#sand');
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  { const dbg = gl.getExtension('WEBGL_debug_renderer_info'), name = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    if (!TIER.forced && /swiftshader|llvmpipe|software|basic render/i.test(name)) still(); }   // no graphics card behind it: a still is all it can do well
  if (!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) return null;

  const VS = `#version 300 es
in vec2 a; void main(){ gl_Position = vec4(a,0.,1.); }`;

  const NOISE = `
float hash(vec2 p){ p = fract(p*vec2(.1031,.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y)*p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3. - 2.*f);
  return mix(mix(hash(i), hash(i + vec2(1.,0.)), f.x), mix(hash(i + vec2(0.,1.)), hash(i + vec2(1.,1.)), f.x), f.y); }
vec3 permute(vec3 x){ return mod(((x*34.)+1.)*x, 289.); }
float sn(vec2 v){
  const vec4 C = vec4(.211324865405187,.366025403784439,-.577350269189626,.024390243902439);
  vec2 i = floor(v + dot(v, C.yy)); vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.,0.) : vec2(0.,1.);
  vec4 x12 = x0.xyxy + C.xxzz; x12.xy -= i1;
  i = mod(i, 289.);
  vec3 p = permute(permute(i.y + vec3(0., i1.y, 1.)) + i.x + vec3(0., i1.x, 1.));
  vec3 m = max(.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.);
  m = m*m; m = m*m;
  vec3 x = 2.*fract(p*C.www) - 1.; vec3 h = abs(x) - .5; vec3 ox = floor(x + .5); vec3 a0 = x - ox;
  m *= 1.79284291400159 - .85373472095314*(a0*a0 + h*h);
  vec3 g; g.x = a0.x*x0.x + h.x*x0.y; g.yz = a0.yz*x12.xz + h.yz*x12.yw;
  return 130.*dot(m, g);
}`;

  const WATER = `
uniform vec4 uWave;   // front run-up (document px), seed, time, active
uniform float uVw;
float frontY(float x){
  float lob = .8 + .32*vnoise(vec2(x*.0031 + uWave.y*17., uWave.y*3.1));
  float reach = mix(.56, 1., smoothstep(.3, .8, x/uVw));
  return uWave.x*lob*reach + 16.*(vnoise(vec2(x*.017, uWave.z*.33 + uWave.y*9.)) - .5) + 5.*(vnoise(vec2(x*.07 + 3., uWave.z*.7)) - .5);
}`;

  /* What the page's text stands on: brass plates, engraved, fixed on brick lecterns that stand in the sand exactly where
     the text is — and little brick walls between the sections.
     Used by HEIGHT (so that they cast real shadows and sand collects along them) and by SHADE (what they are made of). */
  const STONE = `
uniform vec4 uSt[12];    // x, y of the top left corner (screen css px), width, height
uniform int uStN;
uniform vec4 uStT[12];   // kind (1 brick lectern with a brass plate, 2 low brick wall), a number of its own, how far the plate is set in
vec3 gPlate;             // set by stoneAt on brass: where on the plate (0…1 both ways), and which plate
float swell(vec2 p){ return 15.*sn(p*.00105 + 3.1) + 6.*sn(p*.0029 - 7.3); }
float sdBox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
// Brick from above: courses in bond with a joint between; none lies quite like the next, corners are chipped.
// x: how far inside a brick (< 0: in the joint) · y: a number per brick · z: how much higher or lower it lies
vec3 brick(vec2 l, float depth, float tall, float seed, vec2 Pd){
  float n = max(1., floor(depth/tall + .5)), bh = depth/n, bw = bh*2.14;
  float row = clamp(floor(l.y/bh), 0., n - 1.), off = .5*mod(row + floor(seed*7.), 2.), col = floor(l.x/bw + off);
  float id = hash(vec2(col, row) + seed*31.7);
  return vec3(-sdBox(l - vec2((col - off + .5)*bw, (row + .5)*bh), vec2(bw, bh)*.5 - 1.3, 1.5), id, 1.6*(id - .5) - 1.1*smoothstep(.62, .9, vnoise(Pd*.21 + id*9.)));
}
// What stands at P. x: its top above the dune · y: 0 sand, 1 brass, 2 brick, 3 joint · z: a number per brick (brass: screw head) ·
// w: distance to its edge in px (on brass: to the edge of the plate; outside < 0; far away -99)
vec4 stoneAt(vec2 P, vec2 Pd, float reach){
  vec4 res = vec4(0., 0., 0., -99.);
  for(int i = 0; i < 12; i++){
    if(i >= uStN) break;
    vec4 s = uSt[i]; vec3 T = uStT[i].xyz;
    vec2 hb = s.zw*.5, q = P - s.xy - hb;
    if(abs(q.x) > hb.x + reach || abs(q.y) > hb.y + reach) continue;
    vec2 l = P - s.xy;
    if(T.x < 1.5){
      // a lectern: a block of brick standing in the sand, its top sloping towards the reader, a brass plate screwed on
      float dw = -sdBox(q, hb, 1.5);
      if(dw > res.w){
        res.w = dw; res.z = 2.;
        if(dw > 0.){
          float top = 18. + 10.*(1. - l.y/s.w);
          vec2 hp = hb - T.z;
          float dp = -(sdBox(q, hp, 2.5) + .5*(vnoise(Pd*.06 + T.y) - .5));
          if(dp > 0.){
            gPlate = vec3((q + hp)/(2.*hp), float(i));
            // four slotted screws hold the larger plates; no two slots point the same way
            vec2 sv = abs(q) - (hp - 13.); float sl = length(sv), screw = (hp.x > 70. && hp.y > 28.) ? smoothstep(5.8, 4.6, sl) : 0.;
            float sa = hash(vec2(T.y*13. + sign(q.x)*2., sign(q.y)*5.))*3.14159;
            float slot = screw*smoothstep(1.25, .45, abs(dot(sv*sign(q), vec2(cos(sa), sin(sa)))));
            res = vec4(top + 2.4*smoothstep(0., 1.6, dp) + 1.5*screw*(1. - .25*sl*sl/30.) - 1.6*slot, 1. + .25*slot, screw + (hp.y > 28. ? 2. : 0.), dp);   // y: + .25 in a slot · z: screw head, + 2 on the larger plates
          } else {
            vec3 bk = brick(l, s.w, 13.5, T.y, Pd);
            res.xyz = vec3(top + bk.z*.5 - 2.2*(1. - smoothstep(0., 1.3, bk.x)), bk.x > 0. ? 2. : 3., bk.y);
          }
        }
      }
    } else {
      // a low wall between two parts of the beach; its far end has lost a brick or two
      float n = max(1., floor(s.w/29. + .5)), bw = s.w/n*2.14, row = clamp(floor(l.y/(s.w/n)), 0., n - 1.);
      float trim = floor(hash(vec2(T.y, row + 3.))*2.6)*bw*.5;
      float d = -sdBox(q + vec2(trim*.5, 0.), vec2(hb.x - trim*.5, hb.y), 1.);
      if(d > res.w){
        res.w = d; res.z = 2.;
        if(d > 0.){
          vec3 bk = brick(l, s.w, 29., T.y, Pd);
          res.xyz = vec3(mix(12.6, 15., smoothstep(0., 1.3, bk.x)) + bk.z, bk.x > 0. ? 2. : 3., bk.y);
        }
      }
    }
  }
  return res;
}`;

  /* What the sea leaves behind: pebbles, cockles, mussels, driftwood. Each is a height field of its own, so it
     casts a real shadow (HEIGHT) and is lit by its own shape (SHADE). */
  const THINGS = `
uniform vec4 uOb[24];    // x, y (screen css px), size (px, half its length), turn (rad)
uniform int uObN;
uniform vec4 uObT[24];   // kind (1 pebble, 2 cockle, 3 mussel, 4 driftwood, 5 gear, 6 hard disk, 7 circuit board, 8 resistor, 9 chip),
                         // a number of its own, how slender (a gear: how many teeth), which stone (a gear: 1 brass, 0 steel)
float thH(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7)))*43758.5453); }
float thBank = 0.;       // sand piled against the things here (px); set by thingAt
vec2 thLocal = vec2(0.); // where on the uppermost thing this point is, in its own frame (px), so its grain moves and turns with it
// how far outside a thing a point is, in its own units (negative inside); rough, it only has to say where sand piles up
float thingSd(float k, vec2 l, float z){
  if(k < 1.5) return (length(l/vec2(1., z)) - 1.)*min(1., z);
  if(k < 2.5) return length(l + vec2(0., .05)) - .88;
  if(k < 3.5) return (length(l/vec2(1., z*.85)) - 1.)*z*.85;
  if(k < 4.5) return length(vec2(max(abs(l.x) - .95, 0.), l.y)) - z;
  if(k < 5.5) return length(l) - .97;
  if(k > 7.5 && k < 8.5) return length(vec2(max(abs(l.x) - .45, 0.), l.y)) - .17;
  vec2 q = abs(l) - (k < 6.5 ? vec2(.98, .66) : k < 7.5 ? vec2(1., .63) : vec2(.72, .48));
  return length(max(q, 0.)) + min(max(q.x, q.y), 0.);
}
// x: height above what it lies on (px) · y: kind · z: something is near · w: sand piled against it here (px).
// inf: two numbers the kind needs for its colour, its own number, which stone
vec4 thingAt(vec2 P, out vec4 inf){
  vec4 res = vec4(0.); inf = vec4(0.); thBank = 0.;
  for(int i = 0; i < 24; i++){
    if(i >= uObN) break;
    vec4 o = uOb[i]; vec4 T = uObT[i];
    vec2 d = P - o.xy;
    if(abs(d.x) > o.z*1.12 + 20. || abs(d.y) > o.z*1.12 + 20.) continue;
    float c = cos(o.w), s = sin(o.w);
    vec2 l = vec2(c*d.x + s*d.y, -s*d.x + c*d.y)/o.z;          // its own frame: -1 … 1 along its length
    float stn = floor(T.w + .5), sink = clamp((T.w - stn)/.45, 0., 1.);
    // sand that wind and water have piled against it: a low bank all round, a longer tail on its lee side, and a little
    // of it lying over its edge; the longer it has lain, the more
    float sd = thingSd(T.x, l, T.z)*o.z, lee = max(dot(d/max(length(d), 1e-3), vec2(.55, .83)), 0.);
    float bk = min(o.z*.1, 6.)*(.2 + .4*sink)*exp(-pow(max(sd + 2., 0.)/(4.5 + 10.*lee), 1.5))*smoothstep(-7., -2., sd);
    thBank = max(thBank, bk);
    if(abs(d.x) > o.z*1.12 || abs(d.y) > o.z*1.12) continue;
    res.z = 1.;                                              // something is near
    float h = 0.; vec2 aux = vec2(0.);
    if(T.x < 1.5){
      // a pebble: rounded by the sea, never quite an ellipse
      vec2 e = l/vec2(1., T.z);
      float r = length(e)*(1. + .09*sn(e*1.3 + T.y*9.) + .04*sn(e*3.1 + T.y*5.));
      if(r < 1.) h = .6*T.z*pow(1. - r*r, .55);
      aux = vec2(r, 0.);
    } else if(T.x < 2.5){
      // a cockle, the round side up: ribs fan out from the hinge, growth rings run across them
      vec2 v = l - vec2(0., .8); float rho = length(v)/1.74, th = atan(v.x, -v.y);
      float edge = pow(max(cos(th*.64), 0.), .55)*(1. + .022*cos(th*26.));
      float q = rho/max(edge, .01);
      if(abs(th) < 1.9 && q < 1.) h = max((.33*sin(3.14159*pow(q, .68))*(.6 + .4*cos(th*.9)) + .04)*(1. + .14*q*cos(th*26.)), .02);
      aux = vec2(q, th);
    } else if(T.x < 3.5){
      // a mussel: a drop of blue-black, pointed at the hinge
      float wd = T.z*(.55 + .45*smoothstep(-1., .35, l.x));
      float r = length(vec2(l.x, l.y/wd));
      float gr = length(l - vec2(-1., 0.));
      if(r < 1.) h = .34*T.z*pow(1. - r*r, .5)*(1. + .05*sin(gr*30.));
      aux = vec2(gr, r);
    } else if(T.x < 4.5){
      // driftwood: a branch the sea has stripped and bleached; it bends a little and thins towards one end
      float x = clamp(l.x, -1., 1.);
      float bend = .1*sin(x*1.7 + T.y*6.);
      float rad = T.z*(.8 + .2*sn(vec2(x*2.2, T.y*3.)))*(1. - .32*smoothstep(-.2, 1., x));
      rad *= smoothstep(1.02, .93, abs(l.x) + .05*sn(vec2(l.y*14., T.y*7.)));      // broken ends, not sawn ones
      float dd = abs(l.y - bend);
      if(dd < rad && abs(l.x) < 1.03) h = sqrt(rad*rad - dd*dd)*.92;
      aux = vec2(l.x, (l.y - bend)/max(rad, .001));
    } else if(T.x < 5.5){
      // a gear: teeth of one module all round, so that two of them really mesh; a rim, a thinner web with round holes,
      // a hub with its bore and keyway
      float N = T.z, m = 1./(N*.5 + 1.), root = (N*.5 - 1.25)*m, px = 1./o.z;
      float rho = length(l), an = atan(l.y, l.x);
      float tt = abs(fract(an*N/6.2831853) - .5), ep = N*px/(6.2831853*max(rho, .2));
      float hw = mix(.3, .17, clamp((rho - root)/(1. - root), 0., 1.));            // a tooth is wider at its foot
      float body = max(smoothstep(root + px, root - px, rho), smoothstep(hw + ep, hw - ep, tt)*smoothstep(1. + px, 1. - px, rho));
      float rIn = root - .11;
      float hh = .1 - .032*smoothstep(rIn + px, rIn - px, rho)*smoothstep(.27 - px, .27 + px, rho) + .035*smoothstep(.27 + px, .27 - px, rho);
      if(N > 11.5){
        float rh = (rIn + .27)*.5, dA = (fract(an*5./6.2831853 + T.y) - .5)*6.2831853/5.;
        body *= smoothstep(-px, px, length(vec2(rho*sin(dA), rho*cos(dA) - rh)) - (rIn - .27)*.36);
      }
      body *= smoothstep(.09 - px, .09 + px, rho)*(1. - step(abs(l.y), .028)*step(0., l.x)*step(l.x, .125));
      h = hh*body;
      aux = vec2(rho, an);
    } else if(T.x < 6.5){
      // a hard disk with its lid off: the cast case, the platter, the arm that reads it, the magnet that swings the arm
      float px = 1./o.z;
      vec2 q = abs(l) - vec2(.95, .62); float box = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - .05;
      if(box < 0.){
        float hh = mix(.05, .1, smoothstep(-.045, -.035, box)), part = 0.;
        vec2 pc = l - vec2(.3, 0.); float pr = length(pc);
        if(pr < .6){ hh = .085; part = 1. + .4*fract((atan(pc.y, pc.x) + o.w)/6.2831853 + 1.); }   // the platter keeps where round it we are, for its sheen
        if(pr < .13){ hh = .11; part = 2.; float sa = atan(pc.y, pc.x); if(length(vec2(pr - .085, (fract(sa*6./6.2831853) - .5)*.53)) < .018) part = 5.; }
        if(length((l - vec2(-.7, .33))*vec2(1., 1.45)) < .25){ hh = .12; part = 4.; }
        vec2 a0 = vec2(-.6, .28), ab = vec2(.76, -.44); float ta = clamp(dot(l - a0, ab)/dot(ab, ab), 0., 1.);
        if(length(l - a0 - ab*ta) < mix(.075, .022, ta)){ hh = .13; part = 3.; }
        if(length(l - a0) < .085){ hh = .145; part = 3.; }
        if(length(abs(l) - vec2(.88, .55)) < .035){ hh = .11; part = 5.; }
        h = hh*smoothstep(0., -1.5*px, box);
        aux = vec2(part, pr);
      }
    } else if(T.x < 7.5){
      // a circuit board: green mask over copper, gold pads, two chips on their legs, small parts, a row of pins
      float px = 1./o.z;
      vec2 q = abs(l) - vec2(.97, .6); float box = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - .03;
      if(box < 0.){
        float hh = .04, part = 0.;
        vec2 gf = fract(l*15.) - .5; float rr = thH(floor(l*15.) + T.y*7.);
        if(rr < .4 ? abs(gf.y) < .08 : (rr > .72 && abs(gf.x) < .08)) part = 1.;           // copper under the mask
        if(rr > .95 && length(gf) < .22) part = 2.;                                         // a via
        vec2 c1 = l - vec2(-.36, .04), a1 = abs(c1); float m1 = max(a1.x, a1.y);
        if(abs(m1 - .36) < .014) part = 7.;                                                 // the printed outline
        if(m1 < .32 && min(a1.x, a1.y) < .23 && fract((a1.x < a1.y ? c1.x : c1.y)*26.) < .5){ hh = .06; part = 4.; }
        if(m1 < .26){ hh = .1; part = 3.; }
        vec2 c2 = l - vec2(.5, .3), a2 = abs(c2);
        if(a2.x < .19 && a2.y < .17 && fract(c2.x*24.) < .45){ hh = .06; part = 4.; }
        if(a2.x < .2 && a2.y < .115){ hh = .09; part = 3.; }
        vec2 s0 = l - vec2(.47, -.28);
        if(abs(s0.x) < .4 && abs(s0.y) < .2){ vec2 sg = s0*vec2(7.5, 12.), sf = fract(sg) - .5;
          if(thH(floor(sg) + 3.1 + T.y) < .55 && abs(sf.x) < .32 && abs(sf.y) < .2){ hh = .065; part = abs(sf.x) > .2 ? 6. : 5.; } }
        if(l.y < -.42 && l.y > -.54 && l.x > -.88 && l.x < -.06){ hh = .085; part = 8.;
          if(max(abs(fract(l.x*14.) - .5), abs((l.y + .48)*14.)) < .2){ hh = .17; part = 9.; } }
        float mr = length(abs(l) - vec2(.87, .49));
        if(mr < .06){ hh = .045; part = 2.; } if(mr < .033) hh = 0.;
        h = hh*smoothstep(0., -1.2*px, box);
        aux = vec2(part, rr);
      }
    } else if(T.x < 8.5){
      // a resistor: a beige body with coloured rings, a wire out of each end
      float bx = abs(l.x), part = 0.;
      float rb = mix(.14, .17, smoothstep(.26, .36, bx)*smoothstep(.47, .4, bx));
      if(bx < .45 && abs(l.y) < rb) h = sqrt(rb*rb - l.y*l.y);
      else { float wy = l.y - .05*sin(l.x*2.4 + T.y*6.)*step(.45, bx); if(bx < 1. && abs(wy) < .032){ h = sqrt(.032*.032 - wy*wy); part = 1.; } }
      aux = vec2(part, l.x);
    } else {
      // a chip on its two rows of legs, the notch at one end
      vec2 a = abs(l); float part = 0.;
      if(a.x < .72 && a.y < .3){ h = .16; if(length(l - vec2(-.72, 0.)) < .08) h = .13; if(length(l - vec2(-.55, .17)) < .04){ h = .145; part = 2.; } }
      else if(a.x < .66 && a.y < .5 && fract((l.x + .66)*6.06) < .45){ h = .1 - .07*smoothstep(.3, .5, a.y); part = 1.; }
      aux = vec2(part, l.x);
    }
    float hp = h > 0. ? h*o.z*(1. - .25*sink) - .25*sink : 0.;     // it has sunk in a little
    if(hp > res.x){ res = vec4(hp, T.x, 1., bk); inf = vec4(aux, T.y, stn); thLocal = l*o.z; }
  }
  return res;
}`;

  /* 1 ─ tracks */
  const TRACKS = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uPrev; uniform int uShift; uniform int uSegN;
uniform float uTx, uScroll, uWash, uDry, uFoamK, uDt, uFade, uLift, uLiftAll;
uniform vec4 uSeg[24]; uniform float uSegW[24]; uniform float uSegAge[24];   // strokes of this frame, and old ones laid again where sand comes back into view
uniform sampler2D uTxt; uniform float uFresh;
uniform sampler2D uRing;   // 16 rows. 1–6: how much of each circle exists, by angle; 7: the snail, along its length; 8–15: ellipses
uniform vec4 uPat[2];      // an ornament at a circle: centre x, y (screen css px), the circle's radius, half-width of the track
uniform vec4 uPatA[2];     // how square its waves are, how many petals, how deep they are, where the first one points
uniform vec4 uPatW[2];     // its weights: how much of each wave shape (round, pointed or fat, arches, in twos)
uniform vec4 uPatV[2];     // power of the pointed shape, depth and number of the slow swells, twist from ring to ring (in half petals)
uniform vec4 uPatU[2];     // petals doubling from ring to ring, inner rings smaller by, offset and scale that bring the sum to 0..1
uniform vec4 uPatB[2];     // radius of the first ring, distance to the next, how many rings, how far it is drawn (rad)
uniform float uPatC[2];    // the angle at which the stone left its circle
uniform vec4 uEll[3];      // an ellipse the stone drew round a heading instead of rolling through it: centre (screen css px), half-axes
uniform vec2 uEllT[3];     // its row in uRing, half-width of the track
uniform vec4 uSite[6];     // circles that lie in the sand: centre x, y (screen css px), radius, half-width of the stone's track
uniform vec4 uSnail;       // the snail around the big amber: centre x, y (screen css px), inner radius, half-width of the track
uniform vec3 uSnailT;      // its whole angle, growth of the radius per radian, where on the compass it ends
uniform vec4 uTxtRect[6]; uniform vec4 uTxtUV[6]; uniform vec4 uTxtA[6];   // A: padding as a share of the height (0: slot unused), progress now, lines, progress one frame ago
${NOISE}
${WATER}
vec4 at(ivec2 c, ivec2 sz, vec4 fb){ if(c.y < 0 || c.y >= sz.y) return fb; c.x = clamp(c.x, 0, sz.x - 1); return texelFetch(uPrev, c, 0); }
// What anything dragged through sand leaves: x the groove (≤ 0), y the rim thrown up beside it (≥ 0)
vec2 furrow(float dist, float w, vec2 Pd){
  float depth = min(.66*w, 6.);
  float lump = vnoise(Pd*.055), fine = vnoise(Pd*.31), heap = smoothstep(.25, .8, vnoise(Pd*.15 + 6.));
  float ww = w*(.9 + .22*lump + .1*(fine - .5));                   // a finger is not a compass
  // the sand is thrown up in heaps, not as a kerb, and a few clods land further out
  float rim = (.3 + .95*heap + .3*fine)*exp(-pow((dist - (1.5 + .35*heap)*ww)/(.6*ww), 2.));
  float clod = smoothstep(.8, .93, vnoise(Pd*.37 + 9.))*exp(-pow((dist - 2.9*ww)/(.9*ww), 2.));
  return vec2(-depth*(.85 + .3*lump)*exp(-(dist*dist)/(ww*ww)), .4*depth*(rim + .8*clod));
}
// What the finger or the stone itself cuts, before the sand has answered: walls steeper than sand can stand.
// They slide in behind it until they hold (see the angle of repose below); furrow() is roughly what is left.
float cut(float dist, float w, vec2 Pd){
  float lump = vnoise(Pd*.055), fine = vnoise(Pd*.31), ww = w*(.9 + .22*lump + .1*(fine - .5));
  return -min(.66*w, 6.)*(.95 + .3*lump)*exp(-pow(dist/(.86*ww), 4.));
}
// An ornament is a few closed rings round the circle, each exactly the same all the way round. What they look like is a
// matter of a few weights (see FLY in the JavaScript): petals, a lotus, scales, a rope, the plain rings of a raked garden …
// patR is the radius of ring k at compass angle a. Mirrors patR in the JavaScript. (The stone's way from the circle to a
// ring and from ring to ring is not part of the ornament: there it leaves only a loose track, which goes as all of them do.)
float circR(float R, float a){ return R*(1. + .016*sin(a*2. + 1.3) + .009*sin(a*3. + 4.1) + .012*sin(a + .6)); }
float patR(float k, float a, vec4 A, vec4 B, vec4 W, vec4 V, vec4 U){
  float n = A.y*(U.x > .5 ? exp2(k) : 1.), t = n*(a - A.w) - k*V.w*3.14159265, c = .5 - .5*cos(t), sh = sin(.5*t);
  float f = W.x*c + W.y*pow(c + .012, V.x) + W.z*sqrt(sh*sh + .2) + W.w*(.5 - .5*cos(2.*t));
  f = clamp((f - U.z)*U.w, 0., 1.); f = mix(f, f*f*(3. - 2.*f), A.x);
  f *= 1. - V.y*(.5 + .5*cos(V.z*(a - A.w)));
  return B.x + k*B.y + A.z*(1. - U.y*(B.z - 1. - k))*f;
}
// The headings as far as they have been scratched in, and the circle as far as the stone has drawn it.
// x: level of the sand there (groove below, thrown-up rim above), y: how far the tip moved over this spot in this frame
vec2 written(vec2 P, vec2 Pd){
  vec2 res = vec2(0.);
  for(int i = 0; i < 6; i++){
    vec4 rc = uTxtRect[i]; vec4 A = uTxtA[i];
    vec2 qq = (P - rc.xy)/rc.zw;
    if(A.x > 0. && qq.x >= 0. && qq.x <= 1. && qq.y >= 0. && qq.y <= 1.){
      vec2 wob = vec2(vnoise(Pd*.035), vnoise(Pd*.035 + 7.3)) - .5;
      vec2 uvA = uTxtUV[i].xy + clamp(qq + wob*3.4/rc.zw, 0., 1.)*uTxtUV[i].zw;
      float m0 = textureLod(uTxt, uvA, .9).r, m1 = textureLod(uTxt, uvA, 3.4).r;
      float row = floor(clamp((qq.y - A.x)/(1. - 2.*A.x), 0., .999)*A.z);
      float along = (row + qq.x)/A.z + .012*(vnoise(Pd*.05) - .5);   // line by line, left to right
      float cutNow = smoothstep(0., .035, A.y*1.08 - along), cutWas = smoothstep(0., .035, A.w*1.08 - along);
      float press = .8 + .4*vnoise(Pd*.021 + 3.), rimL = .6 + .8*vnoise(Pd*.06 + 5.);
      float lvl = -6.2*smoothstep(.18, .72, m0)*press + 2.3*clamp((m1 - m0*.8)*2.6, 0., 1.)*rimL;
      res.x += lvl*cutNow;
      res.y = max(res.y, cutNow - cutWas);
    }
  }
  for(int i = 0; i < 6; i++){
    vec4 st = uSite[i];
    vec2 dv = P - st.xy; float dl = length(dv);
    if(st.z > 1. && abs(dl - st.z) < st.z*.06 + 4.*st.w + 6.){
      float ang = atan(dv.x, -dv.y); float tn = fract(ang/6.2831853);
      float Rw = st.z*(1. + .016*sin(ang*2. + 1.3) + .009*sin(ang*3. + 4.1) + .012*sin(ang + .6));   // drawn by hand: it wanders, but it has no seam
      vec2 fw = furrow(abs(dl - Rw), st.w, Pd);
      res.x += (fw.x + fw.y)*textureLod(uRing, vec2(tn, (float(i) + 1.5)/16.), 0.).r;
    }
  }
  // the snail: one line that winds in towards the amber; row 7 says how much of it the stone has drawn
  if(uSnail.z > 1.){
    vec2 dv = P - uSnail.xy; float dl = length(dv);
    float TH = uSnailT.x, cg = uSnailT.y;
    if(dl > uSnail.z - 40. && dl < uSnail.z + cg*TH + 40.){
      float ang = atan(dv.x, -dv.y) - uSnailT.z;
      float th = clamp(ang + 6.2831853*floor(((dl - uSnail.z)/cg - ang)/6.2831853 + .5), 0., TH);
      float rs = uSnail.z + cg*th + uSnail.z*(.035*sin(th*.83 + 1.3) + .02*sin(th*2.1 + 4.1));   // by hand: the turns are not evenly spaced
      float aa = th + uSnailT.z;
      vec2 fw = furrow(length(dv - rs*vec2(sin(aa), -cos(aa))), uSnail.w, Pd);
      res.x += (fw.x + fw.y)*textureLod(uRing, vec2((th/TH*127. + .5)/128., 7.5/16.), 0.).r;
    }
  }
  for(int i = 0; i < 2; i++){
    vec4 pt = uPat[i]; vec4 B = uPatB[i];
    if(pt.z < 1. || B.w < .01) continue;
    vec2 dv = P - pt.xy; float dl = length(dv);
    float lo = min(pt.z, min(B.x, B.x + (B.z - 1.)*B.y)) - 30., hi = max(pt.z, max(B.x, B.x + (B.z - 1.)*B.y) + uPatA[i].z) + 30.;
    if(dl < lo || dl > hi) continue;
    float a = atan(dv.x, -dv.y);
    for(int k = 0; k < 3; k++){
      float fk = float(k); if(fk > B.z - .5) break;
      float s0 = .55 + fk*6.8331853, sAt = s0 + mod(a - uPatC[i] - s0, 6.2831853);   // where on its way the stone draws this ring at this angle
      float r0 = patR(fk, a, uPatA[i], B, uPatW[i], uPatV[i], uPatU[i]), r1 = patR(fk, a + .012, uPatA[i], B, uPatW[i], uPatV[i], uPatU[i]);
      float slope = (r1 - r0)/(.012*max(r0, 1.));
      vec2 fw = furrow(abs(dl - r0)/sqrt(1. + slope*slope), pt.w, Pd);
      res.x += (fw.x + fw.y)*smoothstep(B.w, B.w - .04, sAt);
    }
  }
  for(int i = 0; i < 3; i++){
    vec4 e = uEll[i];
    if(e.z < 1.) continue;
    vec2 q = (P - e.xy)/e.zw; float k = length(q);
    if(abs(k - 1.) < .3){
      float ang = atan(q.x, -q.y);
      float wobb = 1. + .012*sin(ang*2. + 2.1 + uEllT[i].x) + .008*sin(ang*3. + .7);     // by hand
      vec2 fw = furrow(abs(k - wobb)*k/max(length(q/e.zw), 1e-4), uEllT[i].y, Pd);
      res.x += (fw.x + fw.y)*textureLod(uRing, vec2(fract(ang/6.2831853), (uEllT[i].x + .5)/16.), 0.).r;
    }
  }
  return res;
}
void main(){
  ivec2 sz = textureSize(uPrev, 0);
  ivec2 c = ivec2(gl_FragCoord.xy) - ivec2(0, uShift);
  vec2 P = vec2(gl_FragCoord.x, float(sz.y) - gl_FragCoord.y)*uTx;   // css px, y down
  vec2 Pd = P + vec2(0., uScroll);
  vec2 wr = written(P, Pd);
  vec4 s = at(c, sz, vec4(0., 0., 0., 120.));
  // sand that scrolls into view (or a map that was just rebuilt) starts as the beach was left: with its writing
  if(c.y < 0 || c.y >= sz.y || uFresh > .5) s = vec4(wr.x, 0., 0., 120.);
  float d = s.r, age = s.a < -.5 ? -1. : min(s.a + uDt, 120.);   // age: seconds since something was last dragged through here; -1: meant to stay, it does not age
  if(age >= 0.) age = max(age, uLift);                // the page has been left alone: what is loose may go now
  if(uLiftAll > .5) age = max(age, uLiftAll);         // somebody is back: what was written for them may go as well
  float l = at(c + ivec2(-1,0), sz, s).r, r = at(c + ivec2(1,0), sz, s).r;
  float u = at(c + ivec2(0,1), sz, s).r,  b = at(c + ivec2(0,-1), sz, s).r;

  // angle of repose: sand slides wherever a wall is steeper than it can stand, about 30 to 36 degrees,
  // not quite the same everywhere. What leaves one cell arrives in its neighbour; nothing is lost.
  float T = uTx*(.58 + .16*vnoise(Pd*.085 + 4.)), f = 0.;
  f += max(l - d - T, 0.) - max(d - l - T, 0.);
  f += max(r - d - T, 0.) - max(d - r - T, 0.);
  f += max(u - d - T, 0.) - max(d - u - T, 0.);
  f += max(b - d - T, 0.) - max(d - b - T, 0.);
  d += .2*f;
  // wind: a track stays for half a minute, then it fills within a few seconds — back to how the beach was left
  d = mix(d, wr.x, uFade*smoothstep(27., 31., age));

  // the tip is passing: it digs the letter and throws the sand up beside it
  if(wr.y > .001){
    if(wr.x < -.02) d = min(d, wr.x); else if(wr.x > .04) d = max(d, wr.x);
  }

  float wet = s.g*uDry, foam = s.b*uFoamK;
  if(uWave.w > .5){
    float wtr = frontY(Pd.x) - Pd.y;
    float cover = smoothstep(0., 20., wtr);
    d = mix(d, (l + r + u + b)*.25, cover*.6);    // water levels the sand …
    d *= 1. - cover*uWash;                        // … and takes the tracks with it
    wet = max(wet, cover);
    foam = max(foam, exp(-pow((wtr - 6.)/8., 2.))*step(-3., wtr));
  }

  for(int i = 0; i < 24; i++){
    if(i >= uSegN) break;
    vec2 a = uSeg[i].xy, pa = P - a, ba = uSeg[i].zw - a;
    float bb = max(dot(ba, ba), 1e-4);
    float hr = dot(pa, ba)/bb;                                    // along the stroke: < 0 behind, > 1 ahead
    float dist = length(pa - ba*clamp(hr, 0., 1.));
    float w = uSegW[i];
    if(w < 0.){                                                    // the flat of the hand: level it again
      d = mix(d, wr.x, (1. - smoothstep(-.4*w, -w, dist))*.6);     // back to how the beach was left, writing included
    } else if(w > 50.){
      // a light, clean line, as when the stone writes (width + 100): no heaps, no clods; where it only rolls on, hardly a trace
      float wf = w - 100., down = step(2.5, wf);
      float rimF = mix(.12, .75, down)*exp(-pow((dist - 1.9*wf)/(.7*wf), 2.))*(bb < 1. ? 1. : smoothstep(-.15, .25, hr));
      if(rimF > .04) d = max(d, rimF);
      float cgF = -mix(.8, 3.8, down)*exp(-pow(dist/(.95*wf), 4.));
      d = mix(d, min(d, cgF), smoothstep(.02, .3, -cgF));
      if(dist < 3.4*wf) age = min(age, uSegAge[i]);
    } else {
    vec2 fw = furrow(dist, w, Pd);
    // what is dug out goes to the sides and ahead of the finger, never back into the furrow behind it
    float ahead = bb < 1. ? 1. : smoothstep(-.15, .25, hr);
    float bow = bb < 1. ? 1. : 1. + .7*smoothstep(0., w, (hr - 1.)*sqrt(bb));   // most of it is pushed along in front
    float rim = 1.2*fw.y*ahead*bow;
    if(rim > .04) d = max(d, rim);
    float cg = cut(dist, w, Pd);
    d = mix(d, min(d, cg), smoothstep(.02, .3, -cg));              // digging only ever lowers
    if(dist < 3.8*w) age = min(age, uSegAge[i]);                   // … and the clock starts again for the furrow, its banks and what was thrown out
    }
  }
  o = vec4(d, wet, foam, age);
}`;

  /* 2 ─ height */
  const HEIGHT = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uD;
uniform float uTx, uScroll, uRem;
uniform vec3 uBead; uniform vec3 uGem; uniform float uSink;   // uSink: how far the small stone has settled in (0 rolling … 1 lying still for a while)
uniform float uCurve[32];   // the last four seconds of the controller, oldest first
uniform vec4 uCurveBox;     // where that curve stands: centre x, y (screen css px), half its width, its height
uniform vec4 uGr[16];       // tufts of beach grass: x, y (screen css px), size, a number of its own
uniform int uGrN;
${NOISE}
${STONE}
${THINGS}
float base(vec2 p){
  // wind ripples: gentle windward side, short steep lee side. Crests thin out,
  // break and fade into flat patches; no two are alike.
  vec2 dir = normalize(vec2(.83,.56));
  // the spacing must not depend on position itself: far down the page that turns crests into rings.
  // Crests wander only through the bend, whose slope is small, so they stay roughly across the wind.
  float bend = 24.*sn(p*.0017 + 1.7) + 6.*sn(p*.0075 + 5.2) + 1.6*sn(p*.021);
  float ph = (dot(p, dir) + bend)/32.;
  float s = fract(ph);
  float prof = s < .7 ? smoothstep(0., 1., s/.7) : smoothstep(0., 1., (1. - s)/.3);
  float patchy = smoothstep(-.35, .55, sn(p*.0019 + 11.4) + .35*sn(p*.006 + 2.));
  float crest = .7 + .3*sn(vec2(dot(p, vec2(-dir.y, dir.x))*.012, floor(ph)*1.7));
  float grit = .5*(vnoise(p*.11) - .5) + .3*(vnoise(p*.27) - .5) + .9*(vnoise(p*.018) - .5);
  return swell(p) + prof*2.4*patchy*crest + grit;
}
void main(){
  vec2 sz = vec2(textureSize(uD, 0));
  vec2 P = vec2(gl_FragCoord.x, sz.y - gl_FragCoord.y)*uTx;   // screen css px, y down
  vec2 Pd = P + vec2(0., uScroll);
  vec3 t = texture(uD, (gl_FragCoord.xy - vec2(0., uRem))/sz).rgb;
  float h = base(Pd) + t.r;

  // stone and brick: sand collects along the edge of anything that lies in it and creeps onto it in places;
  // where the stone stands higher than the sand, it is the surface
  vec4 st = stoneAt(P, Pd, 34.);
  if(st.w > -40.){
    float sw = swell(Pd);
    h += 3.*exp(-abs(st.w)/10.)*(.3 + 1.1*vnoise(Pd*.035 + 2.7))*step(st.y, .5);
    if(st.y > .5) h = max(h, sw + st.x);
  }
  // what the sea left: it lies on whatever is there, sunk in a little
  vec4 inf; vec4 th = thingAt(P, inf);
  h = max(h + thBank, h + th.x - .7);
  // the fourth step: a line scratched into the sand, redrawn as the page reacts — a base line and the curve across it
  if(uCurveBox.z > 1.){
    vec2 cq = P - uCurveBox.xy; float u = cq.x/uCurveBox.z*.5 + .5;
    if(u > -.02 && u < 1.02 && abs(cq.y) < uCurveBox.w + 16.){
      float fi = clamp(u, 0., 1.)*31., i0 = floor(fi);
      float f0 = uCurve[int(i0)], f1 = uCurve[int(min(i0 + 1., 31.))], f = mix(f0, f1, fi - i0);
      float slope = (f1 - f0)*uCurveBox.w*31./(2.*uCurveBox.z);
      float dist = abs(cq.y + f*uCurveBox.w)/sqrt(1. + slope*slope);
      float ends = smoothstep(-.02, .03, u)*smoothstep(1.02, .97, u), lump = .7 + .6*vnoise(Pd*.09);
      h += ends*(-4.2*exp(-dist*dist/15.) + 1.5*lump*exp(-pow((dist - 6.6)/3., 2.)));
      h += ends*(-1.3*exp(-cq.y*cq.y/3.4) + .35*exp(-pow((abs(cq.y) - 3.4)/1.8, 2.)));
    }
  }

  // the big stone has lain here for a while: a hollow under it, sand banked up unevenly around it
  if(uGem.z > 1.){
    float dg = length(P - uGem.xy), Rg = uGem.z;
    h += -3.*exp(-pow(dg/(Rg*1.02), 6.)) + 2.3*(.55 + .9*vnoise(Pd*.045 + 2.))*exp(-pow((dg - Rg*1.12)/(Rg*.15), 2.));
  }
  // the small stone presses in a little
  float db = length(P - uBead.xy);
  h += -(1.4 + 2.2*uSink)*exp(-(db*db)/max(.5*uBead.z*uBead.z, 1e-3)) + 1.1*uSink*exp(-pow((db - 1.05*uBead.z)/max(.3*uBead.z, 1e-3), 2.));   // lying still it sinks in, and a little wall stands round it
  float grass = 0.;
  for(int i = 0; i < 16; i++){
    if(i >= uGrN) break;
    vec2 gd = (P - uGr[i].xy)/uGr[i].z; float g2 = dot(gd, gd);
    if(g2 < 5.6) grass = 1.;
    h += 5.*exp(-g2/.07)*(.7 + .6*vnoise(Pd*.08));              // the hummock the grass holds together
  }
  o = vec4(h, t.g, t.b, (st.w > -8. || th.z > .5 || grass > .5) ? 1. : 0.);   // a: something other than sand is here or close by
}`;

  /* 3 ─ shade */
  const SHADE = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uH; uniform sampler2D uPine; uniform sampler2D uTown; uniform sampler2D uBrass; uniform sampler2D uTuft; uniform vec2 uRes;
uniform float uBrassOn;  // 1 once the photograph of the brass has loaded
uniform sampler2D uPlateTx;   // everything that is written on the plates, drawn once: letters, rules, the arrow
uniform vec4 uStU[12];        // where each plate's writing lies in that drawing
uniform vec4 uGr[16];    // tufts of beach grass: x, y (screen css px), size, a number of its own
uniform int uGrN;
uniform vec4 uGoth;      // the shadow of the town's towers: where it starts (document px), how long it is, how wide
uniform float uTx, uScale, uScrollDev, uScroll, uBeadK, uT, uEl, uWarm, uLite, uReach;   // uLite: 1 on devices that are spared the costly parts
uniform int uSteps;
uniform vec2 uLxy;
uniform vec4 uBead;      // the small stone that rolls: x, y (css px, y down), radius, roll
uniform mat3 uBeadRot;   // how it has turned by rolling: takes a point as we see it into the stone's own frame
uniform vec3 uGem;       // the big one that lies in the sand: x, y, radius
uniform vec4 uTwig[4];   // origin x, y (document px), size, angle
uniform vec2 uPtr;       // where the pointer is (screen css px)
${NOISE}
${WATER}
${STONE}
${THINGS}
// How near the wall between two cells of a slowly shifting cell pattern is (0 on the wall).
// Foam drains into such a lace, and light under moving water gathers along such a net.
float web(vec2 p){
  vec2 i = floor(p), f = fract(p); float d1 = 8., d2 = 8.;
  for(int y = -1; y <= 1; y++) for(int x = -1; x <= 1; x++){
    vec2 g = vec2(float(x), float(y));
    vec2 c = .5 + .4*sin(uT*.55 + 6.2831853*vec2(hash(i + g), hash(i + g + 7.7)));
    float d = length(g + c - f);
    if(d < d1){ d2 = d1; d1 = d; } else if(d < d2) d2 = d;
  }
  return d2 - d1;
}
// An amber stone in the sand: its shadow, the light it gathers and throws, and the stone itself.
// lump > 0 makes it a found stone rather than a marble: uneven outline, flatter.
vec3 amber(vec3 col, vec2 Pu, vec2 B, float rb, float roll, float k, float lump, vec3 L, vec2 LXY){
  vec2 dP = Pu - B; float dist = length(dP);
  vec2 dir = dP/max(dist, 1e-3);
  float R = rb*(1. + lump*(.07*sn(dir*.42 + 3.7) + .022*sn(dir*.95 + 8.1)));   // a pebble's outline: two or three flats, no scallops
  vec3 v = vec3(-dP, R*mix(.82, .5, lump));
  float pr = dot(v, L); float perp = length(v - pr*L);
  float bs = step(0., pr)*smoothstep(R*1.08, R*.62, perp)*k;
  col *= mix(vec3(1.), vec3(.60,.47,.33), bs*.86);
  float ca = exp(-pow(perp/(R*.34), 2.))*smoothstep(R*.9, R*1.7, pr)*smoothstep(R*4.4, R*2., pr)*k;
  col += vec3(1.,.70,.28)*ca*mix(.6, .42, lump);
  if(dist < R + 1.){
    vec2 q2 = dP/R; float rq = length(q2), z = sqrt(max(1. - rq*rq, 0.)), fl = mix(1., .62, lump);
    vec3 ns = normalize(vec3(q2, z*fl) + lump*vec3(.1*sn(q2*2.3 + 5.), .1*sn(q2*2.3 + 9.), 0.));
    // Clear resin. Looking down into it the ray bends towards the middle, so the sand beneath is seen enlarged;
    // on its way the light loses its blue first, then its green, the more resin it has to cross.
    vec3 rd = refract(vec3(0., 0., -1.), ns, .65);
    vec2 Pr = Pu + rd.xy/max(-rd.z, .25)*R*fl*(z + .3);
    vec2 uvr = Pr*uScale/uRes, er = 1./vec2(textureSize(uH, 0));
    float hx = (texture(uH, uvr + vec2(2.*er.x, 0.)).r - texture(uH, uvr - vec2(2.*er.x, 0.)).r)/(4.*uTx);
    float hy = (texture(uH, uvr + vec2(0., 2.*er.y)).r - texture(uH, uvr - vec2(0., 2.*er.y)).r)/(4.*uTx);
    vec2 gp = floor(vec2(Pr.x*uScale, Pr.y*uScale - uScrollDev)*.6);            // its grains, enlarged with it
    vec3 nr = normalize(vec3(-hx + (hash(gp) - .5)*.06, -hy + (hash(gp + 17.3) - .5)*.06, 1.));
    float lit = min(max(dot(nr, L), 0.)/L.z, 1.75);
    float far = clamp(dot(q2, -LXY), 0., 1.);
    float glow = pow(clamp(dot(q2, -LXY)*.62 + .5, 0., 1.), 2.1);               // light gathers on the far side
    float tau = z*fl*mix(.8, 1.3, lump);
    vec3 through = vec3(.972,.953,.903)*(1. + (hash(gp + 5.1) - .5)*.05)*(vec3(.70,.71,.73) + vec3(.9,.8,.6)*lit*(.2 + .9*glow));
    vec3 body = through*exp(-vec3(.10,.80,2.6)*tau*1.5);
    body += vec3(.9,.5,.1)*.06*z;                                               // the little it scatters itself
    body += vec3(1.,.72,.32)*.36*far*far*smoothstep(.3, .86, rq)*smoothstep(1., .9, rq);   // the bright crescent opposite the sun
    float cr = cos(roll), sr = sin(roll);
    vec2 loc = mat2(cr, -sr, sr, cr)*q2;
    // What the resin closed around. In the marble it lies inside a ball that rolls: the same point of it comes up over the
    // edge, crosses and goes under again — seen through the near side and, fainter, through the far side. Three specks in the big stone.
    vec3 pn = uBeadRot*vec3(q2, z), pf = uBeadRot*vec3(q2, -z);
    float speck = (1. - lump)*(.5*smoothstep(.6, .82, sn(pn.xy*2.6 + pn.z*1.7 + 2.)) + .2*smoothstep(.62, .84, sn(pf.xy*2.6 + pf.z*1.7 + 2.)))
                + lump*max(max(smoothstep(.07, .03, length((loc - vec2(-.3,.24))*vec2(1.,1.9))), smoothstep(.05, .02, length((loc - vec2(.33,-.1))*vec2(1.7,1.)))), smoothstep(.04, .015, length(loc - vec2(.04,-.45))));
    body *= 1. - .6*speck*(.4 + .6*z);
    // grains of sand stick to the marble and go round with it
    vec3 cell = floor(pn*6.5 + 20.);
    float grain = (1. - lump)*step(.9, hash(cell.xy + cell.z*17.3))*smoothstep(.5, .15, length(fract(pn*6.5 + 20.) - .5));
    body = mix(body, vec3(.93,.9,.83), .85*grain);    body *= 1. - .6*speck*(.4 + .6*z);
    vec3 rf = reflect(-L, ns);
    float sp = pow(max(rf.z, 0.), mix(110., 60., lump)) + .1*pow(max(rf.z, 0.), 9.);
    body = mix(body, vec3(.86,.9,.96), (.04 + .96*pow(1. - ns.z, 5.))*.5) + vec3(1.,.97,.9)*sp;   // the sky on its skin, the sun as a point
    col = mix(col, body, smoothstep(R, R - 1.3, dist)*k);
  }
  return col;
}
void main(){
  vec2 sz = vec2(textureSize(uH, 0));
  vec2 uv = gl_FragCoord.xy/uRes, e = 1./sz;
  vec2 LXY = uLxy;                              // towards the sun, y up
  vec3 L = vec3(LXY*cos(uEl), sin(uEl));
  float tanEl = tan(uEl);
  vec2 P = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y)/uScale;   // screen css px, y down
  vec2 Pd = P + vec2(0., uScroll);

  vec4 hm4 = texture(uH, uv); vec3 hm = hm4.rgb;
  bool busy = hm4.a > .004;                     // only where the height pass found brass, brick or a thing is it worth looking closer
  float hc = hm.r;
  float gx = (texture(uH, uv + vec2(e.x,0.)).r - texture(uH, uv - vec2(e.x,0.)).r)/(2.*uTx);
  float gy = (texture(uH, uv + vec2(0.,e.y)).r - texture(uH, uv - vec2(0.,e.y)).r)/(2.*uTx);

  // water sheet
  float wtr = uWave.w > .5 ? frontY(Pd.x) - Pd.y : -1e3;
  float cover = smoothstep(0., 14., wtr);
  float deep = clamp(wtr/170., 0., 1.);
  float wet = max(hm.g, cover);

  // grains, fixed to the document
  vec2 w = vec2(gl_FragCoord.x, gl_FragCoord.y - uScrollDev);
  vec2 g1 = floor(w), g2 = floor(w*.5);
  float r1 = hash(g1), r2 = hash(g1 + 17.3), r3 = hash(g2 + 5.1), r4 = hash(g2 + 9.7);
  // what the ground is made of here
  vec4 st = vec4(0., 0., 0., -99.); if(busy) st = stoneAt(P, Pd, 2.);
  float stoneK = 0., glaze = 0., metal = 0., brush = 0.; vec3 salb = vec3(0.);
  if(st.y > .5){
    stoneK = 1.;                                                           // brick and brass stand clear of the sand
    if(st.y < 1.5){
      // brass that has been out in the salt air: brushed along its length, dulled in clouds, darker and greener at the edge
      brush = vnoise(vec2(Pd.x*.04, Pd.y*1.4)) + .5*hash(vec2(floor(Pd.y*2.2), 3.));
      float cloud = vnoise(Pd*.022 + 9.);
      // the sky in it: broad and soft, never even — and it slides as the reader moves, the way it does in real metal
      float band = .5 + .5*sin(dot(Pd, vec2(.0046, .0112)) + 2.2*cloud);
      // the metal itself is a photograph of old brass (640 px to the tile, mirrored where it repeats); until it has loaded, a plain colour
      vec3 metalc = mix(vec3(.67,.53,.262)*(.95 + .08*brush), texture(uBrass, Pd/640.).rgb, uBrassOn);
      salb = metalc*(.82 + .34*band);
      float big = step(1.5, st.z), screwK = st.z - 2.*big;
      // the larger plates have a line engraved all the way round, as such plates do
      salb *= 1. - big*.42*smoothstep(1.2, .25, abs(st.w - 8.));
      salb += big*.07*smoothstep(1.1, .3, abs(st.w - 9.6));
      salb = mix(salb, vec3(.52,.44,.25), .42*smoothstep(.42, .8, cloud));
      if(st.w < 9.) salb = mix(salb, vec3(.37,.38,.27), .6*smoothstep(9., 0., st.w)*(.45 + .7*vnoise(Pd*.07 + 3.)));
      // The writing is not laid on the plate, it is cut into it — freehand, with a small rotary cutter: the edge chatters,
      // the floor of the groove is raw metal gone dark, the wall towards the sun lies in shadow and the far wall catches the light.
      vec4 U4 = uStU[int(gPlate.z + .5)];
      if(U4.z > 0.){
        vec2 auv = U4.xy + gPlate.xy*U4.zw, px = vec2(dFdx(auv.x), -dFdy(auv.y))*uScale;      // px: one css px in that drawing
        vec2 jit = (vec2(vnoise(Pd*1.9), vnoise(Pd*1.9 + 9.)) - .5)*.85 + (vec2(vnoise(Pd*.23 + 4.), vnoise(Pd*.23)) - .5)*.8;
        vec2 sd = vec2(LXY.x, -LXY.y)*1.15;
        float m = texture(uPlateTx, auv + jit*px).r, mA = texture(uPlateTx, auv + (jit + sd)*px).r, mB = texture(uPlateTx, auv + (jit - sd)*px).r;
        float cutK = smoothstep(.26, .6, m), wall = mB - mA;
        salb = mix(salb, metalc*vec3(.27,.235,.18)*(.78 + .44*vnoise(Pd*vec2(2.6, .8))), cutK*(.6 + .34*smoothstep(.55, .95, m)));
        salb *= 1. - .5*clamp(wall, 0., 1.)*cutK;
        salb += .24*clamp(-wall, 0., 1.)*vec3(1.,.9,.62)*(1. - .4*cutK);
      }
      // screw heads: turned brass, a shade brighter than the plate, a dark seat round each and a dark slot across it
      salb = mix(salb, metalc*vec3(1.16,1.12,1.02), screwK*.9);
      salb *= 1. - .5*smoothstep(.15, .5, screwK)*smoothstep(.95, .6, screwK) - .78*(st.y - 1.)*4.;

      metal = 1.;
    } else if(st.y < 2.5){
      // brick, hand-moulded: no two fired alike, some burnt dark, and every few a black-glazed one
      vec3 red = mix(vec3(.585,.265,.185), vec3(.69,.355,.245), fract(st.z*7.3));
      red = mix(red, vec3(.44,.195,.155), smoothstep(.72, 1., fract(st.z*3.1)));
      glaze = step(.8, fract(st.z*5.7 + .13));
      salb = mix(red, vec3(.165,.158,.152), glaze)*(.88 + .24*vnoise(Pd*.33 + st.z*20.));
      salb = mix(salb, vec3(.87,.84,.77), .2*smoothstep(.5, .9, vnoise(Pd*.55 + 4.)));     // sand dust in the pores
    } else salb = vec3(.75,.71,.63)*(.9 + .2*vnoise(Pd*.6));               // joints: lime mortar, full of sand
  }
  float rough = (1. - .55*wet)*(1. - .7*stoneK); // wet sand is packed and smooth; stone has no loose grains
  vec3 n = normalize(vec3(-gx + ((r1 - .5)*.17 + (r3 - .5)*.11)*rough, -gy + ((r2 - .5)*.17 + (r4 - .5)*.11)*rough, 1.));
  float nl = max(dot(n, L), 0.)/L.z;

  // cast shadows: walk towards the sun through the height map
  float occ = 0.;
  float jit = hash(gl_FragCoord.xy + 7.3);       // each grain looks a slightly different distance: no steps in long shadows
  for(int i = 1; i <= 20; i++){
    if(i > uSteps) break;
    float fi = float(i) - 1. + jit, t = (.6 + fi*1.4 + fi*fi*.26)*uReach;
    float hs = texture(uH, uv + LXY*t/(uTx*sz)).r;
    occ = max(occ, (hs - (hc + .12 + t*tanEl))/(.36 + t*.046));
  }
  float sh = 1. - smoothstep(0., 1., occ);

  // pine branches above the beach: their shadows sway
  float pine = 0.;
  for(int i = 0; i < 4; i++){
    vec4 tw = uTwig[i];
    float ta = tw.w + .028*sin(uT*.55 + float(i)*1.7) + .012*sin(uT*1.3 + float(i)*4.1);
    float tc = cos(ta), ts = sin(ta);
    vec2 lp = mat2(tc, -ts, ts, tc)*(Pd - tw.xy)/max(tw.z, 1.);
    // the blurred shadow must die out before the edge of the branch's square, or the square shows
    float win = step(1., tw.z)*smoothstep(0., .05, lp.x)*smoothstep(0., .05, lp.y)*smoothstep(1., .68, lp.x)*smoothstep(1., .68, lp.y);
    pine = max(pine, win*textureLod(uPine, clamp(lp, 0., 1.), .5 + 1.9*length(lp)).r);
  }
  sh *= 1. - .6*smoothstep(.04, .36, pine);
  // towers and gables that stand beyond the edge of the picture: their shadow lies across the beach, softer the further it reaches
  if(uGoth.z > 1.){
    // the town stands along the left edge of the picture; what it throws is sheared the way the sun stands
    vec2 sd = normalize(vec2(-LXY.x, LXY.y)), rel = Pd - uGoth.xy;
    float up = rel.x/(sd.x*uGoth.z);
    vec2 tq = vec2((rel.y - up*sd.y*uGoth.z)/uGoth.w, up);
    if(tq.x > 0. && tq.x < 1. && tq.y > 0. && tq.y < 1.)
      sh *= 1. - .5*smoothstep(.2, .62, textureLod(uTown, tq, .6 + 3.6*tq.y).r)*smoothstep(0., .03, tq.x)*smoothstep(1., .97, tq.x);
  }

  // cavities are darker
  vec2 k = 4.5/(uTx*sz);
  float av = (texture(uH, uv + k).r + texture(uH, uv - k).r + texture(uH, uv + vec2(k.x,-k.y)).r + texture(uH, uv + vec2(-k.x,k.y)).r)*.25;
  float ao = 1. - clamp((av - hc)*.075, 0., .22);

  vec3 sand = vec3(.972,.953,.903)*(1. + ((r1 - .5)*.075 + (r3 - .5)*.05)*rough);
  sand *= 1. - .28*step(.9935, hash(floor(w/1.5) + 3.7));           // a few dark grains
  sand *= mix(vec3(1.), mix(vec3(.79,.765,.70), vec3(.88,.885,.86), cover), wet*.9);   // wet sand is darker and warmer; under water it is not in air
  vec3 sun = mix(vec3(.222,.206,.18), vec3(.255,.204,.143), uWarm);
  vec3 sky = mix(vec3(.776,.792,.818), vec3(.742,.77,.818), uWarm);
  vec3 sunC = mix(vec3(.222,.206,.18), vec3(.255,.204,.143), uWarm);
  sand = mix(sand, salb*mix(vec3(1.), vec3(.78,.77,.75), wet*.8), stoneK);
  vec3 col = sand*(sky + sun*min(nl, 1.75)*sh)*ao;
  col += step(.9972, hash(g1 + 31.7))*sh*smoothstep(.85, 1.35, nl)*.11*(1. - wet)*(1. - stoneK);   // quartz glints
  // wet sand mirrors the sky where it faces the sun
  vec3 hv = normalize(L + vec3(0.,0.,1.));
  col += wet*(1. - cover)*sh*pow(max(dot(n, hv), 0.), 26.)*vec3(.20,.21,.22);
  col += stoneK*glaze*sh*pow(max(dot(n, hv), 0.), 34.)*vec3(.34,.35,.36);          // the glaze catches the sky
  // what the sea left behind, lit by its own shape
  vec4 inf = vec4(0.); vec4 th = vec4(0.); if(busy) th = thingAt(P, inf);
  float bkP = thBank; vec2 TL = thLocal;            // kept before the neighbours are asked
  if(th.x > .12){
    vec4 dum;
    float tx_ = thingAt(P + vec2(.8, 0.), dum).x - thingAt(P - vec2(.8, 0.), dum).x;
    float ty_ = thingAt(P + vec2(0., .8), dum).x - thingAt(P - vec2(0., .8), dum).x;
    vec3 no = normalize(vec3(-tx_/1.6, ty_/1.6, 1.));
    vec3 alb; float gloss = 0., metal = 0.;
    if(th.y < 1.5){
      // pebbles of the Baltic: grey and red granite, white quartz, black flint with its chalk skin, sandstone
      float k = inf.w, sp = hash(floor(TL*.8) + inf.z*31.), bl = vnoise(TL*.35 + inf.z*40.);
      if(k < .5)      alb = vec3(.60,.59,.575)*(.82 + .36*sp)*(.9 + .2*bl);
      else if(k < 1.5) alb = vec3(.9,.89,.86)*(.95 + .06*bl) - .05*smoothstep(.62, .7, vnoise(TL*vec2(.5,.16) + inf.z*9.));
      else if(k < 2.5){ alb = mix(vec3(.2,.2,.21), vec3(.83,.81,.76), smoothstep(.55, .7, vnoise(TL*.13 + inf.z*17.))); gloss = .25; }
      else if(k < 3.5) alb = vec3(.67,.44,.37)*(.78 + .44*sp)*(.9 + .2*bl);
      else             alb = mix(vec3(.78,.7,.57), vec3(.66,.57,.45), .5 + .5*sin(inf.x*9. + bl*3.));
      alb *= 1. - .28*smoothstep(.72, 1., inf.x);                  // darker where it meets the sand
    } else if(th.y < 2.5){
      // cockle: chalk white to cream, tan growth rings, a darker hinge
      alb = mix(vec3(.94,.915,.85), vec3(.80,.69,.54), .5*smoothstep(.35, .9, sin(inf.x*33. + 2.*vnoise(TL*.2)) *.5 + .5)*smoothstep(.15, .5, inf.x));
      alb = mix(alb, vec3(.72,.6,.5), .5*smoothstep(.22, 0., inf.x));
    } else if(th.y < 3.5){
      // mussel: blue-black, lighter and bluer towards the lip, worn silver at the hinge
      alb = mix(vec3(.11,.125,.19), vec3(.24,.28,.43), smoothstep(.5, 1.9, inf.x))*(.9 + .2*sin(inf.x*30.));
      alb = mix(alb, vec3(.62,.64,.69), .7*smoothstep(.5, .1, inf.x)*vnoise(TL*.4));
      gloss = .5;
    } else if(th.y < 4.5){
      // driftwood: silver grey, the grain running along it, cracks, darker ends
      float gr = vnoise(vec2(inf.x*5., inf.y*9. + inf.z*13.)) + .5*vnoise(vec2(inf.x*14., inf.y*26.));
      alb = vec3(.755,.73,.685)*(.8 + .25*gr);
      alb *= 1. - .45*smoothstep(.12, 0., abs(vnoise(vec2(inf.x*2.2, inf.y*5. + inf.z*3.)) - .5));   // cracks
      alb *= 1. - .25*smoothstep(.8, 1., abs(inf.x));
    } else if(th.y < 5.5){
      // a gear: turned brass or steel, the rings the lathe left, a little tarnish
      alb = mix(vec3(.58,.6,.62), vec3(.76,.6,.36), inf.w)*(.9 + .1*sin(inf.x*240.))*(.86 + .2*vnoise(TL*.15 + inf.z*30.));
      metal = 1.;
    } else if(th.y < 6.5){
      // a hard disk: cast aluminium, the platter a mirror brushed in circles, the arm, the black magnet, steel screws
      alb = vec3(.6,.61,.6)*(.9 + .12*vnoise(TL*.6 + inf.z*9.)); metal = .45;
      if(inf.x > .5 && inf.x < 1.5){
        // brushed in circles, the platter shines along the line that points at the sun: two bright wedges
        float pa = fract(inf.x)*2.5*6.2831853, la = atan(-L.y, L.x);
        alb = vec3(.62,.64,.68)*(.82 + .5*pow(abs(cos(pa - la)), 10.) + .04*sin(inf.y*90.)); metal = 1.3;
      }
      else if(inf.x > 1.5 && inf.x < 2.5){ alb = vec3(.72,.73,.75); metal = 1.; }
      else if(inf.x > 2.5 && inf.x < 3.5){ alb = vec3(.7,.71,.72); metal = .9; }
      else if(inf.x > 3.5 && inf.x < 4.5){ alb = vec3(.13,.13,.14); gloss = .4; metal = 0.; }
      else if(inf.x > 4.5){ alb = vec3(.45,.46,.47); metal = .8; }
    } else if(th.y < 7.5){
      // a circuit board
      alb = vec3(.12,.29,.2); gloss = .45;
      if(inf.x > .5 && inf.x < 1.5) alb = vec3(.12,.4,.22);
      else if(inf.x > 1.5 && inf.x < 2.5){ alb = vec3(.86,.69,.33); metal = 1.; }
      else if(inf.x > 2.5 && inf.x < 3.5){ alb = vec3(.07,.07,.08); gloss = .25; }
      else if(inf.x > 3.5 && inf.x < 4.5){ alb = vec3(.74,.74,.76); metal = 1.; }
      else if(inf.x > 4.5 && inf.x < 5.5) alb = vec3(.12,.11,.1);
      else if(inf.x > 5.5 && inf.x < 6.5){ alb = vec3(.75,.76,.78); metal = .8; }
      else if(inf.x > 6.5 && inf.x < 7.5) alb = vec3(.88,.88,.84);
      else if(inf.x > 7.5 && inf.x < 8.5) alb = vec3(.06);
      else if(inf.x > 8.5){ alb = vec3(.86,.69,.33); metal = 1.; }
    } else if(th.y < 8.5){
      // a resistor: brown, black, red or orange, gold
      if(inf.x > .5){ alb = vec3(.75,.76,.78); metal = 1.; }
      else {
        alb = vec3(.82,.72,.55);
        float x = inf.y, c3 = hash(vec2(inf.z*7.1, 3.));
        alb = mix(alb, vec3(.38,.2,.09), smoothstep(.035, .02, abs(x + .27)));
        alb = mix(alb, vec3(.06), smoothstep(.035, .02, abs(x + .15)));
        alb = mix(alb, c3 < .5 ? vec3(.68,.12,.08) : vec3(.86,.42,.08), smoothstep(.035, .02, abs(x + .03)));
        alb = mix(alb, vec3(.78,.62,.26), smoothstep(.035, .02, abs(x - .25)));
        gloss = .2;
      }
    } else {
      // a chip: black epoxy, tin legs, the dimple that marks pin one
      alb = inf.x > .5 && inf.x < 1.5 ? vec3(.74,.75,.77) : vec3(.085,.085,.095);
      metal = inf.x > .5 && inf.x < 1.5 ? 1. : 0.; gloss = .2;
    }
    // they belong to the beach: no brighter and no more saturated than what the sea would leave, sand in their hollows
    // and over their edges, a little of the sand's colour thrown up into their sides, and the same sun and sky
    alb = mix(vec3(dot(alb, vec3(.3, .55, .15))), alb, metal > .5 ? .92 : .85);
    alb *= 1. - .28*wet; gloss += .45*wet;
    float dust = (smoothstep(.64, .85, vnoise(TL*.42 + inf.z*13.))*.28 + step(.97, hash(floor(TL*.8) + inf.z*7.))*.35)*(1. - smoothstep(1.5, 5., th.x));
    dust = clamp(max(dust, .65*smoothstep(0., .8, bkP - th.x + 1.1)), 0., 1.);
    alb = mix(alb, sand, dust*.85);
    float nlo = min(max(dot(no, L), 0.)/L.z, 1.9), mk = clamp(metal, 0., 1.)*(1. - dust);
    vec3 env = mix(sand*vec3(.94, .9, .84), sky*.95, pow(max(no.z, 0.), 3.));          // a polished face mirrors sand at its sides, sky above
    vec3 tc = alb*(sky + sun*nlo*sh)*mix(.7, 1., smoothstep(.3, 2.5, th.x));          // darker where it meets the sand
    tc += alb*sand*.12*(1. - no.z);
    tc = mix(tc, alb*env*(.5 + .5*sh) + alb*sun*nlo*sh*.6, mk*.35);
    tc += gloss*sh*pow(max(dot(no, hv), 0.), 42.)*vec3(.5)*(1. - dust);
    tc += mk*sh*alb*(pow(max(dot(no, hv), 0.), 16.)*.9 + pow(max(dot(no, hv), 0.), 90.)*1.3);   // metal: the sun as a sheen in its own colour
    col = mix(col, tc, smoothstep(.12, .7, th.x)*(1. - smoothstep(-.5, .4, bkP - th.x + .7)));   // where the bank is higher, sand shows
  }
  // Tufts of beach grass. Every blade stands up from the sand, so its shadow lies the further out the higher the blade is
  // there; and the wind moves a blade the more the further up it one looks. Both are read off the one drawing of a tuft.
  if(busy) for(int i = 0; i < 16; i++){
    if(i >= uGrN) break;
    vec4 g = uGr[i]; vec2 d = (P - g.xy)/g.z;
    if(abs(d.x) > 2.3 || abs(d.y) > 2.3) continue;
    float cr = cos(g.w*7.), sr = sin(g.w*7.);
    vec2 sdir = vec2(-LXY.x, LXY.y)*(.34/tanEl);                            // where the tip's shadow lies, in tuft sizes
    // shadow: guess how high the blade is that shades this spot, look, and look again
    float hf = clamp(length(d)*.8, 0., 1.);
    for(int k = 0; k < 2; k++){ vec2 q = mat2(cr, -sr, sr, cr)*(d - sdir*hf)*.5 + .5; vec3 tq = textureLod(uTuft, clamp(q, 0., 1.), 1.5).rgb; hf = tq.r > .05 ? tq.b/tq.r : hf; }
    vec2 qs = mat2(cr, -sr, sr, cr)*(d - sdir*hf)*.5 + .5;
    float shd = (qs.x > 0. && qs.x < 1. && qs.y > 0. && qs.y < 1.) ? textureLod(uTuft, qs, 1.6).r : 0.;
    col *= 1. - .42*smoothstep(.08, .6, shd);
    // the blades themselves, leaning with the wind
    if(abs(d.x) < 1.1 && abs(d.y) < 1.1){
      vec3 t0 = texture(uTuft, clamp(mat2(cr, -sr, sr, cr)*d*.5 + .5, 0., 1.)).rgb;
      float up = t0.r > .05 ? t0.b/t0.r : clamp(length(d), 0., 1.);
      vec2 lean = vec2(.83, .56)*.1*up*up*(.6*sin(uT*1.7 + g.w*40. + dot(P, vec2(.011, .007))) + .4*sin(uT*2.9 + g.w*71.) + .35);
      vec3 tb = texture(uTuft, clamp(mat2(cr, -sr, sr, cr)*(d - lean)*.5 + .5, 0., 1.)).rgb;
      if(tb.r > .02){
        float tone = tb.g/tb.r, hgt = tb.b/tb.r;
        vec3 gc = mix(vec3(.5,.57,.37), vec3(.84,.77,.54), tone)*(.7 + .42*hgt);         // grey-green marram, straw where it has died back
        col = mix(col, gc*(sky + sunC*sh*1.2), smoothstep(.1, .75, tb.r));
      }
    }
  }
  col += stoneK*metal*sh*pow(max(dot(normalize(n + vec3(0., (brush - .75)*.3, 0.)), hv), 0.), 18.)*vec3(1.,.87,.6)*.95;   // brushed metal: the sheen runs in streaks
  if(metal > .5){                                                  // a cut edge: bright where it faces the sun, dark where it turns away
    float rim = smoothstep(2.8, .5, st.w)*stoneK, fac = dot(normalize(vec2(-gx, -gy) + 1e-5), LXY)*smoothstep(.05, .5, length(vec2(gx, gy)));
    col += rim*max(fac, 0.)*sh*vec3(.34,.3,.2); col *= 1. - rim*max(-fac, 0.)*.4;
  }

  vec2 drift = vec2(sn(Pd*.005 + vec2(0., uT*.06)), sn(Pd*.005 + vec2(4.3, -uT*.05)));   // the sheet does not move as one
  if(cover > .001){
    // clear, shallow water: the sand shows through, greener and bluer the deeper it stands
    col = mix(col, col*vec3(.82,.935,.93) + vec3(.012,.034,.032)*deep, cover*(.35 + .5*deep));
    // light through moving water gathers into a net on the ground
    float net = 0.; if(uLite < .5) net = smoothstep(.2, 0., web(Pd*.028 + drift*.5));
    col += cover*sh*net*(.06 + .09*(1. - deep))*vec3(1.,.98,.92);
    // the surface catches the sun in moving streaks
    vec2 wn = vec2(vnoise(Pd*.04 + vec2(uT*.7, 0.)), vnoise(Pd*.04 + vec2(3., uT*.6))) - .5;
    col += cover*deep*pow(max(dot(normalize(vec3(wn*.5, 1.)), hv), 0.), 60.)*.22;
  }
  // foam: a bubbly line at the front; what it leaves behind drains into a lace that thins until it is gone
  float edge = exp(-pow((wtr - 5.)/7., 2.))*step(-2.5, wtr);
  float left = max(hm.b, cover*smoothstep(.6, .8, vnoise(Pd*vec2(.03,.012) + vec2(0., -uT*.2) + uWave.y*5.))*.35);
  float foam = 0.;
  if(edge + left > .004){
    float amt = clamp(edge + left, 0., 1.);
    float lace;
    if(uLite > .5) lace = smoothstep(.42, .72, vnoise(Pd*.21 + vec2(0., uT*.5))*.62 + vnoise(Pd*.52 - vec2(uT*.3, 0.))*.5);
    else { float w1 = web(Pd*vec2(.036,.05) + drift*.7), w2 = web(Pd*vec2(.085,.11) + 3.1 + drift*1.3);
      lace = max(smoothstep(.04 + .36*amt, 0., w1), .75*smoothstep(.03 + .3*amt, 0., w2)); }
    float bubbles = .75 + .25*vnoise(Pd*.9 + uT);
    foam = clamp(edge*(.62 + .5*lace)*bubbles + left*lace*.9, 0., 1.);
  }
  col = mix(col, vec3(.985,.99,.985)*(.88 + .12*sh), foam*.92);

  // ── the amber: one object ──
  vec2 Pu = gl_FragCoord.xy/uScale; float hCss = uRes.y/uScale;
  if(uGem.z > 1.) col = amber(col, Pu, vec2(uGem.x, hCss - uGem.y), uGem.z, .6, 1., 1., L, LXY);
  if(uBeadK > .001) col = amber(col, Pu, vec2(uBead.x, hCss - uBead.y), uBead.z, uBead.w, uBeadK, 0., L, LXY);

  col += (hash(gl_FragCoord.xy + 91.7) - .5)/255.;
  o = vec4(col, 1.);
}`;

  const compile = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.error(gl.getShaderInfoLog(s)); return null; }
    return s;
  };
  const program = fs => {
    const p = gl.createProgram(), v = compile(gl.VERTEX_SHADER, VS), f = compile(gl.FRAGMENT_SHADER, fs);
    if (!v || !f) return null;
    gl.attachShader(p, v); gl.attachShader(p, f); gl.bindAttribLocation(p, 0, 'a'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(p)); return null; }
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace('[0]', '')] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  };
  const tracks = program(TRACKS), height = program(HEIGHT), shade = program(SHADE);
  if (!tracks || !height || !shade) return null;

  gl.bindVertexArray(gl.createVertexArray());
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  let scale = 1, q = 1, W = 0, Ht = 0, tx = 1.25, ok = false, cur = 0, simScroll = 0, fresh = true;
  let D = [], Hm = null;
  const segs = [], segW = [], segA = []; const segBuf = new Float32Array(96), segWBuf = new Float32Array(24), segAgeBuf = new Float32Array(24);
  // Tracks live for half a minute wherever they are, in sight or not. The sand map only covers the screen, so every stroke
  // is also noted down (document px, with its time), and laid again when the sand it lies in comes back into view.
  const LOG = [], again = []; let frameNo = 0;
  function note(x0, y0, x1, y1, w, stay) {
    const now = performance.now() / 1000, L = LOG[LOG.length - 1];
    // a stroke that simply carries on the last one makes it longer, as long as it stays short and straight enough
    if (L && L[4] === w && !L[7] === !stay && now - L[5] < .5 && Math.abs(L[2] - x0) < .6 && Math.abs(L[3] - y0) < .6 && Math.hypot(x1 - L[0], y1 - L[1]) < 13) { L[2] = x1; L[3] = y1; return; }
    LOG.push([x0, y0, x1, y1, w, now, -9, !!stay]);
  }
  const forget = () => { for (let i = LOG.length - 1; i >= 0; i--) if (LOG[i][7]) LOG.splice(i, 1); };   // what was meant to stay may go now

  const target = () => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, W, Ht, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const good = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    return { t, f, good };
  };
  const free = x => { if (x) { gl.deleteTexture(x.t); gl.deleteFramebuffer(x.f); } };

  // small textures fed from JS: heading atlas, the circle's drawn state, pine branches
  const mkTex = (unit, wrap, mip, wrapT = gl.CLAMP_TO_EDGE) => {
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    if (mip) gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
    return t;
  };
  const txtTex = mkTex(1, gl.CLAMP_TO_EDGE, true), ringTex = mkTex(2, gl.REPEAT, false), pineTex = mkTex(3, gl.CLAMP_TO_EDGE, true), townTex = mkTex(4, gl.CLAMP_TO_EDGE, true),
    brassTex = mkTex(5, gl.MIRRORED_REPEAT, true, gl.MIRRORED_REPEAT), tuftTex = mkTex(6, gl.CLAMP_TO_EDGE, true), plateTex = mkTex(7, gl.CLAMP_TO_EDGE, true);
  let brassOn = 0;
  const ringPx = new Uint8Array(128 * 16 * 4);
  function setCanvasTex(unit, t, cv) {
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv); gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
  }
  const setText = cv => setCanvasTex(1, txtTex, cv);
  const setPine = cv => setCanvasTex(3, pineTex, cv);
  const setTown = cv => setCanvasTex(4, townTex, cv);
  const setBrass = im => { setCanvasTex(5, brassTex, im); brassOn = 1; };
  const setTuft = cv => setCanvasTex(6, tuftTex, cv);
  const setPlates = cv => setCanvasTex(7, plateTex, cv);
  function setRing(sites, ells) {
    for (let i = 0; i < 128; i++) {
      for (let k = 0; k < sites.length; k++) ringPx[((k + 1) * 128 + i) * 4] = Math.round(clamp(sites[k].drawn[i]) * 255);
      for (const e of ells) ringPx[(e.row * 128 + i) * 4] = Math.round(clamp(e.drawn[i]) * 255);
    }
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, ringTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 128, 16, 0, gl.RGBA, gl.UNSIGNED_BYTE, ringPx);
    gl.activeTexture(gl.TEXTURE0);
  }

  // output resolution may drop on slow machines; the sand maps must survive that
  function sizeCanvas() {
    scale = Math.min(devicePixelRatio || 1, TIER.level === 2 ? 1.5 : 1) * q;       // sand is soft: beyond 1.5 device pixels per px only the fan notices
    canvas.width = Math.round(S.vw * scale); canvas.height = Math.round(S.vh * scale);
  }
  function resize() {
    sizeCanvas();
    const cell = TIER.level === 2 ? 1.25 : 1.7;              // css px per cell of the sand maps
    W = Math.max(64, Math.round(S.vw / cell)); Ht = Math.max(64, Math.round(S.vh / cell)); tx = S.vw / W;
    D.forEach(free); free(Hm);
    D = [target(), target()]; Hm = target();
    ok = D[0].good && D[1].good && Hm.good; cur = 0;
    simScroll = Math.round(scrollY / tx); fresh = true;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // strokes arrive in screen css px; w is the half-width of whatever is dragged through the sand
  const line = []; let lineW = 8;   // the path since the last frame and what drew it (8 finger, negative: levelling hand)
  function stroke(x0, y0, x1, y1, w, keep, age = 0) { if (segW.length < 2) { segs.push(x0, y0, x1, y1); segW.push(w); segA.push(age); } if (keep || age < 0) note(x0, y0 + scrollY, x1, y1 + scrollY, w, age < 0); }
  function finger(x0, y0, x1, y1, w = 8) {
    const n = line.length;
    if (!n || w !== lineW || line[n - 2] !== x0 || line[n - 1] !== y0) { if (n >= 4) flushLine(); line.length = 0; line.push(x0, y0); lineW = w; }
    line.push(x1, y1);
  }
  function flushLine() {
    const pts = line.length / 2; if (pts < 2) return;
    const room = 6 - segW.length; if (room <= 0) return;
    const k = Math.min(room, pts - 1);
    for (let i = 0; i < k; i++) {
      const a = Math.round(i * (pts - 1) / k) * 2, b = Math.round((i + 1) * (pts - 1) / k) * 2;
      segs.push(line[a], line[a + 1], line[b], line[b + 1]); segW.push(lineW); segA.push(0);
      if (lineW > 0) note(line[a], line[a + 1] + scrollY, line[b], line[b + 1] + scrollY, lineW);
    }
  }

  let acc = 0, frames = 0, slow = 0, quick = 0, tried = null, capped = false, verySlow = 0;
  function render(u, dt) {
    if (!ok) return;
    const wave = [WAVE.y, WAVE.seed, u.t, WAVE.on ? 1 : 0];

    // 1 tracks
    const want = u.scroll / tx; let di = Math.round(want) - simScroll;
    if (Math.abs(di) >= Ht) di = di > 0 ? Ht : -Ht;
    simScroll = Math.round(want);
    flushLine(); line.length = 0;
    let n = segW.length;
    segBuf.fill(0); segWBuf.fill(8); segAgeBuf.fill(0);
    for (let i = 0; i < n; i++) { segBuf.set(segs.slice(i * 4, i * 4 + 4), i * 4); segWBuf[i] = segW[i]; segAgeBuf[i] = segA[i]; }
    segs.length = 0; segW.length = 0; segA.length = 0;
    // sand that has just come back into view: whatever was drawn there in the last half minute is laid again, with its age
    { const now = performance.now() / 1000; frameNo++;
      if (!(frameNo % 90)) for (let i = LOG.length - 1; i >= 0; i--) if (!LOG[i][7] && now - LOG[i][5] > 31) LOG.splice(i, 1);
      const top = fresh || Math.abs(di) >= Ht ? u.scroll : di > 0 ? u.scroll + S.vh - di * tx : di < 0 ? u.scroll : 1e9;
      const bot = fresh || Math.abs(di) >= Ht ? u.scroll + S.vh : di > 0 ? u.scroll + S.vh : di < 0 ? u.scroll - di * tx : -1e9;
      if (top < bot) for (const L of LOG) { if (L[6] > frameNo - 4 || now - L[5] < .25) continue; if (Math.max(L[1], L[3]) > top - 30 && Math.min(L[1], L[3]) < bot + 30) { L[6] = frameNo; again.push(L); } }
      if (again.length > 900) again.splice(0, again.length - 900);
      while (again.length && n < 24) { const L = again.shift(); segBuf.set([L[0], L[1] - u.scroll, L[2], L[3] - u.scroll], n * 4); segWBuf[n] = L[4]; segAgeBuf[n] = L[7] ? -1 : Math.min(now - L[5], 119); n++; }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, D[1 - cur].f); gl.viewport(0, 0, W, Ht);
    gl.useProgram(tracks.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, D[cur].t);
    let U = tracks.u;
    gl.uniform1i(U.uPrev, 0); gl.uniform1i(U.uShift, di); gl.uniform1i(U.uSegN, n);
    gl.uniform1f(U.uTx, tx); gl.uniform1f(U.uScroll, u.scroll); gl.uniform1f(U.uLift, u.lift); gl.uniform1f(U.uLiftAll, u.liftAll);
    gl.uniform1f(U.uWash, 1 - Math.exp(-dt * 2.6)); gl.uniform1f(U.uDry, Math.exp(-dt / 11)); gl.uniform1f(U.uFoamK, Math.exp(-dt / 2.4));
    gl.uniform4fv(U.uSeg, segBuf); gl.uniform1fv(U.uSegW, segWBuf); gl.uniform1fv(U.uSegAge, segAgeBuf);
    gl.uniform1f(U.uDt, dt); gl.uniform1f(U.uFade, 1 - Math.exp(-dt / 1.1));
    gl.uniform1i(U.uTxt, 1); gl.uniform1f(U.uFresh, fresh ? 1 : 0); fresh = false;
    gl.uniform1i(U.uRing, 2); gl.uniform4fv(U.uSite, u.sites);
    gl.uniform4fv(U.uSnail, u.snail); gl.uniform3f(U.uSnailT, SNAIL.TH, SNAIL.c, SNAIL.a0);
    gl.uniform4fv(U.uEll, u.ell); gl.uniform2fv(U.uEllT, u.ellT);
    gl.uniform4fv(U.uPat, u.pat); gl.uniform4fv(U.uPatA, u.patA); gl.uniform4fv(U.uPatB, u.patB); gl.uniform1fv(U.uPatC, u.patC); gl.uniform4fv(U.uPatW, u.patW); gl.uniform4fv(U.uPatV, u.patV); gl.uniform4fv(U.uPatU, u.patU);
    gl.uniform4fv(U.uTxtRect, u.txtRect); gl.uniform4fv(U.uTxtUV, u.txtUV); gl.uniform4fv(U.uTxtA, u.txtTrk);
    gl.uniform4fv(U.uWave, wave); gl.uniform1f(U.uVw, S.vw);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    cur = 1 - cur;

    // 2 height
    gl.bindFramebuffer(gl.FRAMEBUFFER, Hm.f);
    gl.useProgram(height.p); U = height.u;
    gl.bindTexture(gl.TEXTURE_2D, D[cur].t);
    gl.uniform1i(U.uD, 0);
    gl.uniform1f(U.uTx, tx); gl.uniform1f(U.uScroll, u.scroll); gl.uniform1f(U.uRem, want - simScroll);
    gl.uniform3f(U.uBead, u.bx, u.by, u.beadK > .01 ? u.br : 0); gl.uniform3f(U.uGem, u.gx, u.gy, u.gr); gl.uniform1f(U.uSink, u.sink);
    gl.uniform4fv(U.uSt, u.st); gl.uniform4fv(U.uStT, u.stT); gl.uniform4fv(U.uOb, u.ob); gl.uniform4fv(U.uObT, u.obT); gl.uniform1i(U.uStN, u.nSt); gl.uniform1i(U.uObN, u.nOb);
    gl.uniform1fv(U.uCurve, u.curve); gl.uniform4fv(U.uCurveBox, u.curveBox); gl.uniform4fv(U.uGr, u.gr); gl.uniform1i(U.uGrN, u.nGr);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3 shade
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(shade.p); U = shade.u;
    gl.bindTexture(gl.TEXTURE_2D, Hm.t);
    gl.uniform1i(U.uH, 0); gl.uniform1i(U.uPine, 3); gl.uniform1i(U.uTown, 4); gl.uniform1i(U.uBrass, 5); gl.uniform1i(U.uTuft, 6); gl.uniform1i(U.uPlateTx, 7); gl.uniform4fv(U.uStU, u.stU); gl.uniform1f(U.uBrassOn, brassOn); gl.uniform2f(U.uRes, canvas.width, canvas.height);
    gl.uniform4fv(U.uGr, u.gr); gl.uniform1i(U.uGrN, u.nGr);
    gl.uniform4fv(U.uGoth, u.goth);
    gl.uniform1f(U.uTx, tx); gl.uniform1f(U.uScale, scale); gl.uniform1f(U.uScroll, u.scroll); gl.uniform1f(U.uScrollDev, Math.round(u.scroll * scale));
    gl.uniform1f(U.uLite, TIER.level < 2 ? 1 : 0); gl.uniform1i(U.uSteps, TIER.level < 2 ? 12 : 20); gl.uniform1f(U.uReach, TIER.level < 2 ? 1.45 : 1);
    gl.uniform1f(U.uT, u.t); gl.uniform1f(U.uEl, SUN.el); gl.uniform2f(U.uLxy, SUN.lx, SUN.ly); gl.uniform1f(U.uWarm, u.warm);
    gl.uniform4f(U.uBead, u.bx, u.by, u.br, u.roll); gl.uniformMatrix3fv(U.uBeadRot, false, ROT); gl.uniform1f(U.uBeadK, u.beadK); gl.uniform3f(U.uGem, u.gx, u.gy, u.gr);
    gl.uniform4fv(U.uTwig, u.twigs); gl.uniform2f(U.uPtr, S.mx, S.my);
    gl.uniform4fv(U.uSt, u.st); gl.uniform4fv(U.uStT, u.stT); gl.uniform4fv(U.uOb, u.ob); gl.uniform4fv(U.uObT, u.obT); gl.uniform1i(U.uStN, u.nSt); gl.uniform1i(U.uObN, u.nOb);
    gl.uniform4fv(U.uWave, wave); gl.uniform1f(U.uVw, S.vw);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // If frames stay slow for several seconds, draw fewer pixels — never below two thirds, and not for a hiccup. Then look
    // whether that helped. If it did not, something else is holding the frame rate (a laptop saving power halves it, so does
    // a 30 Hz screen): back to full sharpness, and leave it alone. When there is room again, come back up.
    if (dt < .049 && !document.hidden) { acc += dt; frames++; }
    if (frames >= 90) {
      const avg = acc / frames; acc = 0; frames = 0;
      if (!TIER.forced && !capped && !tried && TIER.level > 0 && q <= .67 && avg > .03) { if (++verySlow >= 2) { verySlow = 0; q = 1; slow = quick = 0; lowerTier(); return; } } else verySlow = 0;
      if (tried) { if (avg > tried.avg * .88) { q = tried.q; sizeCanvas(); capped = true; } tried = null; slow = 0; quick = 0; }
      else if (avg > .0245) { quick = 0; if (!capped && ++slow >= 3 && q > .67) { tried = { q, avg }; q = Math.max(.66, q * .85); sizeCanvas(); slow = 0; } }
      else if (avg < .0175) { slow = 0; capped = false; if (++quick >= 10 && q < 1) { q = Math.min(1, q / .85); sizeCanvas(); quick = 0; } }
      else { slow = 0; quick = 0; }
    }
  }

  resize();
  return ok ? { render, resize, stroke, finger, setText, setRing, setPine, setTown, setBrass, setTuft, setPlates, forget } : null;
}

/* ═══════════════ Headings written into the sand ═══════════════
   Every glyph is drawn into an atlas exactly where the browser laid it out, so
   the carved text matches the real, selectable DOM text underneath. */
const TXT = { items: [], rect: new Float32Array(24), uv: new Float32Array(24), trk: new Float32Array(24) };
function buildSandText() {
  if (!sand) return;
  const PAD = 20, mctx = document.createElement('canvas').getContext('2d');
  const items = $$('[data-sand]').map(el => {
    const r = el.getBoundingClientRect(), glyphs = [], tops = [];
    let bx0 = 1e9, bx1 = -1e9, by0 = 1e9, by1 = -1e9;
    // a letter thinner than a finger cannot be read in sand: small type stays ordinary text
    const off = parseFloat(getComputedStyle(el).fontSize) < 60;
    el.classList.toggle('is-inked', off);
    if (!off) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
      for (let node; (node = walker.nextNode());) {
        const cs = getComputedStyle(node.parentElement);
        const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        mctx.font = font; const asc = mctx.measureText('Hg').fontBoundingBoxAscent;
        for (let i = 0; i < node.length; i++) {
          const ch = node.data[i]; if (/\s/.test(ch)) continue;
          range.setStart(node, i); range.setEnd(node, i + 1);
          const cr = range.getBoundingClientRect(); if (!cr.width) continue;
          glyphs.push({ ch, font, x: cr.left - r.left + PAD, y: cr.top - r.top + PAD + asc });
          const mid = cr.top + cr.height / 2; if (!tops.some(v => Math.abs(v - mid) < cr.height * .45)) tops.push(mid);
          bx0 = Math.min(bx0, cr.left); bx1 = Math.max(bx1, cr.right); by0 = Math.min(by0, cr.top); by1 = Math.max(by1, cr.bottom);
        }
      }
    }
    return { el, off, lines: Math.max(1, tops.length), glyphs, w: r.width + 2 * PAD, h: r.height + 2 * PAD, x: r.left - PAD, y: r.top + scrollY - PAD, pad: PAD / (r.height + 2 * PAD), uv: [0, 0, 0, 0], p: 0, pp: 0, seen: false,
      b: bx1 > bx0 ? { x: bx0, y: by0 + scrollY, w: bx1 - bx0, h: by1 - by0 } : null, ell: null };
  });
  // shelves: tallest first, side by side as long as they fit
  const on = items.filter(i => !i.off).sort((a, b) => b.h - a.h), AW = Math.max(1600, ...on.map(i => i.w));
  let sx = 0, sy = 0, sh = 0;
  on.forEach(i => { if (sx + i.w > AW) { sx = 0; sy += sh; sh = 0; } i.ax = sx; i.ay = sy; sx += i.w; sh = Math.max(sh, i.h); });
  const AH = Math.max(1, sy + sh), sA = Math.min(1.5, 2048 / AW, 4096 / AH);
  const cv = document.createElement('canvas'); cv.width = Math.ceil(AW * sA); cv.height = Math.ceil(AH * sA);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.fillStyle = '#fff'; ctx.scale(sA, sA);
  on.forEach(it => {
    it.glyphs.forEach(g => { ctx.font = g.font; ctx.fillText(g.ch, g.x + it.ax, g.y + it.ay); });
    it.uv = [it.ax * sA / cv.width, it.ay * sA / cv.height, it.w * sA / cv.width, it.h * sA / cv.height];
  });
  items.forEach((it, n) => { const old = TXT.items[n]; if (old && old.el === it.el) { it.p = it.pp = old.p; it.seen = old.seen; it.washed = old.washed; it.oldEll = old.ell; } });
  TXT.items = items;
  sand.setText(cv);
}

/* What is written on the brass plates, drawn once into one picture: every letter exactly where the browser laid it out
   (the real text stays in the page, invisible, for selecting, for links and for screen readers), the fine rules between
   rows, the little arrows. The sand shader cuts that picture into the metal. Brighter = cut deeper. */
function buildPlates() {
  if (!sand) return;
  const plates = M.stones.filter(o => o.kind === 1 && o.el), PADX = 2;
  const sorted = plates.slice().sort((a, b) => b.dom.h - a.dom.h), AW = Math.max(900, ...plates.map(o => o.dom.w + 2 * PADX));
  let sx = 0, sy = 0, sh = 0;
  sorted.forEach(o => { const w = o.dom.w + 2 * PADX, h = o.dom.h + 2 * PADX; if (sx + w > AW) { sx = 0; sy += sh; sh = 0; } o.ax = sx + PADX; o.ay = sy + PADX; sx += w; sh = Math.max(sh, h); });
  const AH = Math.max(1, sy + sh), SA = Math.min(2, 2048 / AW, 4096 / AH);
  const cv = document.createElement('canvas'); cv.width = Math.ceil(AW * SA); cv.height = Math.ceil(AH * SA);
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.scale(SA, SA);
  const mctx = document.createElement('canvas').getContext('2d'), grey = v => `rgb(${v},${v},${v})`;
  for (const o of plates) {
    const R = o.el.getBoundingClientRect(), ox = o.ax - R.left, oy = o.ay - R.top;
    ctx.save(); ctx.beginPath(); ctx.rect(o.ax, o.ay, o.dom.w, o.dom.h); ctx.clip();
    // rules and rings: wherever an element inside has a border
    for (const e of [o.el, ...o.el.querySelectorAll('*')]) {
      const cs = getComputedStyle(e), r = e.getBoundingClientRect(); if (!r.width || !r.height) continue;
      ctx.fillStyle = grey(120); ctx.strokeStyle = grey(150);
      if (e !== o.el && parseFloat(cs.borderTopWidth) > .4 && parseFloat(cs.borderRadius) < 1) ctx.fillRect(r.left + ox, r.top + oy - .5, r.width, 1.1);
      if (e !== o.el && parseFloat(cs.borderBottomWidth) > .4 && parseFloat(cs.borderRadius) < 1) ctx.fillRect(r.left + ox, r.bottom + oy - .6, r.width, 1.1);
      if (e.matches('.hero__scroll i')) {                       // the ring with its arrow
        const cx = r.left + ox + r.width / 2, cy = r.top + oy + r.height / 2; ctx.lineWidth = 1.3; ctx.strokeStyle = grey(230);
        ctx.beginPath(); ctx.arc(cx, cy, r.width / 2 - .7, 0, 6.2832); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx, cy - 6); ctx.lineTo(cx, cy + 6); ctx.moveTo(cx - 3.5, cy + 2.5); ctx.lineTo(cx, cy + 6); ctx.lineTo(cx + 3.5, cy + 2.5); ctx.stroke();
      }
      if (e.matches('.works summary')) {                         // the little chevron: down when closed, up when open
        const cx = r.right + ox - 5, cy = r.top + oy + parseFloat(cs.paddingTop) + 9, up = e.parentElement.open ? -1 : 1; ctx.lineWidth = 1.2; ctx.strokeStyle = grey(210);
        ctx.beginPath(); ctx.moveTo(cx - 4, cy - 2 * up); ctx.lineTo(cx, cy + 2 * up); ctx.lineTo(cx + 4, cy - 2 * up); ctx.stroke();
      }
    }
    // the letters
    const walker = document.createTreeWalker(o.el, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let node; (node = walker.nextNode());) {
      const pe = node.parentElement, cs = getComputedStyle(pe); if (!pe.getClientRects().length) continue;
      { const d = pe.closest('details'); if (d && !d.open && !pe.closest('summary')) continue; }      // what a closed entry keeps folded away is not cut
      const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`, upper = cs.textTransform === 'uppercase';
      mctx.font = font; const asc = mctx.measureText('Hg').fontBoundingBoxAscent;
      ctx.font = font; ctx.fillStyle = grey(pe.closest('.sec-head__no,.step__no,.svc__no,dt,small,.works__y,.works__head span + span,.step__live') ? 214 : 255);
      const small = parseFloat(cs.fontSize) < 15; if (small) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = .5; }     // small type is cut a little wider, or the cutter loses it
      for (let i = 0; i < node.length; i++) {
        const ch = node.data[i]; if (/\s/.test(ch)) continue;
        range.setStart(node, i); range.setEnd(node, i + 1);
        const rs = range.getClientRects(); if (!rs.length) continue;
        let cr = rs[0];
        if (rs.length > 1) {                                       // a word split at the end of a line: one of the boxes is the hyphen
          const a = rs[0], z = rs[rs.length - 1];
          if (z.top > a.top + 2) { cr = z; ctx.fillText('-', a.left + ox, a.top + oy + asc); if (small) ctx.strokeText('-', a.left + ox, a.top + oy + asc); }
        }
        if (!cr.width) continue;
        ctx.fillText(upper ? ch.toUpperCase() : ch, cr.left + ox, cr.top + oy + asc); if (small) ctx.strokeText(upper ? ch.toUpperCase() : ch, cr.left + ox, cr.top + oy + asc);
      }
    }
    ctx.restore();
    o.uv = [o.ax / AW, o.ay / AH, o.dom.w / AW, o.dom.h / AH];
  }
  sand.setPlates(cv);
}

/* Beach grass that stands just outside the picture, drawn once: long blades that arch over and thin out to a point,
   a few of them carrying a seed head. Its shadow falls across the sand and sways. (The texture keeps its old name.) */
function drawPine() {
  const N = 1024, cv = document.createElement('canvas'); cv.width = cv.height = N;
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, N, N); ctx.fillStyle = '#fff'; ctx.scale(2, 2);
  let seed = 11; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const blade = (x, y, a, len, wd, head) => {
    const bend = (rnd() - .5) * 1.5, n = 22, L = [], R = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n, aa = a + bend * u * u, px = x + Math.cos(a + bend * u * .5) * len * u, py = y + Math.sin(a + bend * u * .5) * len * u;
      const w = wd * (1 - u) ** .7 + .25, nx = -Math.sin(aa), ny = Math.cos(aa);
      L.push([px + nx * w, py + ny * w]); R.push([px - nx * w, py - ny * w]);
    }
    ctx.beginPath(); L.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)); R.reverse().forEach(([px, py]) => ctx.lineTo(px, py)); ctx.closePath(); ctx.fill();
    if (head) { const [hx, hy] = L[n], ha = a + bend; ctx.save(); ctx.translate(hx, hy); ctx.rotate(ha); ctx.beginPath(); ctx.ellipse(-len * .07, 0, len * .085, 2.6, 0, 0, 6.2832); ctx.fill(); ctx.restore(); }
  };
  for (let i = 0; i < 34; i++) {
    const along = rnd(), onTop = rnd() < .5, x = onTop ? along * 190 - 20 : -14 - rnd() * 10, y = onTop ? -14 - rnd() * 10 : along * 190 - 20;
    blade(x, y, Math.PI / 4 + (rnd() - .5) * 1.25, 190 + rnd() * 290, 2.2 + rnd() * 2.4, rnd() < .22);
  }
  return cv;
}

/* A tuft of beach grass seen from above, drawn once: blades that fan out from one root and arch over.
   Red: where a blade is. Green: how straw-coloured it is. Blue: how far up the blade (0 at the root, 1 at the tip). */
function drawTuft() {
  const N = 512, cv = document.createElement('canvas'); cv.width = cv.height = N;
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, N, N); ctx.lineCap = 'round';
  let seed = 29; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 90; i++) {
    const a = rnd() * 6.2832, len = N * (.16 + .32 * Math.sqrt(rnd())), bend = (rnd() - .5) * 1.5, tone = Math.round(255 * (rnd() < .42 ? .65 + .35 * rnd() : .4 * rnd()));
    const r0 = 4 + rnd() * 10, n = 14; let px = N / 2 + Math.cos(a) * r0, py = N / 2 + Math.sin(a) * r0;
    for (let k = 1; k <= n; k++) {
      const u = k / n, aa = a + bend * u * u, nx = N / 2 + Math.cos(a + bend * u * .5) * (r0 + len * u), ny = N / 2 + Math.sin(a + bend * u * .5) * (r0 + len * u);
      ctx.strokeStyle = `rgb(255,${tone},${Math.round(255 * u)})`; ctx.lineWidth = 2.6 * (1 - u) ** .8 + .8;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(nx, ny); ctx.stroke(); px = nx; py = ny;
    }
  }
  return cv;
}

/* Lübeck, as its shadow: the twin spires of St. Marien, a stepped gable, the Holstentor. Drawn once, base at the top
   of the canvas, because a shadow starts at the foot of what throws it. */
function drawTown() {
  const N = 1024, cv = document.createElement('canvas'); cv.width = cv.height = N;
  const c = cv.getContext('2d'); c.fillStyle = '#000'; c.fillRect(0, 0, N, N); c.fillStyle = '#fff';
  const poly = pts => { c.beginPath(); pts.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y)); c.closePath(); c.fill(); };
  const spire = (x, w, body, tip) => { c.fillRect(x - w / 2, 0, w, body); poly([[x - w / 2, body], [x + w / 2, body], [x + w * .1, tip - 30], [x, tip], [x - w * .1, tip - 30]]); };
  // St. Marien: two towers with tall helms, the nave between and behind them, a ridge turret
  spire(250, 92, 470, 985); spire(372, 92, 470, 960);
  c.fillRect(204, 0, 330, 300); poly([[410, 300], [640, 300], [640, 380], [410, 430]]); c.fillRect(410, 0, 230, 300);
  poly([[566, 380], [584, 380], [576, 560]]);
  // a merchant's house with a stepped gable
  for (let i = 0; i < 6; i++) c.fillRect(660 + i * 13, 0, 150 - i * 26, 150 + i * 34);
  // the Holstentor: two round towers under cone roofs, a gabled gate between them
  c.fillRect(835, 0, 60, 250); poly([[828, 250], [902, 250], [865, 420]]);
  c.fillRect(945, 0, 60, 250); poly([[938, 250], [1012, 250], [975, 420]]);
  c.fillRect(895, 0, 50, 215); for (let i = 0; i < 3; i++) c.fillRect(901 + i * 6, 215 + i * 16, 38 - i * 12, 16);
  return cv;
}

/* ═══════════════ Grains in the air ═══════════════
   Sand thrown up by a finger, the stone or the writing tip flies ballistically.
   Seen from above a grain does not move with its height; its shadow does. */
function initSpray() {
  const c = $('#spray'); if (!c) return null;
  const ctx = c.getContext('2d'), G = [], MAX = 700, GRAV = 1500;
  let dpr = 1, dirty = false, tick = 0;
  function resize() { dpr = Math.min(devicePixelRatio || 1, 2); c.width = Math.round(S.vw * dpr); c.height = Math.round(S.vh * dpr); }
  function emit(x, y, dx, dy, n, power) {
    if (RM) return;
    const len = Math.hypot(dx, dy) || 1;
    for (let i = 0; i < n && G.length < MAX; i++) {
      const side = (Math.random() - .5) * 2, f = .25 + Math.random() * .75;
      G.push({ x: x + (Math.random() - .5) * 8, y: y + (Math.random() - .5) * 8, z: .5,
        vx: (dx / len * (20 + Math.random() * 70) - dy / len * side * 80) * power, vy: (dy / len * (20 + Math.random() * 70) + dx / len * side * 80) * power,
        vz: (110 + Math.random() * 190) * f * power, s: .9 + Math.random() * .7 });
    }
  }
  function draw(dt, dScroll) {
    if (!G.length) { if (dirty || !(tick++ % 30)) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height); dirty = false; } return; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, S.vw, S.vh); dirty = true;
    const k = 1 / Math.tan(SUN.el), sx = -SUN.lx * k, sy = SUN.ly * k;   // shadow offset per px of height (screen, y down)
    for (let i = G.length - 1; i >= 0; i--) {
      const g = G[i];
      g.vz -= GRAV * dt; g.z += g.vz * dt; g.x += g.vx * dt; g.y += g.vy * dt - dScroll;
      g.vx *= 1 - .9 * dt; g.vy *= 1 - .9 * dt;
      if (g.z <= 0) { G.splice(i, 1); continue; }
      ctx.fillStyle = 'rgba(64,52,34,.34)'; ctx.fillRect(g.x + g.z * sx - g.s * .5, g.y + g.z * sy - g.s * .5, g.s, g.s);
      ctx.fillStyle = 'rgba(184,168,136,.95)'; ctx.fillRect(g.x - g.s * .5, g.y - g.s * .5, g.s, g.s);
    }
  }
  resize();
  return { emit, draw, resize };
}

/* ═══════════════ Page ═══════════════ */
const sand = initSand();
const spray = initSpray();
if (sand) { document.documentElement.classList.add('has-sand'); sand.setPine(drawPine()); sand.setTown(drawTown()); sand.setTuft(drawTuft());
  const im = new Image(); im.onload = () => sand.setBrass(im); im.src = ASSETS + 'img/brass.webp'; }

const el = {
  body: document.body, nav: $('.nav'), brandDot: $('.nav__brand .dot'),
  heroAnchor: $('.hero__loop'),
  statement: $('.statement'),
  loop: $('.loop'), steps: $$('.step'), figs: $$('.step__fig'), objs: $$('[data-obj]'), phead: $('.person__head'), ptext: $('.person__text'),
  kreis: $('.kreis'),
  sheet: $('.person__sheet'), kontakt: $('.kontakt'), ringbtn: $('.ringbtn'),
};

(function splitWords(node) {
  [...node.childNodes].forEach(n => {
    if (n.nodeType === 3) {
      const frag = document.createDocumentFragment();
      n.textContent.split(/(\s+)/).forEach(tok => {
        if (!tok) return;
        if (/^\s+$/.test(tok)) frag.appendChild(document.createTextNode(' '));
        else { const s = document.createElement('span'); s.className = 'w'; s.textContent = tok; frag.appendChild(s); }
      });
      n.replaceWith(frag);
    } else if (n.nodeType === 1) splitWords(n);
  });
})(el.statement);
const words = $$('.statement .w');

/* measurements in document space */
const M = { twigs: new Float32Array(16), trains: [], freeObj: [] };
function measure() {
  S.vw = innerWidth; S.vh = innerHeight;
  const { vw, vh } = S, top = e => e.getBoundingClientRect().top + scrollY;
  M.mobile = vw <= 900;
  M.loopTop = top(el.loop); M.loopH = el.loop.offsetHeight;

  M.kreisTop = top(el.kreis); M.kreisH = el.kreis.offsetHeight;
  M.gem = { x: vw / 2, y: M.kreisH ? M.kreisTop + M.kreisH * .47 : -1e7, r: clamp(Math.min(vw, vh) * .105, 44, 104) };   // where the big amber lies
  M.stepC = el.steps.map(s => top(s) + s.offsetHeight / 2);
  M.loopEnd = M.stepC[3] - vh * .2;                           // from here the circle leaves the last step
  // the four places in the sand where the steps have their circle
  M.fig = el.figs.map(e => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + scrollY + r.height / 2, r: r.width / 2 * (220 / 260) }; });
  M.stTop = top(el.statement); M.stH = el.statement.offsetHeight;
  M.sheetTop = top(el.sheet); M.sheetEnd = M.sheetTop + el.sheet.offsetHeight;
  M.kTop = top(el.kontakt); M.kH = el.kontakt.offsetHeight;
  M.docH = Math.max(1, document.documentElement.scrollHeight - vh);
  {
    const track = r => clamp(r * .075, 9, 19) * .5;         // half-width of the stone's track for a circle of that size
    const put = (i, x, y, r) => Object.assign(SITES[i], { x, y, r, w: track(r) });
    const h = el.heroAnchor.getBoundingClientRect(); put(0, h.left + h.width / 2, h.top + scrollY + h.height / 2, h.width / 2);
    M.fig.forEach((f, i) => put(1 + i, f.x, f.y, f.r));
    const b = el.ringbtn.getBoundingClientRect(); put(5, b.left + b.width / 2, b.top + scrollY + b.height / 2, b.width / 2 * .98);
    M.hero = SITES[0];
    const g = M.gem, rOut = Math.min(vw * .44, vh * .43);
    SNAIL.r0 = g.r * 1.42 + clamp(rOut * .075, 9, 19);
    SNAIL.TH = clamp((rOut - SNAIL.r0) / 60, 1.5, 2.6) * 6.2831853; SNAIL.c = (rOut - SNAIL.r0) / SNAIL.TH;
    SNAIL.a0 = 5.3 - SNAIL.TH;
    put(6, g.x, g.y, rOut);
  }
  // where the pines stand: origin x, y (document), size, angle of the branch
  const sz = clamp(vw * .5, 380, 760);
  M.twigs.set([
    -40, -60, sz, 0,
    vw + 40, M.stTop - vh * .25, sz * .95, Math.PI * .56,
    vw + 40, M.loopEnd + vh * .75, sz * .9, Math.PI * .6,
    vw + 40, M.kTop + vh * .02, sz, Math.PI * .58,
  ]);
  S.wake = 14;
  buildSandText();
  // brass and brick, where the page has them
  M.stones = $$('[data-stone]').map((e, i) => { const r = e.getBoundingClientRect(); const wall = e.dataset.stone === 'wall', m = wall ? 0 : r.height < 50 ? 8 : 13;      // brick shows round the plate
    return { x: r.left - m, y: r.top + scrollY - m, w: r.width + 2 * m, h: r.height + 2 * m, kind: wall ? 2 : 1, seed: 1 + (i * 7.31) % 9, inset: m, el: e, dom: { w: r.width, h: r.height }, uv: [0, 0, 0, 0] }; }).filter(o => o.w > 6 && o.h > 6);
  buildPlates();
  // An ellipse for every heading in the sand, so the stone can go round it instead of through it: as flat as the
  // screen allows, just clear of the letters, and only where nothing else is in the way.
  let row = 8;
  TXT.items.forEach(it => {
    it.ell = null;
    if (it.off || !it.b || row > 15) return;
    const b = it.b, cx = b.x + b.w / 2, cy = b.y + b.h / 2, hw = b.w / 2, hh = b.h / 2;
    const a = Math.min(hw * 1.32 + 16, cx - 16, vw - 16 - cx);
    if (a < hw * 1.08 + 16) return;
    const e = { cx, cy, a, b: hh / Math.sqrt(1 - (hw / (a - 10)) ** 2) + 16, row: row, w: 9, drawn: new Float32Array(128), done: false };
    const hit = o => Math.hypot((clamp(e.cx, o.x, o.x + o.w) - e.cx) / (e.a + 34), (clamp(e.cy, o.y, o.y + o.h) - e.cy) / (e.b + 34)) < 1;
    if (M.stones.some(hit) || TXT.items.some(o => o !== it && !o.off && o.b && hit(o.b)) || SITES.some(st => hit({ x: st.x - st.r, y: st.y - st.r, w: 2 * st.r, h: 2 * st.r }))) return;
    if (it.oldEll) { e.drawn.set(it.oldEll.drawn); e.done = it.oldEll.done; }
    it.ell = e; row++;
  });
  M.ells = TXT.items.filter(it => it.ell).map(it => it.ell);
  {
    let sd = 7; const rnd = () => { sd = (sd * 1664525 + 1013904223) >>> 0; return sd / 4294967296; };
    const T = [], add = (kind, x, y, size, rot, slim, stone) => T.push({ kind, x, y, size, rot, slim, stone, seed: rnd(), x0: x, y0: y, rot0: rot, sink: .2 + .6 * rnd() });
    const heap = (cx, cy, R, n, pick) => {                      // n things loosely together, none on top of another
      const pts = [];
      for (let i = 0, tries = 0; i < n && tries < 500; tries++) {
        const a = rnd() * 6.2832, d = Math.sqrt(rnd()) * R, x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d, th = pick(i);
        // long things keep well away from round ones: a stick between two pebbles is not what the beach should say
        const long = k => k === 4 || k === 8 || k === 9;
        if (pts.some(q => Math.hypot(q[0] - x, q[1] - y) < (q[2] + th.size) * (long(q[3]) !== long(th.kind) ? 2 : 1) + 5)) continue;
        pts.push([x, y, th.size, th.kind]); i++; add(th.kind, x, y, th.size, rnd() * 6.2832, th.slim, th.stone);
      }
    };
    const F = M.fig, oldTrains = M.trains, oldThings = M.things || [];
    const B = f => clamp(f.r * .075, 9, 19);                    // the stone's radius at that circle: everything is sized against it
    M.trains = []; M.freeObj = [];
    // gears that mesh: the same tooth size for all, each set at the sum of the two pitch radii from the one before
    const train = (x, y, m, teeth, turns, brass, ph) => {
      const list = [];
      teeth.forEach((N, i) => {
        if (i) { const a = list[i - 1], d = m * (a.slim + N) / 2 + m * .06; x = a.x + Math.cos(turns[i - 1]) * d; y = a.y + Math.sin(turns[i - 1]) * d; }
        add(5, x, y, m * (N / 2 + 1), 0, N, brass[i]); list.push(T[T.length - 1]);
      });
      const tr = { list, ph, spin: 0, w: 0 }; list.forEach((o, i) => { o.train = tr; o.ti = i; }); M.trains.push(tr);
    };
    // 1 Hinsehen: everything that is there, as it lies: a few stones and a shell, and what our time washes up
    { const k = B(F[0]); heap(F[0].x, F[0].y, F[0].r * .6, 9, i => [
      { kind: 5, size: k * (1.3 + .3 * (i % 2)), slim: 10 + 2 * (i % 3), stone: i % 2 },
      { kind: 8, size: k * 1.15, slim: 1, stone: 0 },
      { kind: 1, size: k * (.7 + rnd() * .5), slim: .62 + rnd() * .3, stone: Math.floor(rnd() * 5) },
      { kind: 9, size: k * .95, slim: 1, stone: 0 },
      i % 2 ? { kind: 2, size: k * 1.2, slim: 1, stone: 0 } : { kind: 1, size: k * .9, slim: .7, stone: 3 }][i % 5]); }
    // 2 Hebel suchen: three gears in mesh; the page turns them as it is scrolled, the stone when it runs along their teeth
    { const f = F[1]; train(f.x - f.r * .2, f.y + f.r * .1, B(f) * .34, [22, 13, 9], [-.62, .92], [1, 0, 1], .3); }
    // 3 Abwägen: a hard disk and a board, as they came to lie, a few small parts beside them
    { const f = F[2], k = B(f), R = f.r;
      add(6, f.x - R * .18, f.y + R * .05, k * 5.2, -.35, 1, 0);
      add(7, f.x + R * .43, f.y - R * .25, k * 3.4, .5, 1, 0);
      add(8, f.x + R * .3, f.y + R * .3, k * 1.15, 2.2, 1, 0);
      add(9, f.x + R * .48, f.y + R * .12, k * .95, -.9, 1, 0);
      add(1, f.x - R * .5, f.y - R * .38, k * .8, .4, .74, 3); }
    // 4 Nachmessen: the stick the curve is scratched with lies beside it
    add(4, F[3].x + F[3].r * .42, F[3].y + F[3].r * .45, F[3].r * .2, -.76, .07, 0);   // along the circle, inside it: a stick that points out of a circle reads as a sign
    const nFig = T.length;                                      // so far: what lies inside the four circles
    // beside the story of the boat a piece of driftwood, below the part about scepticism a hard disk, half in the sand
    el.objs.forEach(e => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + scrollY + r.height / 2, z = r.width, k = e.dataset.obj, n0 = T.length, kb = B(F[0]);
      if (k === 'shell') add(2, x, y, kb * 1.3, .5, 1, 0);
      else if (k === 'wood') add(4, x, y, z * .48, -.52, .085, 0);
      else if (k === 'gear') train(x - kb * 2, y - kb, kb * .34, [16, 9], [.55], [1, 0], 1.1);
      else if (k === 'pcb') add(7, x, y, kb * 3.4, -.32, 1, 0);
      else if (k === 'hdd') add(6, x, y, kb * 5.2, .26, 1, 0);
      else { add(1, x - z * .06, y + z * .02, kb * 1.4, .4, .74, 0); add(1, x + z * .27, y + z * .2, kb * .6, 1.2, .8, 1); }
      if (e.closest('[data-stone]')) T.slice(n0).forEach(o => { o.pinned = true; });
      else T.slice(n0).forEach(o => M.freeObj.push({ x: o.x - o.size, y: o.y - o.size, w: 2 * o.size, h: 2 * o.size })); });
    // what was pushed about before the page was measured again stays where it was pushed
    if (oldThings.length === T.length) T.forEach((o, i) => { const p = oldThings[i]; if (p.kind !== o.kind || o.train) return;
      o.x += p.x - p.x0; o.y += p.y - p.y0; o.rot += p.rot - p.rot0; o.sink = p.sink; });
    M.trains.forEach((tr, i) => { const p = oldTrains[i]; if (p) { tr.spin = p.spin || 0; tr.w = p.w || 0; } });
    M.things = T;
    // What lies inside a circle the stone goes round: to find its way it takes the box round all of it, its feelers feel each piece.
    M.heaps = F.map(f => ({ site: SITES.findIndex(st => Math.abs(st.x - f.x) < 2 && Math.abs(st.y - f.y) < 2), list: T.slice(0, nFig).filter(o => Math.hypot(o.x0 - f.x, o.y0 - f.y) < f.r), x: 0, y: 0, w: 0, h: 0, heap: true, off: false })).filter(hp => hp.list.length);
    M.heaps.forEach(hp => { hp.list.forEach(o => (o.box = { x: 0, y: 0, w: 0, h: 0, off: false, site: hp.site, thing: true })); refit(hp); });
  }
  // where the town's shadow lies: on the empty sand beside the long plates of the Person part, coming in from the left edge
  { const a = el.phead.getBoundingClientRect(), b = el.ptext.getBoundingClientRect(), len = clamp(vw * .37, 280, 560), W = len * .82;
    const room = b.bottom - a.bottom;
    gothBuf.set(M.mobile || room < W + len * .5 ? [0, 0, 0, 0] : [-24, a.bottom + scrollY + 70, len, W]); }
  // what the stone has to go round: brass, brick, and writing that has no ellipse
  M.obst = M.stones.concat(TXT.items.filter(it => !it.off && it.b && !it.ell).map(it => it.b), M.freeObj);
  // what its whiskers can feel: all of that, and the big amber
  // Beach grass: none by the water, more and more of it the further south the page goes. It keeps clear of everything else.
  {
    let sd = 41; const rnd = () => { sd = (sd * 1664525 + 1013904223) >>> 0; return sd / 4294967296; };
    const docH = document.documentElement.scrollHeight, G = [], keep = [];
    M.stones.forEach(o => keep.push([o.x - 50, o.y - 50, o.x + o.w + 90, o.y + o.h + 110]));           // … nor in a lectern's shadow
    TXT.items.forEach(it => { if (it.off || !it.b) { const r = it.el.getBoundingClientRect(); keep.push([r.left - 30, r.top + scrollY - 30, r.right + 30, r.bottom + scrollY + 30]); }
      else if (it.ell) keep.push([it.ell.cx - it.ell.a - 60, it.ell.cy - it.ell.b - 60, it.ell.cx + it.ell.a + 60, it.ell.cy + it.ell.b + 60]);
      else keep.push([it.b.x - 60, it.b.y - 60, it.b.x + it.b.w + 60, it.b.y + it.b.h + 60]); });
    SITES.forEach(st => keep.push([st.x - st.r - 90, st.y - st.r - 90, st.x + st.r + 90, st.y + st.r + 90]));
    M.things.forEach(o => keep.push([o.x - o.size, o.y - o.size, o.x + o.size, o.y + o.size]));          // … nor over driftwood and shells
    for (let y = vh * 1.1; y < docH - 50; y += 110) for (let k = 0; k < 4; k++) {
      const x = 30 + rnd() * (vw - 60), yy = y + rnd() * 110, size = clamp(vw * .04, 32, 60) * (.7 + rnd() * .75), south = yy / docH;
      if (rnd() > Math.pow(south, 1.35) * .8) continue;
      if (TIER.level < 2 && rnd() < .6) continue;              // a lighter beach has less grass
      if (keep.some(r => x > r[0] - size && x < r[2] + size && yy > r[1] - size && yy < r[3] + size)) continue;
      if (G.some(g => Math.hypot(g.x - x, g.y - yy) < (g.size + size) * 1.25)) continue;
      G.push({ x, y: yy, size, seed: rnd() });
    }
    M.tufts = G;
    G.forEach(g => M.obst.push({ x: g.x - g.size * .5, y: g.y - g.size * .5, w: g.size, h: g.size }));    // the stone goes round grass, too
  }
  // Where fixed things stand so close together that it would have to squeeze through, it does not try: for finding the
  // way they count as one block, and its feelers feel the gap as shut.
  { const fixed = M.obst.filter(o => !M.freeObj.includes(o)).concat(M.heaps), tight = closeSet(M.stones.length, fixed, 2 * (SITES.reduce((m, st) => Math.max(m, clamp(st.r * .075, 9, 19)), 9) + 6) + 56);
    M.plan = tight.hulls.concat(M.obst, tight.gaps, M.heaps);   // blocks first: where a block and one of its parts are met at once, the block counts
    M.feel = M.obst.concat(tight.gaps, M.heaps.flatMap(hp => hp.list.map(o => o.box)), [{ x: M.gem.x - M.gem.r, y: M.gem.y - M.gem.r, w: 2 * M.gem.r, h: 2 * M.gem.r }]); }
}
// The box round a heap of things, and round each of them, wherever they have been pushed to.
function refit(hp) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const o of hp.list) { const long = o.kind === 4, ex = long ? Math.abs(Math.cos(o.rot)) * o.size + 5 : o.size, ey = long ? Math.abs(Math.sin(o.rot)) * o.size + 5 : o.size, b = o.box;
    b.x = o.x - ex; b.y = o.y - ey; b.w = 2 * ex; b.h = 2 * ey; b.off = hp.off;
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
  hp.x = x0; hp.y = y0; hp.w = x1 - x0; hp.h = y1 - y0;
}
// Which fixed things stand closer together than `th`? The first `nSt` boxes are brass and brick; a gap counts when one of them is on one side of it.
// Gives the gaps themselves and, for each cluster that is more or less one block, the box round all of it.
function closeSet(nSt, boxes, th) {
  const par = boxes.map((_, i) => i), find = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; }, gaps = [], area = o => o.w * o.h;
  for (let i = 0; i < Math.min(nSt, boxes.length); i++) for (let j = 0; j < boxes.length; j++) {
    if (j === i || (j < nSt && j < i)) continue;
    const a = boxes[i], b = boxes[j];
    const gx = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w), gy = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);   // the gap across and down (negative: they overlap that way)
    if (Math.hypot(Math.max(gx, 0), Math.max(gy, 0)) >= th) continue;
    const g = { x: gx > 0 ? Math.min(a.x + a.w, b.x + b.w) : Math.max(a.x, b.x), y: gy > 0 ? Math.min(a.y + a.h, b.y + b.h) : Math.max(a.y, b.y), w: Math.abs(gx), h: Math.abs(gy), gap: true };
    const open = (gx > 0 || gy > 0) && g.w >= 2 && g.h >= 2; if (open) gaps.push(g);
    // side by side or one above the other, so that the box round both holds little else: then they are one block
    const W = Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x), H = Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y), over = gx < 0 && gy < 0 ? gx * gy : 0;
    if (j < nSt && W * H <= 1.3 * (area(a) + area(b) - over + (open ? area(g) : 0))) par[find(i)] = find(j);   // (brass and brick only: writing in the sand is no wall)
  }
  const hull = new Map();
  boxes.forEach((o, i) => { const r = find(i), q = hull.get(r); if (!q) hull.set(r, { x0: o.x, y0: o.y, x1: o.x + o.w, y1: o.y + o.h, n: 1, a: area(o) }); else { q.x0 = Math.min(q.x0, o.x); q.y0 = Math.min(q.y0, o.y); q.x1 = Math.max(q.x1, o.x + o.w); q.y1 = Math.max(q.y1, o.y + o.h); q.n++; q.a += area(o); } });
  return { gaps, hulls: [...hull.values()].filter(q => q.n > 1 && (q.x1 - q.x0) * (q.y1 - q.y0) <= 1.5 * q.a).map(q => ({ x: q.x0, y: q.y0, w: q.x1 - q.x0, h: q.y1 - q.y0, hull: true })) };
}
// A way round whatever lies between here and there: the corner of the first thing in the way that makes the shortest detour.
function wayRound(x, y, tx, ty, m) {
  const cuts = (ax, ay, bx, by, x0, y0, x1, y1) => {            // does the stretch a→b pass through the box?
    let t0 = 0, t1 = 1; const dx = bx - ax, dy = by - ay;
    for (const [p, d, lo, hi] of [[ax, dx, x0, x1], [ay, dy, y0, y1]]) {
      if (Math.abs(d) < 1e-6) { if (p <= lo || p >= hi) return -1; }
      else { let u = (lo - p) / d, v = (hi - p) / d; if (u > v) [u, v] = [v, u]; t0 = Math.max(t0, u); t1 = Math.min(t1, v); if (t0 >= t1) return -1; }
    }
    return t0;
  };
  let box = null, first = 2, hit = null;
  for (const o of M.plan) {
    if (o.off) continue;                                            // what lies in the circle it is making for is not in its way
    const x0 = o.x - m, y0 = o.y - m, x1 = o.x + o.w + m, y1 = o.y + o.h + m;
    if (tx > x0 && tx < x1 && ty > y0 && ty < y1) continue;         // the goal itself lies on it
    if (o.hull && x > x0 + 16 && x < x1 - 16 && y > y0 + 16 && y < y1 - 16) continue;   // well inside a cluster: then its members count one by one
    if (x > x0 && x < x1 && y > y0 && y < y1) {                     // it has got onto something: off it by the shortest way
      if (o.gap) continue;                                          // … a gap it is already in is no reason to turn
      const d = [x - x0, x1 - x, y - y0, y1 - y], k = d.indexOf(Math.min(...d));
      if (d[k] > 10) return k === 0 ? [x0 - 6, y] : k === 1 ? [x1 + 6, y] : k === 2 ? [x, y0 - 6] : [x, y1 + 6];
      if (k === 0) x = x0 - .5; else if (k === 1) x = x1 + .5; else if (k === 2) y = y0 - .5; else y = y1 + .5;   // only just inside the air kept round it: the way is found as from its edge
    }
    const t0 = cuts(x, y, tx, ty, x0, y0, x1, y1);
    if (t0 >= 0 && t0 < first) { first = t0; box = [x0, y0, x1, y1]; hit = o; }
  }
  if (!box) return null;
  const [x0, y0, x1, y1] = box; let best = null, len = 1e9, any = null, anyLen = 1e9;
  for (const [cx, cy] of [[x0 - 2, y0 - 2], [x1 + 2, y0 - 2], [x1 + 2, y1 + 2], [x0 - 2, y1 + 2]]) {
    const l = Math.hypot(cx - x, cy - y) + Math.hypot(tx - cx, ty - cy);
    if (cuts(x, y, cx, cy, x0, y0, x1, y1) >= 0) continue;
    if (l < anyLen) { anyLen = l; any = [cx, cy]; }
    // a corner that lies up against something else is no way round
    if (l < len && !M.plan.some(q => q !== hit && !q.hull && !q.off && cx > q.x - m && cx < q.x + q.w + m && cy > q.y - m && cy < q.y + q.h + m)) { len = l; best = [cx, cy]; }
  }
  return best || any;
}
/* ═══════════════ Things in the sand are bodies ═══════════════
   The stone, a finger or another thing can push them. They slide a little, turn, plough a shallow mark and settle back
   into the sand, sinking in again over half a minute. Heavy ones hardly move and the stone glances off them. Gears in mesh
   keep their place but turn, and the stone running along their teeth turns the whole train. */
const RHO = { 1: 2.6, 2: .8, 3: .9, 4: 3, 5: 1.6, 6: 5, 7: 2, 8: .5, 9: .8 };      // how heavy, for its size
const RING = { 1: .85, 2: .85, 3: .7, 4: 1, 5: .97, 6: .75, 7: .7, 8: .35, 9: .55 }; // the circle that stands for it when two things meet
// Its outline near a point given in its own frame: how far outside (own units, negative inside) and which way is out.
function outline(o, lx, ly) {
  const k = o.kind;
  if (k === 1 || k === 3) { const b = k === 1 ? o.slim : o.slim * .85, r = Math.hypot(lx, ly / b), nx = lx, ny = ly / (b * b), nl = Math.hypot(nx, ny) || 1; return [(r - 1) * Math.min(1, b), nx / nl, ny / nl]; }
  if (k === 2 || k === 5) { const r = Math.hypot(lx, ly) || 1e-6; return [r - (k === 2 ? .9 : .97), lx / r, ly / r]; }
  if (k === 4 || k === 8) { const a = k === 4 ? .95 : .45, rr = k === 4 ? o.slim : .17, qx = Math.sign(lx) * Math.max(Math.abs(lx) - a, 0), r = Math.hypot(qx, ly) || 1e-6; return [r - rr, qx / r, ly / r]; }
  const hx = k === 6 ? .98 : k === 7 ? 1 : .72, hy = k === 6 ? .66 : k === 7 ? .63 : .48, qx = Math.abs(lx) - hx, qy = Math.abs(ly) - hy;
  if (qx > 0 || qy > 0) { const ox = Math.max(qx, 0), oy = Math.max(qy, 0), r = Math.hypot(ox, oy) || 1e-6; return [r, Math.sign(lx) * ox / r, Math.sign(ly) * oy / r]; }
  return qx > qy ? [qx, Math.sign(lx), 0] : [qy, 0, Math.sign(ly)];
}
// Does a round thing (the stone, a fingertip) at cx, cy press into it? How deep, and which way out (page frame).
function touch(o, cx, cy, rc) {
  const dx = cx - o.x, dy = cy - o.y, reach = 1.3 + rc / o.size;
  const c = Math.cos(o.rot), s = Math.sin(o.rot), lx = (c * dx + s * dy) / o.size, ly = (-s * dx + c * dy) / o.size;
  if (Math.abs(lx) > reach || Math.abs(ly) > reach) return null;
  const [sd, nx, ny] = outline(o, lx, ly), pen = rc - sd * o.size;
  return pen > 0 ? { pen, nx: c * nx - s * ny, ny: s * nx + c * ny } : null;
}
const PUSH = [], FINGER = { x: 0, y: 0, vx: 0, vy: 0, t: -1e9 };
function bodies(dt) {
  if (dt <= 0) return;
  const lo = S.sy - S.vh * .5, hi = S.sy + S.vh * 1.5, live = [];
  for (const o of M.things) {
    if (o.pinned || o.y < lo || o.y > hi) continue;
    if (o.m === undefined) { o.m = (RHO[o.kind] || 1) * o.size * o.size; o.I = o.m * o.size * o.size * .3; o.vx = o.vy = o.w = 0; o.px = o.x; o.py = o.y; }
    live.push(o);
  }
  for (const p of PUSH) for (const o of live) {
    if (o.kind === 4 && !p.finger) continue;                   // driftwood is too long to be shoved by the stone
    const c = touch(o, p.x, p.y, p.r); if (!c) continue;
    const ux = -c.nx, uy = -c.ny;                              // from the pusher into the thing
    if (o.train) {                                             // a gear in mesh stays where it is; it turns, and the train with it
      if (p.bead) { bead.X += c.nx * c.pen; bead.Y += c.ny * c.pen; if (!p.firm) FLY.punish(Math.sign(-Math.sin(bead.h) * c.nx + Math.cos(bead.h) * c.ny) || 1); }
      const tr = o.train; let ratio = 1; for (let k = 1; k <= o.ti; k++) ratio *= -tr.list[k - 1].slim / tr.list[k].slim;
      const vt = p.vx * -c.ny + p.vy * c.nx;                   // how fast the pusher runs along its rim
      tr.w += (vt / o.size - tr.w * ratio) * .3 / ratio;
      continue;
    }
    const share = p.firm ? 1 : p.m / (p.m + o.m);
    o.x += ux * c.pen * share; o.y += uy * c.pen * share;
    if (p.bead && !p.firm) { bead.X += c.nx * c.pen * (1 - share); bead.Y += c.ny * c.pen * (1 - share); if (share < .5) FLY.punish(Math.sign(-Math.sin(bead.h) * c.nx + Math.cos(bead.h) * c.ny) || 1); }
    const vrel = (p.vx - o.vx) * ux + (p.vy - o.vy) * uy;      // how fast it comes on
    if (vrel <= 0) continue;
    const j = 1.2 * vrel / ((p.firm ? 0 : 1 / p.m) + 1 / o.m);
    o.vx += ux * j / o.m; o.vy += uy * j / o.m;
    const qx = p.x - c.nx * p.r - o.x, qy = p.y - c.ny * p.r - o.y;   // where it was struck: off its middle, it turns
    o.w += (qx * uy - qy * ux) * j / o.I + (Math.random() - .5) * j / o.m / o.size * .3;
    if (p.bead && bead.mode === 'free') { bead.vx -= ux * j / p.m; bead.vy -= uy * j / p.m; }
  }
  // two things that meet: they part, and share what they had
  for (let i = 0; i < live.length; i++) for (let k = i + 1; k < live.length; k++) {
    const a = live[i], b = live[k]; if (a.train && b.train) continue;
    if (Math.hypot(a.vx, a.vy) + Math.abs(a.w) * a.size < .5 && Math.hypot(b.vx, b.vy) + Math.abs(b.w) * b.size < .5) continue;
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), pen = a.size * RING[a.kind] + b.size * RING[b.kind] - d;
    if (pen <= 0 || d < 1e-3) continue;
    const nx = dx / d, ny = dy / d, ia = a.train ? 0 : 1 / a.m, ib = b.train ? 0 : 1 / b.m, sm = ia + ib;
    a.x -= nx * pen * ia / sm; a.y -= ny * pen * ia / sm; b.x += nx * pen * ib / sm; b.y += ny * pen * ib / sm;
    const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
    if (vn < 0) { const jn = -1.1 * vn / sm; a.vx -= nx * jn * ia; a.vy -= ny * jn * ia; b.vx += nx * jn * ib; b.vy += ny * jn * ib; }
  }
  for (const o of live) {
    if (o.train) continue;
    if (Math.hypot(o.vx, o.vy) < 3 && Math.abs(o.w) < .05) { o.vx = o.vy = o.w = 0; o.sink = Math.min(1, o.sink + dt / 30); }   // at rest it beds in again
    else {
      o.x += o.vx * dt; o.y += o.vy * dt; o.rot += o.w * dt;
      const k = Math.exp(-dt * 6); o.vx *= k; o.vy *= k; o.w *= Math.exp(-dt * 7);   // sand is a brake
      const r = o.size * RING[o.kind];                         // brass, brick and the big amber do not give way
      for (const st of M.stones) { const cx = clamp(o.x, st.x, st.x + st.w), cy = clamp(o.y, st.y, st.y + st.h), ex = o.x - cx, ey = o.y - cy, e = Math.hypot(ex, ey);
        if (e < r && e > .01) { o.x = cx + ex / e * r; o.y = cy + ey / e * r; o.vx *= -.3; o.vy *= -.3; } }
      const g = M.gem, gx = o.x - g.x, gy = o.y - g.y, gd = Math.hypot(gx, gy);
      if (gd < g.r + r && gd > .01) { o.x = g.x + gx / gd * (g.r + r); o.y = g.y + gy / gd * (g.r + r); o.vx *= -.3; o.vy *= -.3; }
    }
    // pushed through the sand it leaves a shallow mark, and comes up out of its bed
    const mv = Math.hypot(o.x - o.px, o.y - o.py);
    if (mv > 1.5) {
      if (sand && sandOn && o.y - S.sy > -60 && o.y - S.sy < S.vh + 60) sand.stroke(o.px, o.py - S.sy, o.x, o.y - S.sy, clamp(o.size * .15, 2.5, 7), true, 0);
      o.sink = Math.max(0, o.sink - mv * .025); o.px = o.x; o.py = o.y;
    }
  }
  for (const tr of M.trains) { tr.spin += tr.w * dt; tr.w *= Math.exp(-dt * 1.8); }
}

/* When nobody has touched the page for a while, the stone lets its drawings go and writes a line into the sand instead —
   and it writes when it is asked to. Plain capitals, so that one can read them: each letter is a few strokes on a grid
   4 wide and 6 high. It cannot lift off, but it can roll lightly: between two strokes it leaves hardly a trace. */
const PEN = {
  A: [5.2, '0,0 2,6 4,0', '.8,2.1 3.2,2.1'], B: [5.2, '0,0 0,6 2.6,6 3.6,5.2 3.6,3.8 2.6,3 0,3', '2.6,3 3.9,2.2 3.9,.8 2.9,0 0,0'], C: [5.2, '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1'],
  D: [5.2, '0,0 0,6 2.4,6 4,4.4 4,1.6 2.4,0 0,0'], E: [4.9, '3.8,6 0,6 0,0 3.8,0', '0,3 3,3'], F: [4.7, '3.8,6 0,6 0,0', '0,3 3,3'],
  G: [5.3, '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1 4,2.8 2.3,2.8'], H: [5.2, '0,0 0,6', '4,6 4,0', '0,3 4,3'], I: [2.2, '.6,6 .6,0'], J: [4.4, '3,6 3,1 2,0 1,0 0,1'],
  K: [5, '0,6 0,0', '3.9,6 0,2.4', '1.4,3.7 4,0'], L: [4.6, '0,6 0,0 3.6,0'], M: [6.4, '0,0 0,6 2.6,2.2 5.2,6 5.2,0'], N: [5.2, '0,0 0,6 4,0 4,6'],
  O: [5.2, '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0'], P: [5, '0,0 0,6 2.8,6 3.8,5.2 3.8,3.6 2.8,2.8 0,2.8'], Q: [5.2, '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0', '2.5,1.5 4.3,-.4'],
  R: [5.1, '0,0 0,6 2.8,6 3.8,5.2 3.8,3.7 2.8,2.9 0,2.9', '2.1,2.9 4,0'], S: [5.2, '4,5 3,6 1,6 0,5 0,4 1,3.1 3,2.9 4,2 4,1 3,0 1,0 0,1'], T: [5, '0,6 4,6', '2,6 2,0'],
  U: [5.2, '0,6 0,1 1,0 3,0 4,1 4,6'], V: [5.2, '0,6 2,0 4,6'], W: [7, '0,6 1.3,0 2.9,4.2 4.5,0 5.8,6'], X: [5, '0,0 4,6', '0,6 4,0'], Y: [5, '0,6 2,3 4,6', '2,3 2,0'], Z: [5, '0,6 4,6 0,0 4,0'],
  'Ä': [5.2, '0,0 2,6 4,0', '.8,2.1 3.2,2.1', '1.1,7 1.3,7.5', '2.7,7 2.9,7.5'], 'Ö': [5.2, '1,0 0,1 0,5 1,6 3,6 4,5 4,1 3,0 1,0', '1.1,7 1.3,7.5', '2.7,7 2.9,7.5'], 'Ü': [5.2, '0,6 0,1 1,0 3,0 4,1 4,6', '1.1,7 1.3,7.5', '2.7,7 2.9,7.5'],
  '?': [5, '0,5 1,6 3,6 4,5 4,4 2,2.7 2,1.7', '2,.4 2,0'], '!': [2.4, '.7,6 .7,1.7', '.7,.4 .7,0'], '.': [2.2, '.6,.4 .6,0'], ',': [2.2, '.8,.5 .4,-.7'], '-': [4.2, '.5,3 3.2,3'], ' ': [3],
};
const SAYINGS = T(['BIST DU NOCH DA?', 'HALLO?', 'NOCH WACH?', 'ALLES OK?', 'LOHNT SICH DAS?'], ['STILL THERE?', 'HELLO?', 'STILL AWAKE?', 'ALL GOOD?', 'WORTH IT?']);
// The free patch of sand of that size nearest the middle of the screen, or null.
function freeSpot(W, H) {
  const { vw, vh } = S, boxes = M.feel.concat(TXT.items.filter(it => !it.off && it.b).map(it => it.b), M.things.map(o => ({ x: o.x - o.size, y: o.y - o.size, w: 2 * o.size, h: 2 * o.size })));
  for (const st of SITES) if (st.r > 0) boxes.push({ x: st.x - st.r - 40, y: st.y - st.r - 40, w: 2 * st.r + 80, h: 2 * st.r + 80 });   // no drawing beside a circle
  for (const e of M.ells) boxes.push({ x: e.cx - e.a - 30, y: e.cy - e.b - 30, w: 2 * e.a + 60, h: 2 * e.b + 60 });
  const win = $('.bernd__panel'); if (win && !win.hidden) { const r = win.parentElement.getBoundingClientRect(); boxes.push({ x: r.left, y: r.top + S.sy, w: r.width, h: r.height }); }   // not underneath Bernd's own window
  let best = null, score = 1e9;
  for (let x = 50; x + W < vw - 50; x += 34) for (let y = S.sy + 84; y + H < S.sy + vh - 50; y += 34) {
    if (boxes.some(o => x < o.x + o.w + 18 && x + W > o.x - 18 && y < o.y + o.h + 18 && y + H > o.y - 18)) continue;
    const sc = Math.hypot(x + W / 2 - vw / 2, y + H / 2 - S.sy - vh / 2); if (sc < score) { score = sc; best = { x, y }; }
  }
  return best;
}
// Round a line of points off (Catmull-Rom), so the stone never has to turn on the spot; and measure it.
function roundOff(raw) {
  const pts = [], n = raw.length / 2, P = k => [raw[2 * clamp(k, 0, n - 1)], raw[2 * clamp(k, 0, n - 1) + 1]];
  for (let k = 0; k < n - 1; k++) { const [a, b, c, d] = [P(k - 1), P(k), P(k + 1), P(k + 2)];
    for (let j = 0; j < 7; j++) { const u = j / 7, u2 = u * u, u3 = u2 * u;
      pts.push(.5 * (2 * b[0] + (c[0] - a[0]) * u + (2 * a[0] - 5 * b[0] + 4 * c[0] - d[0]) * u2 + (3 * b[0] - a[0] - 3 * c[0] + d[0]) * u3),
               .5 * (2 * b[1] + (c[1] - a[1]) * u + (2 * a[1] - 5 * b[1] + 4 * c[1] - d[1]) * u2 + (3 * b[1] - a[1] - 3 * c[1] + d[1]) * u3)); } }
  pts.push(raw[2 * n - 2], raw[2 * n - 1]);
  const cum = [0]; for (let k = 2; k < pts.length; k += 2) cum.push(cum[cum.length - 1] + Math.hypot(pts[k] - pts[k - 2], pts[k + 1] - pts[k - 1]));
  return { pts, cum, len: cum[cum.length - 1], s: 0, i: 0 };
}
// A line of writing where there is room for it: in one row if it fits, else in two, as large as the room allows.
// Returns the stone's whole path (with, for every stretch, whether it presses down there or only rolls on), or null.
function writing(text) {
  const clean = [...text.toUpperCase().replace(/ß/g, 'SS')].filter(ch => PEN[ch]).join('').replace(/\s+/g, ' ').trim(); if (!clean) return null;
  const words = clean.split(' '), tries = [[clean]]; for (let k = 1; k < words.length; k++) tries.push([words.slice(0, k).join(' '), words.slice(k).join(' ')]);
  tries.sort((a, b) => Math.max(...a.map(adv)) * (a.length > 1 ? 1.25 : 1) - Math.max(...b.map(adv)) * (b.length > 1 ? 1.25 : 1));
  function adv(ln) { return [...ln].reduce((w, ch) => w + PEN[ch][0], 0); }
  let best = null;
  for (let cap = 104; cap >= 58 && !best; cap -= 6) for (const lines of tries) {
    const u = cap / 6, at = freeSpot(Math.max(...lines.map(adv)) * u + 30, lines.length * cap * 1.62 + 30);
    if (at) { best = { x: at.x, y: at.y, u, cap, lines }; break; }
  }
  if (!best) return null;
  const { x, y, u, cap, lines } = best, pts = [], ink = [];
  const add = (px, py, down) => { if (pts.length) ink.push(down); pts.push(px, py); };
  lines.forEach((ln, li) => {
    const base = y + 15 + cap * 1.3 + li * cap * 1.62; let cx = x + 15;
    for (const ch of ln) {
      const g = PEN[ch];
      for (let k = 1; k < g.length; k++) {
        // one stroke: its corners are taken a little round, so the stone does not have to turn on the spot
        const raw = g[k].split(' ').map(q => q.split(',').map(Number)), fine = [];
        raw.forEach((q, n) => { if (n) { const a = raw[n - 1]; fine.push(a[0] + (q[0] - a[0]) * .22, a[1] + (q[1] - a[1]) * .22, a[0] + (q[0] - a[0]) * .78, a[1] + (q[1] - a[1]) * .78); } fine.push(q[0], q[1]); });
        const R = roundOff(fine).pts;
        for (let n = 0; n < R.length; n += 2) add(cx + R[n] * u, base - R[n + 1] * u, n > 0);
      }
      cx += g[0] * u;
    }
  });
  const cum = [0]; for (let k = 2; k < pts.length; k += 2) cum.push(cum[cum.length - 1] + Math.hypot(pts[k] - pts[k - 2], pts[k + 1] - pts[k - 1]));
  return { pts, cum, ink, len: cum[cum.length - 1], s: 0, i: 0 };
}
// The few things it has learnt to draw, each as one line (x to the right, y up, about -1 … 1).
const SHAPES = {
  heart: () => Array.from({ length: 41 }, (_, i) => { const a = i / 40 * 6.2832; return [16 * Math.sin(a) ** 3 / 17, (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) / 17 + .12]; }),
  star: () => Array.from({ length: 11 }, (_, i) => { const a = i / 10 * 6.2832 + 1.5708, r = i % 2 ? .42 : 1; return [r * Math.cos(a), r * Math.sin(a)]; }),
  flower: () => Array.from({ length: 73 }, (_, i) => { const a = i / 72 * 6.2832, r = .58 + .42 * Math.cos(6 * a); return [r * Math.cos(a), r * Math.sin(a)]; }),
  sun: () => Array.from({ length: 97 }, (_, i) => { const a = i / 96 * 6.2832, r = .74 + .26 * Math.cos(12 * a); return [r * Math.cos(a), r * Math.sin(a)]; }),
  spiral: () => Array.from({ length: 61 }, (_, i) => { const a = i / 60 * 18.85, r = .06 + .94 * i / 60; return [r * Math.cos(a), r * Math.sin(a)]; }),
  wave: () => Array.from({ length: 41 }, (_, i) => [-1 + i / 20, .42 * Math.sin(i / 40 * 15.7)]),
  circle: () => Array.from({ length: 33 }, (_, i) => [Math.cos(i / 32 * 6.2832), Math.sin(i / 32 * 6.2832)]),
  house: () => [[-.8, -.9], [-.8, .1], [-.95, .1], [0, .95], [.95, .1], [.8, .1], [.8, -.9], [.2, -.9], [.2, -.3], [-.2, -.3], [-.2, -.9], [-.8, -.9]],
  fish: () => [[-1, .05], [-.45, .5], [.3, .55], [.95, .05], [.3, -.5], [-.45, -.45], [-1, .05], [-1.45, .55], [-1.3, 0], [-1.45, -.55], [-1, -.02]],
  boat: () => [[-1.15, -.32], [-.95, -.62], [.95, -.62], [1.2, -.32], [-1.15, -.32], [.1, -.32], [.1, 1], [-.85, -.2], [.1, -.2], [.1, .85], [1, -.26], [.1, -.26]],   // the catamaran, from the side
};
function drawing(kind) {
  const size = clamp(Math.min(S.vw, S.vh) * .2, 90, 170); let at = null, R = size;
  for (; R >= 70 && !(at = freeSpot(2.9 * R + 50, 2 * R + 50)); R -= 20);
  if (!at) return null;
  const cx = at.x + 1.45 * R + 25, cy = at.y + R + 25, raw = [];
  for (const [x, y] of SHAPES[kind]()) raw.push(cx + x * R + (Math.random() - .5) * R * .04, cy - y * R + (Math.random() - .5) * R * .04);   // its hand is not steady yet
  return roundOff(raw);
}
const IDLE = { on: false, phase: '', t: 0, path: null, wake: 0, last: -1, task: null };
// What its ornaments are called (in the order of FLY's rows), and the few words it has for what it is doing. They show on
// its tab, in place of its job title, for as long as it is at it.
const ORN = T(['Blütenkranz', 'Lotus', 'geharkte Ringe', 'Kräuselwellen', 'Schuppen', 'Blüte', 'Sonne', 'Windrose', 'Tau', 'Zopf', 'Muschel', 'Mandala', 'Bögen', 'Wellenband', 'Knospen', 'Zahnrad', 'Perlen', 'Blätterkranz', 'geharkte Wellen'],
  ['wreath', 'lotus', 'raked rings', 'ripples', 'scales', 'blossom', 'sun', 'compass rose', 'rope', 'plait', 'shell', 'mandala', 'arches', 'wave band', 'buds', 'gear wheel', 'beads', 'wreath of leaves', 'raked waves']);
const TAB = { el: null, base: '', now: '', until: 0, lessons: -1 };
const MOIN = /[?&]moin\b/.test(location.search);
function tabSays(t) {
  if (!TAB.el) { TAB.el = $('.bernd__tab span'); if (!TAB.el) return; TAB.base = TAB.now = TAB.el.textContent; TAB.el.parentElement.setAttribute('aria-label', TAB.base); }
  if (TAB.lessons < 0) TAB.lessons = FLY.lessons;
  if (FLY.lessons > TAB.lessons) { TAB.lessons = FLY.lessons; TAB.until = t + 2.2; }       // it touched something
  const pt = SITES[bead.site].pat, say = bead.mode === 'drag' ? T('Bernd: huch', 'Bernd: whoa') : t < TAB.until ? T('Bernd: ups', 'Bernd: oops')
    : bead.mode === 'pat' && pt && ORN[pt.kind] ? T('Bernd zeichnet: ', 'Bernd is drawing: ') + ORN[pt.kind]
    : bead.mode === 'write' || bead.mode === 'gowrite' ? T('Bernd schreibt', 'Bernd is writing') : bead.mode === 'peek' ? T('Bernd guckt', 'Bernd is looking') : TAB.base;
  if (say !== TAB.now) TAB.el.textContent = TAB.now = say;
}

// The ornament's line, as in the TRACKS shader (patR, patS).
const patR = (p, k, a) => {
  const n = p.n * (p.U[0] > .5 ? 2 ** k : 1), t = n * (a - p.ph) - k * p.V[3] * Math.PI, c = .5 - .5 * Math.cos(t), sh = Math.sin(.5 * t);
  let f = clamp((p.W[0] * c + p.W[1] * Math.pow(c + .012, p.V[0]) + p.W[2] * Math.sqrt(sh * sh + .2) + p.W[3] * (.5 - .5 * Math.cos(2 * t)) - p.U[2]) * p.U[3]);
  f = lerp(f, f * f * (3 - 2 * f), p.sq) * (1 - p.V[1] * (.5 + .5 * Math.cos(p.V[2] * (a - p.ph))));
  return p.R0 + k * p.D + p.A * (1 - p.U[1] * (p.L - 1 - k)) * f;
};
// The stone's way: from the circle over to the first ring (HOP radians of way), once round it, over to the next, …, back.
const HOP = .55, patEnd = p => p.L * (6.2831853 + HOP) + HOP, patHop = (p, s) => s >= p.L * (6.2831853 + HOP) || s % (6.2831853 + HOP) < HOP;
const patS = (p, R, s) => {
  const per = 6.2831853 + HOP, k = Math.min(Math.floor(s / per), p.L), v = s - k * per, a = p.a0 + s;
  if (k < p.L && v >= HOP) return patR(p, k, a);
  return lerp(k < 1 ? ringR(R, a, 1) : patR(p, k - 1, a), k < p.L ? patR(p, k, a) : ringR(R, a, 1), smooth(clamp(v / HOP)));
};
// An ornament out of the weights `m`, sized for a circle of radius R with a band of sand `band` px deep beside it
// (outside it, or inside), drawn by a stone of radius br.
function ornamentFor(m, R, br, band, outer) {
  // everything is sized against the stone, whose track is as wide as it is round: nothing finer than that track can show
  let L = m.L, A, D; const k = br / 15;
  if (m.flat) { A = m.flat; L = clamp(Math.floor((band + br) / (2.3 * br)), 1, L); D = L > 1 ? clamp(band / L, 2.3 * br, 3.2 * br) : 0; }
  else { while (L > 1 && band / (1 + (L - 1) * m.dk) * .86 < 13 * k) L--; A = clamp(band / (1 + (L - 1) * m.dk) * .86, 13 * k, m.Amax * k); D = L > 1 ? m.dk * A : 0; }
  const R0 = outer ? R + 28 : R - 34 - A, dbl = outer && L > 1 ? m.dbl : 0, top = dbl ? 2 ** (L - 1) : 1, Rn = outer ? R0 + (L - 1) * D : R0 - (L - 1) * D;
  // how many petals: as many as make each as wide as the row asks for its depth, and none narrower than the stone can draw
  let n = m.asp ? Math.round(6.2832 * (Rn + A * .5) / (m.asp * A) / top) : m.nLo + Math.floor(Math.random() * (m.nHi - m.nLo + 1));
  n = clamp(n, m.nLo, Math.max(m.nLo, Math.min(m.nHi, Math.floor(6.2832 * Math.min(R0, Rn) / (3.3 * br) / top))));
  // every ornament is the same all the way round and the same in the mirror: slow swells keep time with the petals, and
  // rings are set off against each other by half a petal, or by a third where there are three
  const sw = m.V[1] ? m.V[2] : 1; n = Math.max(sw, Math.round(n / sw) * sw);
  const V = [m.V[0], m.V[1], m.V[2], m.V[3] > .6 && m.V[3] < .7 && L !== 3 ? 1 : m.V[3]];
  return { kind: m.kind, sq: m.sq, n, A, ph: Math.random() * 6.2832, R0, D: outer ? D : -D, L, a0: 0, s: 0, done: false, w: br * .5, W: m.W, V, U: [dbl, outer ? m.G : 0, m.off, m.scl] };
}
// A new ornament for a circle, out of what its hand knows (FLY.ornament): a different one every time, sized to the room
// there is. Outside the circle where there is room, inside it where the circle is empty.
function newPattern(i) {
  const st = SITES[i], br = clamp(st.r * .075, 9, 19);
  if (i === 5 || i === 6 || !st.r) return null;
  let far = Math.min(st.x - 26, S.vw - 26 - st.x);
  for (const o of M.feel) if (!o.thing || o.site !== i) far = Math.min(far, Math.hypot(st.x - clamp(st.x, o.x, o.x + o.w), st.y - clamp(st.y, o.y, o.y + o.h)));
  for (const e of M.ells) far = Math.min(far, Math.hypot(Math.max(Math.abs(st.x - e.cx) - e.a, 0), Math.max(Math.abs(st.y - e.cy) - e.b, 0)));
  const out = far - br - 14 - st.r, inside = i === 0 ? st.r - 30 : 0, outer = out >= 46;
  if (!outer && inside < 90) return null;
  const band = outer ? out - 26 : inside - 34;
  return ornamentFor(FLY.ornament(band, br), st.r, br, band, outer);
}
const ellAt = (e, E) => { const k = 1 + .012 * Math.sin(E * 2 + 2.1 + e.row) + .008 * Math.sin(E * 3 + .7); return { x: e.cx + e.a * k * Math.sin(E), y: e.cy - e.b * k * Math.cos(E) }; };   // mirrors written()

// The frame rate stayed poor even with fewer pixels: ask less of this device. From everything to light, from light to a still.
function lowerTier() {
  if (TIER.level === 2) { TIER.level = 1; sand.resize(); measure(); }
  else if (TIER.level === 1) {
    still(); SITES.forEach(st => st.drawn.fill(1)); SITES[6].left = 0; M.ells.forEach(e => { e.drawn.fill(1); e.done = true; });
    TXT.items.forEach(it => { it.seen = true; it.p = 1; }); IDLE.on = false; IDLE.path = null; IDLE.task = null;
    sand.resize(); S.wake = 14;
  }
}

/* How the marble has turned so far. It rolls without slipping: moving a distance s turns it by s / r about the axis that
   lies in the sand, across its way. (Rows of the rotation; the shader reads them as columns, which is its inverse.) */
const ROT = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
function rollBy(dx, dy, r) {
  const s = Math.hypot(dx, dy); if (s < 1e-4 || s > 200) return;
  const ax = dy / s, ay = dx / s, c = Math.cos(s / r), n = Math.sin(s / r), t = 1 - c;
  const m = [t * ax * ax + c, t * ax * ay, n * ay, t * ax * ay, t * ay * ay + c, -n * ax, -n * ay, n * ax, c], o = ROT.slice();
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) ROT[i * 3 + j] = m[i * 3] * o[j] + m[i * 3 + 1] * o[3 + j] + m[i * 3 + 2] * o[6 + j];
}

/* the circle and the stone */
// The snail: radius r0 at its inner end, growing by c per radian over the angle TH; a0 turns it so that the
// outer end lies up on the left, where the stone comes from. Mirrors written() in the TRACKS shader.
const SNAIL = { r0: 100, c: 10, TH: 12, a0: 0 };
const snailAt = th => { const r = SNAIL.r0 + SNAIL.c * th + SNAIL.r0 * (.035 * Math.sin(th * .83 + 1.3) + .02 * Math.sin(th * 2.1 + 4.1)), a = th + SNAIL.a0; return { x: r * Math.sin(a), y: -r * Math.cos(a), r }; };
const ringR = (R, a, wob) => R * (1 + wob * (.016 * Math.sin(a * 2 + 1.3) + .009 * Math.sin(a * 3 + 4.1) + .012 * Math.sin(a + .6)));   // mirrors written() in the TRACKS shader
const orb = { a: .12, roll: 0 };                          // where on its circle the stone is, and how far it has turned
// Places in the document where a circle lies in the sand: 0 hero, 1–4 the four steps, 5 the contact button.
// drawn[] is how much of each circle the stone has drawn so far, by angle.
// 6 is the snail around the big amber: its r is the outer radius, `left` the part of it still to be drawn.
M.stones = []; M.obst = []; M.plan = []; M.feel = []; M.heaps = []; M.ells = []; M.things = []; M.tufts = [];
const SITES = Array.from({ length: 7 }, () => ({ x: 0, y: 0, r: 0, w: 8, drawn: new Float32Array(128) }));
SITES[6].left = 1;
const patBuf = new Float32Array(8), patABuf = new Float32Array(8), patBBuf = new Float32Array(8), patCBuf = new Float32Array(2), patWBuf = new Float32Array(8), patVBuf = new Float32Array(8), patUBuf = new Float32Array(8);
const siteBuf = new Float32Array(24), snailBuf = new Float32Array(4), stBuf = new Float32Array(48), stTBuf = new Float32Array(48), stUBuf = new Float32Array(48), obBuf = new Float32Array(96), obTBuf = new Float32Array(96), curveBuf = new Float32Array(32), curveBox = new Float32Array(4), gothBuf = new Float32Array(4), grBuf = new Float32Array(64), ellBuf = new Float32Array(12), ellTBuf = new Float32Array(6);
const bead = { mode: 'ring', site: 0, init: false, skip: true, th: 0, out: false, v: 0, run: 0, ox: 0, oy: 0, snap: false, ell: null, ea: 0, lap: 0, need: 0, skipText: null, near: 1e9, ax: 0, ay: 0, stall: 0, aid: 0, lv: 0, since: 0, goPlay: false, idle: 0, peekT: 0, peekAt: -99, sink: 0, X: 0, Y: 0, h: 0, x: 0, y: 0, vx: 0, vy: 0, rest: 0, r: 14, px: 0, py: 0 };

let activeStep = -1, lastT = performance.now(), lastSy = scrollY, sandOn = true;

function frame(now) {
  const dt = Math.min(.05, (now - lastT) / 1000); lastT = now;
  if (!RM) S.t += dt;
  const { vw, vh } = S, t = S.t;

  /* ── read ── */
  const dScroll = scrollY - S.sy;
  S.sy = scrollY;

  /* ── state ── */
  const prev = S.ss;
  S.ss = RM ? S.sy : lerp(S.ss, S.sy, damp(9, dt));
  if (Math.abs(S.sy - S.ss) < .05) S.ss = S.sy;
  S.vel = (S.ss - prev) / Math.max(dt, .001);
  const ss = S.ss;
  if (S.ready) S.intro = Math.min(1, S.intro + dt * .9);
  S.pk = lerp(S.pk, S.pv, damp(9, dt)); S.pv *= Math.exp(-6 * dt);
  if (!RM) stepCtrl(dt, (S.vel / vh) * 9 * dt + S.pdy);
  S.pdy = 0;
  stepWave(t);
  const pp = clamp(ss / M.docH);
  { const ax = -.6 - .22 * pp, ay = .8 - .3 * pp, l = Math.hypot(ax, ay); SUN.lx = ax / l; SUN.ly = ay / l; SUN.el = .31 - .09 * pp; }

  /* progress along the four steps */
  const refY = ss + vh * .5, c = M.stepC;
  let f = 0;
  if (refY > c[0]) {
    f = 3 + clamp((refY - c[3]) / ((c[3] - c[2]) * .4));
    for (let i = 0; i < 3; i++) if (refY < c[i + 1]) { f = i + (refY - c[i]) / (c[i + 1] - c[i]); break; }
  }
  const act = f >= 3.5 ? 3 : clamp(Math.round(f), 0, 3);
  const loopLive = ss > M.loopTop - vh * 1.4 && ss < M.loopEnd + vh;

  const iE = easeIO(S.intro), beadO = iE;

  /* ── the stone lives in the sand ──
     It belongs to the circle nearest the middle of the screen, rolls there on a way of its own,
     and draws that circle by going round it. Every move leaves a real track; the angle it has
     turned is always the distance rolled divided by its radius. */
  const mid = S.sy + vh * .5;
  let wantSite = bead.site, best = 1e9;
  for (let i = 0; i < 7; i++) { const dd = Math.abs(SITES[i].y - mid); if (dd < best) { best = dd; wantSite = i; } }
  const leave = wantSite !== bead.site && Math.abs(SITES[bead.site].y - mid) > best + vh * .12;
  bead.out = !RM && leave && bead.site === 6 && bead.mode === 'ring';      // it leaves the snail the way it came in: along its own groove
  if (leave && !bead.out) {
    // On its circle and in sight it does not break away just anywhere: it rolls on until its line points to where it is
    // going, and leaves along it (at the latest after once round). Out of sight, or in the middle of an ornament, it goes at once.
    let go = true; const sY = bead.Y - S.sy;
    if (bead.mode === 'ring' && bead.site !== 6 && !RM && bead.mh !== undefined && sY > -bead.r - 10 && sY < vh + bead.r + 10) {
      const n = SITES[wantSite], aB = Math.atan2(bead.X - n.x, -(bead.Y - n.y)), dC = Math.hypot(bead.X - n.x, bead.Y - n.y), aE = aB + Math.acos(clamp(Math.min(n.r / Math.max(dC, 1), dC / n.r)));
      const gd = Math.atan2(n.y - n.r * Math.cos(aE) - bead.Y, n.x + n.r * Math.sin(aE) - bead.X);
      bead.lv += dt;
      go = Math.abs(((gd - bead.mh + Math.PI) % 6.2831853 + 6.2831853) % 6.2831853 - Math.PI) < .14 || bead.lv > 6.2831853 * SITES[bead.site].r / 165 + 1;
    }
    if (go) { bead.site = wantSite; bead.since = 0; bead.lv = 0; if (bead.mode === 'ring' || bead.mode === 'pat') { bead.mode = 'travel'; bead.h = bead.mh ?? bead.h; bead.near = 1e9; bead.stall = 0; bead.aid = 0; } }
  } else bead.lv = 0;
  const site = SITES[bead.site];
  const brT = clamp(site.r * .075, 9, 19);
  bead.r = bead.init ? lerp(bead.r, brT, damp(3, dt)) : brT;
  const br = bead.r;
  // One calm pace, and no sudden changes of it: the stone gathers speed and loses it gradually.
  const CRUISE = 165, pace = vT => { bead.v += clamp(vT - bead.v, -260 * dt, 190 * dt); return bead.v * dt; };
  // Nobody traces a line twice exactly: each time round it runs a hair beside the last.
  const stray = (along, R) => R * .018 * (vnoise(along * .85, 5.3 + bead.site * 3.1 + bead.run * 7.7) - .5);
  // Where it joins a line it does not jump onto it: whatever it is off by when it arrives fades out over the next second.
  const settle = (nx, ny) => {
    if (bead.snap) { bead.ox = bead.X - nx; bead.oy = bead.Y - ny; bead.snap = false; }
    const k = Math.exp(-dt * 2.2); bead.ox *= k; bead.oy *= k;
    bead.X = nx + bead.ox; bead.Y = ny + bead.oy;
  };
  if (!bead.init && S.ready && sand) {                    // no sand, no stone
    bead.init = true; bead.skip = true; bead.mode = 'ring'; orb.a = .12; bead.th = SNAIL.TH;
    if (RM) { SITES.forEach(st => st.drawn.fill(1)); SITES[6].left = 0; sand.resize(); }   // reduced motion: the circles are simply there (maps rebuilt with them in)
    const r0 = ringR(site.r, orb.a, 1); bead.X = site.x + r0 * Math.sin(orb.a); bead.Y = site.y - r0 * Math.cos(orb.a);
  }
  const X0 = bead.X, Y0 = bead.Y;

  // Is the pointer moving, or resting? And is anybody there at all?
  S.pstill = S.pmov > 1.5 ? 0 : S.pstill + dt; S.pmov = 0;
  const alone = (performance.now() - S.lastAct) / 1000;
  if (IDLE.on && alone < .6) {                                   // somebody is back: the line may go, the stone returns to its work
    IDLE.on = false; IDLE.wake = 1.4; IDLE.path = null; sand.forget();
    if (bead.mode === 'wait' || bead.mode === 'gowrite' || bead.mode === 'write') { bead.mode = 'travel'; bead.near = 1e9; bead.stall = 0; bead.aid = 0; bead.since = 0; }
  }
  IDLE.wake = Math.max(0, IDLE.wake - dt);
  if (!IDLE.on && alone > 40 && !RM && sand && bead.init && !document.hidden && (bead.mode === 'ring' || bead.mode === 'pat' || bead.mode === 'travel')) {
    IDLE.on = true; IDLE.phase = 'fade'; IDLE.t = 0; bead.waitRing = bead.mode === 'ring' && bead.site !== 6; bead.h = bead.mh ?? orb.a; bead.mode = 'wait';
  }
  if (IDLE.on) {
    IDLE.t += dt;
    if (IDLE.phase === 'fade') {
      // Nobody has touched the page for a while. Everything the stone has made is let go, slowly …
      const k = Math.exp(-dt * 1.3);
      SITES.forEach(st => { for (let i = 0; i < 128; i++) st.drawn[i] *= k; st.pat = undefined; }); SITES[6].left = 1;
      M.ells.forEach(e => { for (let i = 0; i < 128; i++) e.drawn[i] *= k; e.done = false; });
      if (IDLE.t > 4.5) {                                          // … and then it writes a line, where there is room for one
        let n = Math.floor(Math.random() * SAYINGS.length); if (n === IDLE.last) n = (n + 1) % SAYINGS.length; IDLE.last = n;
        IDLE.path = writing(SAYINGS[n]); IDLE.phase = IDLE.path ? 'go' : 'rest'; if (IDLE.path) bead.mode = 'gowrite';
      }
    }
  }
  // The pointer has been lying still for a while and the work is done: it comes over for a look.
  if (bead.init && !RM && FINE && S.ptr && !IDLE.on && S.pstill > 2.4 && bead.mode === 'ring' && bead.site !== 6 && t - bead.peekAt > 24 && SITES[bead.site].drawn.every(v => v > .97)) {
    const d = Math.hypot(S.mx - bead.x, S.my - bead.y);
    if (d > 170 && d < 620 && !M.obst.some(o => S.mx > o.x - 20 && S.mx < o.x + o.w + 20 && S.my + S.sy > o.y - 20 && S.my + S.sy < o.y + o.h + 20)) { bead.mode = 'peek'; bead.peekT = 9; bead.peekAt = t; bead.h = orb.a; }
  }
  for (const hp of M.heaps) { hp.off = bead.mode === 'travel' && hp.site === bead.site; refit(hp); }
  // The network's part, wherever the stone is steered towards a point: senses in, a turn and a pace out.
  const steer = (gx, gy) => {
    const wh = FLY.whiskers; FLY.feel(bead.X, bead.Y, bead.h, br + 6, M.feel, wh);
    bead.h += FLY.step(bead.h, Math.atan2(gy - bead.Y, gx - bead.X), wh, dt, Math.hypot(gx - bead.X, gy - bead.Y)) * dt;   // it turns as the fly's circuit says; its pace is always the same
    const ds = pace(CRUISE); bead.X += Math.cos(bead.h) * ds; bead.Y += Math.sin(bead.h) * ds;
  };
  // Brass, brick, writing and grass are solid for it: should it ever get onto one, it is back at the edge at once.
  const solid = (ex, ey) => { for (const ob of M.obst) {
    if (bead.X <= ob.x - br || bead.X >= ob.x + ob.w + br || bead.Y <= ob.y - br || bead.Y >= ob.y + ob.h + br) continue;
    if (ex > ob.x - br && ex < ob.x + ob.w + br && ey > ob.y - br && ey < ob.y + ob.h + br) continue;
    const bx0 = bead.X, by0 = bead.Y; queueMicrotask(() => FLY.punish(Math.sign(-Math.sin(bead.h) * (bead.X - bx0) + Math.cos(bead.h) * (bead.Y - by0)) || 1));
    const d4 = [bead.X - (ob.x - br), ob.x + ob.w + br - bead.X, bead.Y - (ob.y - br), ob.y + ob.h + br - bead.Y], k = d4.indexOf(Math.min(...d4));
    if (k === 0) bead.X = ob.x - br; else if (k === 1) bead.X = ob.x + ob.w + br; else if (k === 2) bead.Y = ob.y - br; else bead.Y = ob.y + ob.h + br;
  } };
  const onScreen = () => { bead.X = clamp(bead.X, br + 6, vw - br - 6); bead.Y = clamp(bead.Y, S.sy + br + 6, S.sy + vh - br - 6); };
  if (!bead.init) { /* not on the beach yet */ }
  else if (bead.mode === 'peek') {
    // It keeps its distance and walks round the pointer, the way one looks at something from all sides. If the pointer stirs, it goes back to work.
    bead.peekT -= dt;
    const dx = bead.x - S.mx, dy = bead.y - S.my, d = Math.hypot(dx, dy) || 1, a = Math.atan2(dy, dx) + .85 * clamp(1 - Math.abs(d - 135) / 160);
    steer(S.mx + Math.cos(a) * 135, S.my + S.sy + Math.sin(a) * 135);
    solid(-1e9, -1e9); onScreen();
    if (bead.peekT <= 0 || !S.ptr || S.pstill < .01) { bead.mode = 'travel'; bead.near = 1e9; bead.stall = 0; bead.aid = 0; }
  } else if (bead.mode === 'wait') {
    // it rolls out and stops: along its circle if it was on one, otherwise straight on
    const ds = pace(0);
    if (ds > .01) {
      if (bead.waitRing) { orb.a += ds / Math.max(site.r, 30); const rr = ringR(site.r, orb.a, 1); settle(site.x + rr * Math.sin(orb.a), site.y - rr * Math.cos(orb.a)); }
      else { bead.X += Math.cos(bead.h) * ds; bead.Y += Math.sin(bead.h) * ds; solid(-1e9, -1e9); }
    }
  } else if (bead.mode === 'gowrite') {
    // to where the line is to begin
    const gx = IDLE.path.pts[0], gy = IDLE.path.pts[1], c = wayRound(bead.X, bead.Y, gx, gy, br + 12);
    steer(c ? c[0] : gx, c ? c[1] : gy); solid(gx, gy);
    // There, or as near as it gets: a point close beside its way it cannot turn onto, so once it starts to move away again
    // it begins from where it is (and slides onto the line, as it does wherever it joins one).
    if (bead.gfor !== IDLE.path) { bead.gfor = IDLE.path; bead.gmin = 1e9; }
    const dG = Math.hypot(gx - bead.X, gy - bead.Y); bead.gmin = Math.min(bead.gmin, dG);
    if ((dG < 22 || (bead.gmin < 70 && dG > bead.gmin + 5)) && IDLE.wake <= 0) { bead.mode = 'write'; bead.snap = true; }
  } else if (bead.mode === 'write') {
    // it writes: along the line, at its usual pace
    const W = IDLE.path; W.s = Math.min(W.len, W.s + pace(Math.min(CRUISE, Math.sqrt(460 * Math.max(W.len - W.s, 0)) + 6)));   // it slows down towards the end of the line
    while (W.i < W.cum.length - 2 && W.cum[W.i + 1] < W.s) W.i++;
    const u = clamp((W.s - W.cum[W.i]) / Math.max(W.cum[W.i + 1] - W.cum[W.i], .001));
    settle(lerp(W.pts[2 * W.i], W.pts[2 * W.i + 2], u), lerp(W.pts[2 * W.i + 1], W.pts[2 * W.i + 3], u));
    if (W.s >= W.len) { if (IDLE.task) { const done = IDLE.task; IDLE.task = null; IDLE.path = null; bead.mode = 'travel'; bead.near = 1e9; bead.stall = 0; bead.aid = 0; bead.since = 0; done(); } else { bead.mode = 'wait'; IDLE.phase = 'rest'; } }
  } else if (bead.mode === 'pat') {
    // Its circle is whole, so it draws an ornament: one line that leaves the circle, goes round it as petals, rings or
    // ripples, and comes back. At its usual pace; the line has no corners, so it never has to turn sharply.
    const pt = site.pat;
    if (!pt || pt.done) bead.mode = 'ring';
    else {
      const r = patS(pt, site.r, pt.s), dr = (patS(pt, site.r, pt.s + .012) - r) / .012;
      pt.s += pace(CRUISE) / Math.hypot(r, dr);
      const a = pt.a0 + pt.s, rr = patS(pt, site.r, pt.s);
      settle(site.x + rr * Math.sin(a), site.y - rr * Math.cos(a));
      if (pt.s >= patEnd(pt)) { pt.done = true; pt.s = patEnd(pt); bead.mode = 'ring'; orb.a = a; bead.since = 0; bead.snap = true; }
    }
  }
  else if (RM && (bead.mode === 'ring' || bead.mode === 'travel')) {
    // reduced motion: nothing rolls by itself. The stone lies at the circle in view, beside the amber at the snail.
    const q = bead.site === 6 ? snailAt(0) : { x: ringR(site.r, .12, 1) * Math.sin(.12), y: -ringR(site.r, .12, 1) * Math.cos(.12) };
    if (bead.X !== site.x + q.x || bead.Y !== site.y + q.y) bead.skip = true;
    bead.X = site.x + q.x; bead.Y = site.y + q.y; bead.mode = 'ring';
  } else if (bead.mode === 'ring' && bead.site === 6) {
    // the snail: in from the outer end, at the same pace whether the groove is there already or not.
    // Towards the inner end it slows down and comes to lie beside the amber.
    const th0 = Math.min(bead.th, SNAIL.TH), r = snailAt(th0).r, sY = bead.Y - S.sy;
    if (bead.out || bead.goPlay) {
      bead.th = Math.min(SNAIL.TH, th0 + pace(bead.out ? CRUISE : Math.min(CRUISE, Math.sqrt(300 * (SNAIL.TH - th0) * r) + 14)) / r);
      if (bead.out && (bead.th >= SNAIL.TH || sY < -120 || sY > vh + 120)) { bead.out = bead.goPlay = false; bead.site = wantSite; bead.mode = 'travel'; bead.h = bead.mh ?? bead.h; }
      else if (bead.th >= SNAIL.TH) bead.goPlay = false;        // at the outer end it turns round and comes in again
    } else if (th0 > 0) {
      bead.th = Math.max(0, th0 - pace(Math.min(CRUISE, Math.sqrt(300 * th0 * r) + 14)) / r);
      if (bead.th < site.left * SNAIL.TH) {
        for (let i = Math.ceil(bead.th / SNAIL.TH * 127); i <= Math.min(127, Math.ceil(site.left * 127)); i++) site.drawn[i] = 1;
        site.left = bead.th / SNAIL.TH;
      }
    } else { bead.v = 0; bead.idle += dt; if (bead.idle > 2.2) { bead.idle = 0; bead.goPlay = true; } }   // it has lain beside the amber for a moment: out again along its groove, and back in
    const th = Math.min(bead.th, SNAIL.TH), q = snailAt(th), k = 1 + stray(th, SNAIL.r0) / q.r;
    settle(site.x + q.x * k, site.y + q.y * k);
  } else if (bead.mode === 'ring') {
    const da = pace(CRUISE) / Math.max(site.r, 30);
    orb.a += da; if (bead.site === 0) WAVE.laps += da / 6.2831853;
    const rr = ringR(site.r, orb.a, 1) + stray(orb.a, site.r);
    settle(site.x + rr * Math.sin(orb.a), site.y - rr * Math.cos(orb.a));
    const at = fract(orb.a / 6.2831853) * 128;
    for (let j = -3; j <= 0; j++) { const i = ((Math.floor(at) + j) % 128 + 128) % 128; site.drawn[i] = Math.min(1, site.drawn[i] + dt * 9); }
    bead.since += da / 6.2831853;
    if (site.pat === undefined) site.pat = newPattern(bead.site);
    // Its first circle is whole: before anything else it says hello, in the sand. (In Lübeck that is "Moin"; whoever comes back gets two.)
    // (Not switched on yet: it has not been watched on a real visit. Add ?moin to the address to see it.)
    if (!bead.hello && MOIN && !RM && bead.site === 0 && bead.since > 1.02 && S.sy < 60 && !IDLE.on && !IDLE.task && !WAVE.on && site.drawn.every(v => v > .97)) {
      bead.hello = true; const path = writing(T(FLY.visits > 1 ? 'MOIN MOIN' : 'MOIN', FLY.visits > 1 ? 'HELLO AGAIN' : 'HELLO'));
      if (path) { IDLE.wake = .4; bead.h = orb.a; IDLE.path = path; IDLE.task = () => {}; bead.out = false; bead.ell = null; bead.mode = 'gowrite'; }
    }
    if (!RM && bead.mode === 'ring' && bead.since > 1.05 && site.pat && !site.pat.done && site.pat.s === 0 && site.drawn.every(v => v > .97) && !(bead.site === 0 && WAVE.on)) {
      site.pat.a0 = orb.a; bead.mode = 'pat';                 // the circle is whole: now the ornament, starting where it is
    }
  } else if (bead.mode === 'drag') {
    const k = damp(26, dt), nx = lerp(bead.X, bead.px, k), ny = lerp(bead.Y, bead.py + S.sy, k);
    bead.vx = (nx - bead.X) / Math.max(dt, .001); bead.vy = (ny - bead.Y) / Math.max(dt, .001);
    bead.X = nx; bead.Y = ny;
  } else if (bead.mode === 'free') {
    // Rolling in sand: part of the resistance grows with speed, so the stone runs out gently instead of stopping dead.
    // In the swash it hardly weighs anything (amber is barely heavier than sea water): the sheet takes it along,
    // up the beach and back again, as far as there is water under it.
    const depth = waterAt(bead.X, bead.Y, t), afloat = clamp(depth / 30);
    if (depth > 3) {
      const kc = 1 - Math.exp(-dt * 4.4 * afloat), local = frontY(bead.X, t) / Math.max(WAVE.y, 1);
      bead.vy += (WAVE.u * local - bead.vy) * kc;
      bead.vx += ((vnoise(t * .45, 9.1) - .5) * 150 - bead.vx) * kc * .35;
    }
    const sp = Math.hypot(bead.vx, bead.vy), dec = (60 + 1.15 * sp) * (1 - .85 * afloat) * dt;
    if (sp > dec) { bead.vx -= bead.vx / sp * dec; bead.vy -= bead.vy / sp * dec; } else { bead.vx = bead.vy = 0; }
    bead.X += bead.vx * dt; bead.Y += bead.vy * dt; bead.v = 0;
    if (bead.X < br) { bead.X = br; bead.vx = Math.abs(bead.vx) * .45; } else if (bead.X > vw - br) { bead.X = vw - br; bead.vx = -Math.abs(bead.vx) * .45; }
    if (bead.Y < -50) { bead.Y = -50; bead.vy = Math.max(bead.vy, 0); }          // the sea keeps it just out of sight until the water has gone
    bead.rest = depth > 3 ? 0 : sp < 8 ? bead.rest + dt : 0;
    if (bead.rest > 1.3 || (depth <= 3 && (bead.Y - S.sy < -80 || bead.Y - S.sy > vh + 80))) { bead.mode = 'travel'; bead.rest = 0; bead.h = Math.atan2(site.y - bead.Y, site.x - bead.X); }
  } else if (bead.mode === 'ell') {
    // round a heading instead of through it: a whole ellipse the first time, afterwards only as far as it needs
    const E = bead.ell, dE = pace(CRUISE) / Math.hypot(E.a * Math.cos(bead.ea), E.b * Math.sin(bead.ea));
    bead.ea += dE; bead.lap += dE; E.w = br * .5;
    const at = fract(bead.ea / 6.2831853) * 128;
    for (let j = -3; j <= 0; j++) E.drawn[((Math.floor(at) + j) % 128 + 128) % 128] = 1;
    if (bead.lap >= 6.2831853) E.done = true;
    const q = ellAt(E, bead.ea); settle(q.x, q.y);
    const sq = bead.site === 6 ? snailAt(SNAIL.TH) : { x: 0, y: 0 }, gx = site.x + sq.x - bead.X, gy = site.y + sq.y - bead.Y;
    const clear = (bead.X - E.cx) / E.a * gx / E.a + (bead.Y - E.cy) / E.b * gy / E.b > .12 * Math.hypot(gx / E.a, gy / E.b);
    const sY = bead.Y - S.sy, away = (sY < -180 || sY > vh + 180) && (E.cy - S.sy < -E.b || E.cy - S.sy > vh + E.b);
    if (away) { E.drawn.fill(1); E.done = true; }                 // nobody is looking: it finishes its round out of sight
    if (away || (bead.lap >= bead.need && clear)) {
      bead.mode = 'travel'; bead.skipText = E; bead.ell = null;
      bead.h = Math.atan2(E.b * Math.sin(bead.ea), E.a * Math.cos(bead.ea));
    }
  } else {
    // on its way, never in a straight line. It steers for the point where a line from here touches the circle,
    // so the way there turns into the circle without a corner.
    const aB = Math.atan2(bead.X - site.x, -(bead.Y - site.y)), dC = Math.hypot(bead.X - site.x, bead.Y - site.y);
    const aE = aB + Math.acos(clamp(Math.min(site.r / Math.max(dC, 1), dC / site.r))), rE = ringR(site.r, aE, 1);
    const sq = bead.site === 6 ? snailAt(SNAIL.TH) : null;               // the snail is always entered at its outer end
    const pt = site.pat && !site.pat.done && site.pat.s > 0 ? site.pat : null;      // an ornament left half drawn is taken up where it stopped
    const pr = pt ? patS(pt, site.r, pt.s) : 0, pa = pt ? pt.a0 + pt.s : 0;
    const ex = pt ? site.x + pr * Math.sin(pa) : site.x + (sq ? sq.x : rE * Math.sin(aE)), ey = pt ? site.y - pr * Math.cos(pa) : site.y + (sq ? sq.y : -rE * Math.cos(aE));
    const dxT = ex - bead.X, dyT = ey - bead.Y, dist = Math.hypot(dxT, dyT), sY = bead.Y - S.sy;
    if (pt && dist < 12) { bead.mode = 'pat'; bead.snap = true; bead.near = 1e9; bead.stall = 0; bead.aid = 0; }
    else if (dist > vh * 1.4 && (sY < -200 || sY > vh + 200)) {            // far away and out of sight: come in from the edge of the screen
      bead.Y = S.sy + (ey > bead.Y ? -160 : vh + 160); bead.skip = true; bead.skipText = null;
      bead.X = clamp(ex + (vnoise(t, 4.4) - .5) * 260, 40, vw - 40);  // … more or less above or below where it is going
      for (let k = 0; k < 14 && (M.obst.some(o => bead.X > o.x - 40 && bead.X < o.x + o.w + 40 && bead.Y > o.y - 60 && bead.Y < o.y + o.h + 60) || M.ells.some(e => ((bead.X - e.cx) / (e.a + 40)) ** 2 + ((bead.Y - e.cy) / (e.b + 40)) ** 2 < 1)); k++)
        bead.X = clamp(ex + (k % 2 ? 1 : -1) * (60 + 60 * (k >> 1)), 30, vw - 30);            // … and not on top of a lectern or a heading
      if (sq) { bead.X = ex + 60; bead.Y = Math.min(S.sy - 60, ey - 200); }   // … for the snail from above its outer end, so the way in runs on into it
      bead.h = Math.atan2(ey - bead.Y, ex - bead.X); bead.v = 220; bead.near = 1e9; bead.stall = 0; bead.aid = 0; FLY.reset();
    } else if (!pt && (dist < (sq ? 16 : 12) || (!sq && Math.abs(dC - ringR(site.r, aB, 1)) < 9))) { bead.mode = 'ring'; orb.a = aB; bead.th = SNAIL.TH; bead.run++; bead.snap = true; bead.skipText = null; bead.near = 1e9; bead.stall = 0; bead.aid = 0; }
    else {
      // Is a heading in the way? Then round it, on its ellipse. Is brass or brick in the way? Then past its corner.
      let gx = ex, gy = ey, E = null, first = 2;
      for (const e of M.ells) {
        if (e === bead.skipText) continue;
        // where does the straight way first come inside the ellipse?
        const px = (bead.X - e.cx) / e.a, py = (bead.Y - e.cy) / e.b, dx = dxT / e.a, dy = dyT / e.b;
        const A = dx * dx + dy * dy, B = px * dx + py * dy, Cq = px * px + py * py - .86, D = B * B - A * Cq;
        if (D <= 0 || A < 1e-9) continue;
        const u = (-B - Math.sqrt(D)) / A, v2 = (-B + Math.sqrt(D)) / A;
        if (v2 > 0 && u < 1 && Math.max(u, 0) < first) { first = Math.max(u, 0); E = e; }
      }
      if (E) {
        const px = (bead.X - E.cx) / E.a, py = (bead.Y - E.cy) / E.b, k = Math.hypot(px, py), a0 = Math.atan2(px, -py);
        if (Math.abs(k - 1) < .05) { bead.mode = 'ell'; bead.ell = E; bead.ea = a0; bead.lap = 0; bead.need = E.done ? 0 : 6.2831853; bead.snap = true; bead.run++; }
        const q = ellAt(E, a0 + (k < 1 ? 0 : Math.acos(clamp(1 / k)))); gx = q.x; gy = q.y;   // from outside: to where a line from here touches it; should it ever be inside: straight out
      }
      // Which way round whatever stands between here and there is worked out plainly (the corner that makes the shortest detour).
      // How to get to that point — the turning, the pace, the keeping clear — is the little network's business.
      if (!E) { const c = wayRound(bead.X, bead.Y, ex, ey, br + 12);
        if (c) { gx = c[0]; gy = c[1];
          // close to the corner already: it looks past it to the next point, so it rounds the corner instead of circling it
          if (Math.hypot(gx - bead.X, gy - bead.Y) < 46) { const n = wayRound(gx, gy, ex, ey, br + 12), tx = n ? n[0] : ex, ty = n ? n[1] : ey; if (!wayRound(bead.X, bead.Y, tx, ty, br + 12)) { gx = tx; gy = ty; } } } }   // … but only when it can see it
      // Has it made no headway for a while all the same? Then it is simply led for a moment.
      // (Getting nowhere is not the same as not getting nearer: a way round leads away at first. So: is it still where it was a while ago?)
      if (bead.near > 1e8 || Math.hypot(bead.X - bead.ax, bead.Y - bead.ay) > 120) { bead.ax = bead.X; bead.ay = bead.Y; bead.near = 0; bead.stall = 0; } else bead.stall += dt;
      if (bead.stall > 2.5) { bead.aid = 2.5; bead.near = 1e9; FLY.punish(FLY.whiskers[0] < FLY.whiskers[4] ? 1 : -1); }   // stuck: that, too, is a lesson
      if (bead.mode === 'ell') { /* it has just joined the ellipse */ }
      else if (bead.aid > 0) {
        bead.aid -= dt;
        const dh = ((Math.atan2(gy - bead.Y, gx - bead.X) - bead.h + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
        // led, it turns no faster than it ever does; and a point too close beside it to be turned onto it first rolls past
        if (Math.hypot(gx - bead.X, gy - bead.Y) > 110 || Math.abs(dh) < 1.1) bead.h += clamp(dh * damp(6, dt), -3.2 * dt, 3.2 * dt);
        const ds = pace(CRUISE); bead.X += Math.cos(bead.h) * ds; bead.Y += Math.sin(bead.h) * ds;
      } else steer(gx, gy);
      solid(ex, ey);
    }
  }
  // Brick stands higher than the stone is round: thrown against a wall or a lectern it bounces off, like off the big amber.
  if (bead.init && bead.mode === 'free') for (const o of M.stones) {
    const cx = clamp(bead.X, o.x, o.x + o.w), cy = clamp(bead.Y, o.y, o.y + o.h), dx = bead.X - cx, dy = bead.Y - cy, dd = Math.hypot(dx, dy);
    if (dd >= br || (dd < .01 && (bead.X <= o.x || bead.X >= o.x + o.w))) continue;
    const nx = dd > .01 ? dx / dd : 0, ny = dd > .01 ? dy / dd : (bead.vy > 0 ? -1 : 1), vn = bead.vx * nx + bead.vy * ny;
    bead.X = cx + nx * br; bead.Y = cy + ny * br;
    if (vn < 0) { bead.vx -= 1.5 * vn * nx; bead.vy -= 1.5 * vn * ny; }
  }
  // the big stone does not give way: the small one cannot roll through it. Thrown at it, it bounces
  // off and keeps about half its speed; led or steered against it, it slides round.
  if (bead.init && bead.mode !== 'ring' && bead.mode !== 'ell' && bead.mode !== 'pat') {
    const g = M.gem, dx = bead.X - g.x, dy = bead.Y - g.y, dd = Math.hypot(dx, dy), gap = g.r * 1.03 + br;
    if (dd < gap && dd > .01) {
      const nx = dx / dd, ny = dy / dd, vn = bead.vx * nx + bead.vy * ny;
      bead.X = g.x + nx * gap; bead.Y = g.y + ny * gap;
      if (bead.mode === 'free' && vn < 0) {
        bead.vx -= 1.55 * vn * nx; bead.vy -= 1.55 * vn * ny;
        if (spray && vn < -90) spray.emit(g.x + nx * g.r, g.y + ny * g.r - S.sy, nx * 5, ny * 5, 5, .8);
      }
    }
  }
  PUSH.length = 0;
  if (bead.init) {
    const firm = bead.mode === 'ring' || bead.mode === 'pat' || bead.mode === 'ell' || bead.mode === 'write', kv = 1 / Math.max(dt, .001);
    PUSH.push({ x: bead.X, y: bead.Y, r: br, bead: true, firm, m: 1.1 * br * br * (bead.mode === 'free' ? 1 : bead.mode === 'drag' ? 8 : 4),
      vx: bead.mode === 'free' ? bead.vx : (bead.X - X0) * kv, vy: bead.mode === 'free' ? bead.vy : (bead.Y - Y0) * kv });
  }
  if (digging && performance.now() - FINGER.t < 120) PUSH.push({ x: FINGER.x, y: FINGER.y, r: 8, vx: FINGER.vx, vy: FINGER.vy, m: 1e6, firm: true, finger: true });
  bodies(dt);
  if (bead.init && !bead.skip && !RM && dt > 0 && dt < .1 && bead.mode !== 'free' && bead.mode !== 'drag' && bead.mode !== 'write') {
    const A = 3200 * dt, vx = (bead.X - X0) / dt, vy = (bead.Y - Y0) / dt, px = bead.pvx || 0, py = bead.pvy || 0, dvx = vx - px, dvy = vy - py, dv = Math.hypot(dvx, dvy);
    if (dv > A) { const k = A / dv; bead.X = X0 + (px + dvx * k) * dt; bead.Y = Y0 + (py + dvy * k) * dt; }
  }
  if (bead.skip) { bead.pvx = Math.cos(bead.h) * bead.v; bead.pvy = Math.sin(bead.h) * bead.v; }
  else if (dt > 0) { bead.pvx = (bead.X - X0) / dt; bead.pvy = (bead.Y - Y0) / dt; }
  bead.x = bead.X; bead.y = bead.Y - S.sy;
  { const still = Math.hypot(bead.X - X0, bead.Y - Y0) < .15; bead.sink = clamp(bead.sink + (still ? dt / 2.5 : -dt / .35)); }
  if (bead.init) {
    const mv = Math.hypot(bead.X - X0, bead.Y - Y0);
    if (bead.skip) bead.skip = false;
    else if (mv > .2 && mv < 120) {
      // it leaves a track in sand, none on brass or brick (on its way from ring to ring of an ornament a light one, which goes)
      const hop = bead.mode === 'pat' && site.pat && patHop(site.pat, site.pat.s);
      if (sand && sandOn && !M.stones.some(o => bead.X > o.x && bead.X < o.x + o.w && bead.Y > o.y && bead.Y < o.y + o.h)) sand.stroke(X0, Y0 - S.sy, bead.x, bead.y, bead.mode === 'write' ? 100 + (!IDLE.path || !IDLE.path.ink || IDLE.path.ink[IDLE.path.i] ? 4.8 : 1.4) : br * (hop ? .36 : .5),
          hop || (bead.mode !== 'ring' && bead.mode !== 'pat' && bead.mode !== 'ell' && bead.mode !== 'write'), bead.mode === 'write' ? -1 : 0);   // writing: a light, clean line (100 + width), meant to stay
      if (spray && waterAt(bead.X, bead.Y, t) < 2 && bead.y > -30 && bead.y < vh + 30) {       // a little sand flies all the time it rolls, more the faster it goes
        const want = mv * (.09 + .03 * mv), n = Math.floor(want) + (Math.random() < want % 1 ? 1 : 0), ux = (bead.X - X0) / mv, uy = (bead.Y - Y0) / mv;
        if (n) spray.emit(bead.x - ux * br * .7, bead.y - uy * br * .7, -ux + (Math.random() - .5) * 1.6, -uy + (Math.random() - .5) * 1.6, Math.min(n, 5), clamp(.28 + mv / 16, .3, 1));
      }
      orb.roll += mv / br; rollBy(bead.X - X0, bead.Y - Y0, br); bead.mh = Math.atan2(bead.Y - Y0, bead.X - X0);
    }
  }

  // An ornament lasts as long as the sand it lies in: once its circle has been well out of sight, or the sea has been over it,
  // the next one will be a new one.
  for (let k = 0; k < 5; k++) { const st = SITES[k]; if (st.pat && k !== bead.site && Math.abs(st.y - mid) > vh * 1.7) st.pat = undefined; }
  if (WAVE.on && SITES[0].pat && waterAt(SITES[0].x, SITES[0].y - SITES[0].r * .2, t) > 10) { SITES[0].pat = undefined; if (bead.mode === 'pat') bead.mode = 'ring'; }
  // water takes a circle away again where it runs over it; the stone redraws it on its next round
  if (WAVE.on) for (let k = 0; k < 6; k++) {
    const st = SITES[k]; if (st.y - st.r > vh * 1.3) continue;
    for (let i = 0; i < 128; i++) {
      const ai = i / 128 * 6.2831853, ri = ringR(st.r, ai, 1);
      if (waterAt(st.x + ri * Math.sin(ai), st.y - ri * Math.cos(ai), t) > 6) st.drawn[i] *= Math.exp(-dt * 3.2);
    }
  }
  // when the swash reaches the stone it lifts it off its line; from then on the water decides (see 'free')
  if (bead.init && !RM && (bead.mode === 'ring' || bead.mode === 'travel' || bead.mode === 'ell' || bead.mode === 'pat') && WAVE.on && waterAt(bead.X, bead.Y, t) > 14) {
    bead.mode = 'free'; bead.rest = 0; bead.out = false;
    bead.vx = (bead.X - X0) / Math.max(dt, .001); bead.vy = (bead.Y - Y0) / Math.max(dt, .001);
  }

  /* ── write ── */
  if (loopLive && act !== activeStep) { activeStep = act; el.steps.forEach((st, i) => st.classList.toggle('is-on', i === act)); }


  if (ss + vh > M.stTop && ss < M.stTop + M.stH + vh) {
    const n = Math.round(clamp((ss + vh * .8 - M.stTop) / (M.stH + vh * .3)) * words.length * 1.05);
    for (let i = 0; i < words.length; i++) words[i].classList.toggle('is-on', i < n);
  }

  const down = S.sy > lastSy + 2, up = S.sy < lastSy - 2;
  if (down && S.sy > vh * .5) el.nav.classList.add('is-hidden'); else if (up) el.nav.classList.remove('is-hidden');
  el.nav.classList.toggle('is-solid', S.sy > M.sheetTop - 60 && S.sy < M.sheetEnd - 70);   // over the paper the bar needs a ground of its own
  lastSy = S.sy;
  el.brandDot.style.transform = `rotate(${(pp * 360).toFixed(1)}deg)`;

  if (bead.init) tabSays(t);
  if (FINE && bead.mode !== 'drag') el.body.classList.toggle('is-grab', beadO > .6 && Math.hypot(S.mx - bead.x, S.my - bead.y) < br + 9);

  /* ── headings in the sand ── */
  let slot = 0; TXT.trk.fill(0);
  for (const it of TXT.items) {
    if (it.off) continue;
    const x = it.x, y = it.y - S.sy, vis = y < vh + 80 && y + it.h > -80;
    if (!it.seen && S.ready && y + it.h * .4 < vh * .88 && y + it.h > 0) it.seen = true;
    if (it.seen && vis && it.p < 1) {
      it.p = RM ? 1 : Math.min(1, it.p + dt / (.95 * it.lines + .5));
      if (spray && it.p < 1) {                                    // sand flies where the tip is
        const along = it.p * 1.08 * it.lines, li = Math.min(it.lines - 1, Math.floor(along)), fx = along - li, lh = (it.h - 40) / it.lines;
        if (fx < 1) spray.emit(x + fx * it.w, y + 20 + (li + .3 + Math.random() * .5) * lh, 1, (Math.random() - .5) * .8, 2, .7);
      }
    }
    // water that ran over a heading took it along; once the beach is clear it is scratched in again
    if (it.p >= 1) {
      if (WAVE.on) { for (let j = 0; j <= 8 && !it.washed; j++) if (frontY(it.x + it.w * j / 8, t) > it.y + 26) it.washed = true; }
      else if (it.washed) {
        it.washAt = it.washAt || t;
        if (t - it.washAt > 1.4) { it.p = 0; it.pp = 0; it.washed = false; it.washAt = 0; }
      }
    }
    // the headings are written into the sand map itself; the map only needs those that are in view
    if (vis && slot < 6) {
      TXT.rect.set([x, y, it.w, it.h], slot * 4); TXT.uv.set(it.uv, slot * 4);
      TXT.trk.set([it.pad, it.p, it.lines, it.pp], slot * 4);
      it.pp = it.p; slot++;
    }
  }

  /* ── draw ── */
  if (dScroll) S.wake = Math.max(S.wake, 6);
  S.wake = Math.max(0, (S.wake || 0) - 1);
  const drawNow = TIER.level > 0 || S.wake > 0;                // a still is only drawn again when the page moves
  if (sand && sandOn && drawNow) {
    for (let i = 0; i < 6; i++) {
      const st = SITES[i], y = st.y - S.sy, near = y > -st.r - 60 && y < vh + st.r + 60;
      siteBuf.set([st.x, y, near ? st.r : 0, st.w], i * 4);
    }
    { const st = SITES[6], y = st.y - S.sy; snailBuf.set([st.x, y, y > -st.r - 60 && y < vh + st.r + 60 ? SNAIL.r0 : 0, st.w]); }
    stBuf.fill(0); stTBuf.fill(0); stUBuf.fill(0); let nSt = 0;
    for (const o of M.stones) {
      const y = o.y - S.sy; if (y > vh + 50 || y + o.h < -50 || nSt >= 12) continue;
      stBuf.set([o.x, y, o.w, o.h], nSt * 4); stTBuf.set([o.kind, o.seed, o.inset, 0], nSt * 4); stUBuf.set(o.uv, nSt * 4); nSt++;
    }
    for (const tr of M.trains) {                              // a gear train: the first turns with the page, the others are driven by it
      let th = tr.ph + tr.spin + (RM ? 0 : S.sy * .0026 + t * .012); tr.list[0].rot = th;
      for (let i = 1; i < tr.list.length; i++) { const a = tr.list[i - 1], b = tr.list[i], phi = Math.atan2(b.y - a.y, b.x - a.x);
        th = phi + Math.PI - 2 * Math.PI / b.slim * (-(phi - th) * a.slim / (2 * Math.PI) + .5); b.rot = th; }
    }
    obBuf.fill(0); obTBuf.fill(0); let nOb = 0;
    for (const o of M.things) {
      const y = o.y - S.sy; if (y > vh + o.size + 30 || y < -o.size - 30 || nOb >= 24) continue;
      obBuf.set([o.x, y, o.size, o.rot], nOb * 4); obTBuf.set([o.kind, o.seed, o.slim, o.stone + .45 * clamp(o.sink)], nOb * 4); nOb++;
    }
    { const f = M.fig[3], y = f.y - S.sy, on = y > -f.r - 40 && y < vh + f.r + 40;
      curveBox.set([f.x, y - f.r * .06, on ? f.r * .7 : 0, f.r * .4]);
      if (on) for (let i = 0; i < 32; i++) curveBuf[i] = clamp(sampleAt(1 - i / 31) * .6, -.76, .76); }
    grBuf.fill(0); let nGr = 0;
    for (const g of M.tufts) {
      const y = g.y - S.sy; if (y > vh + g.size * 2.6 || y < -g.size * 2.6 || nGr >= 16) continue;
      grBuf.set([g.x, y, g.size, g.seed], nGr * 4); nGr++;
    }
    patBuf.fill(0); patABuf.fill(0); patBBuf.fill(0); patCBuf.fill(0); patWBuf.fill(0); patVBuf.fill(0); patUBuf.fill(0); let nPa = 0;
    for (let k = 0; k < 5 && nPa < 2; k++) {
      const st = SITES[k], pt = st.pat, y = st.y - S.sy; if (!pt || pt.s <= 0 || y < -st.r - 320 || y > vh + st.r + 320) continue;
      patBuf.set([st.x, y, st.r, pt.w], nPa * 4); patABuf.set([pt.sq, pt.n, pt.A, pt.ph], nPa * 4); patBBuf.set([pt.R0, pt.D, pt.L, pt.s], nPa * 4); patWBuf.set(pt.W, nPa * 4); patVBuf.set(pt.V, nPa * 4); patUBuf.set(pt.U, nPa * 4); patCBuf[nPa] = pt.a0; nPa++;
    }
    ellBuf.fill(0); ellTBuf.fill(0); let nEl = 0;
    for (const e of M.ells) {
      const y = e.cy - S.sy; if (y - e.b > vh + 60 || y + e.b < -60 || nEl >= 3) continue;
      ellBuf.set([e.cx, y, e.a, e.b], nEl * 4); ellTBuf.set([e.row, e.w], nEl * 2); nEl++;
    }
    sand.setRing(SITES, M.ells);
    sand.render({
      t, scroll: S.sy, warm: pp, lift: IDLE.on ? 27 : 0, liftAll: IDLE.wake > 0 ? 27 : 0,
      gx: M.gem.x, gy: M.gem.y - S.sy, gr: Math.abs(M.gem.y - S.sy - vh / 2) < vh ? M.gem.r : 0,
      sites: siteBuf, snail: snailBuf, st: stBuf, stT: stTBuf, stU: stUBuf, ell: ellBuf, ellT: ellTBuf, pat: patBuf, patA: patABuf, patB: patBBuf, patC: patCBuf, patW: patWBuf, patV: patVBuf, patU: patUBuf, ob: obBuf, obT: obTBuf, nSt, nOb, curve: curveBuf, curveBox, goth: gothBuf, gr: grBuf, nGr,
      bx: bead.x, by: bead.y, br, beadK: beadO, roll: orb.roll, sink: smooth(bead.sink),
      txtRect: TXT.rect, txtUV: TXT.uv, txtTrk: TXT.trk, twigs: M.twigs,
    }, dt);
  }
  if (spray && drawNow) spray.draw(dt, dScroll);
  { const y = M.fig[3].y - S.sy; C.watch = y > -M.fig[3].r && y < vh + M.fig[3].r; }      // (is the curve in view?)

  requestAnimationFrame(frame);
}

/* ═══════════════ Pointer: a finger in the sand, a hand on the stone ═══════════════ */
let pmx = null, pmy = 0, pT = 0, digging = false, levelling = false;
// a furrow needs the left button held down, like a finger pressed into the sand;
// links, buttons and the paper sheets are not sand
const isSand = t => !!sand && (!(t instanceof Element) || !t.closest('a,button,summary,input,textarea,select,label,[data-stone],.nav'));
const stopDig = () => { digging = levelling = false; el.body.classList.remove('is-digging'); };
addEventListener('pointermove', e => {
  S.lastAct = performance.now();
  if (e.pointerType === 'touch') return;
  S.ptr = true; S.pmov += Math.hypot(e.clientX - S.mx, e.clientY - S.my);
  const x = e.clientX, y = e.clientY, now = performance.now();
  if ((digging && !(e.buttons & 1)) || (levelling && !(e.buttons & 2))) stopDig();   // released outside the window
  if (bead.mode === 'drag') { bead.px = x; bead.py = y; }
  else if (pmx !== null && now - pT < 400) {
    const dxp = x - pmx, dyp = y - pmy, sp = Math.hypot(dxp, dyp);
    if (sp > .5 && sp < 260) {
      if (levelling && sand && sandOn) sand.finger(pmx, pmy, x, y, -26);
      else if (digging && sand && sandOn) {
        sand.finger(pmx, pmy, x, y);
        const dtp = Math.max((now - pT) / 1000, .004); Object.assign(FINGER, { x, y: y + scrollY, vx: dxp / dtp, vy: dyp / dtp, t: now });
        if (spray && sp > 5 && Math.random() < .6) spray.emit(x, y, dxp, dyp, Math.min(3, sp * .1), clamp(sp / 30, .35, 1));
      }
      S.pv = Math.max(S.pv, clamp(sp / 26));
      S.pdy += clamp(dyp / S.vh, -.05, .05) * 1.6;
    }
  }
  pmx = S.mx = x; pmy = S.my = y; pT = now;
}, { passive: true });
addEventListener('pointerdown', e => {
  if (e.pointerType === 'touch') return;
  if (e.button === 2 && isSand(e.target)) {                 // right button: take it back, smooth the sand over
    levelling = true; el.body.classList.add('is-digging');
    pmx = S.mx = e.clientX; pmy = S.my = e.clientY; pT = performance.now();
    if (sand && sandOn) sand.stroke(pmx, pmy, pmx + .1, pmy, -26);
    return;
  }
  if (e.button !== 0) return;
  if (bead.init && Math.hypot(e.clientX - bead.x, e.clientY - bead.y) < bead.r + 10) {
    bead.mode = 'drag'; bead.px = e.clientX; bead.py = e.clientY; pmx = null;
    el.body.classList.add('is-grabbing'); e.preventDefault();
  } else if (isSand(e.target)) {
    digging = true; el.body.classList.add('is-digging');
    pmx = S.mx = e.clientX; pmy = S.my = e.clientY; pT = performance.now();
    if (sand && sandOn) sand.stroke(pmx, pmy, pmx + .1, pmy, 8);   // the fingertip goes in
  }
});
const release = () => {
  stopDig();
  if (bead.mode !== 'drag') return;
  const sp = Math.hypot(bead.vx, bead.vy), cap = 1700;
  if (sp > cap) { bead.vx *= cap / sp; bead.vy *= cap / sp; }
  bead.mode = 'free'; bead.rest = 0; el.body.classList.remove('is-grabbing'); pmx = null;
};
addEventListener('pointerup', release);
addEventListener('pointercancel', release);
addEventListener('blur', release);
document.addEventListener('selectstart', e => { if (digging || levelling || bead.mode === 'drag') e.preventDefault(); });
document.addEventListener('contextmenu', e => { if (sand && isSand(e.target)) e.preventDefault(); });   // on sand the right button is a tool
document.addEventListener('mouseleave', () => { pmx = null; S.ptr = false; });
addEventListener('scroll', () => { pmx = null; S.lastAct = performance.now(); }, { passive: true });
['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => addEventListener(ev, () => { S.lastAct = performance.now(); }, { passive: true }));   // the sand moved under the finger: start a new line

/* ═══════════════ Bernd ═══════════════
   The marble has a name and a small window to talk through. There is no language model behind it: it knows a handful of
   words and nine shapes, it can write in capitals, and it says so. What it draws, it draws with the same little network that
   steers it everywhere else. */
(function bernd() {
  const root = $('.bernd'); if (!root || !sand) return;
  const tab = $('.bernd__tab', root), panel = $('.bernd__panel', root), log = $('.bernd__log', root), form = $('.bernd__form', root), input = $('input', form);
  const say = (who, text) => { const p = document.createElement('p'); p.className = 'bernd__msg is-' + who; p.textContent = text; log.appendChild(p); log.scrollTop = log.scrollHeight; };
  const pick = a => a[Math.floor(Math.random() * a.length)];
  let greeted = false;
  tab.addEventListener('click', () => {
    const open = panel.hidden; panel.hidden = !open; tab.setAttribute('aria-expanded', String(open));
    if (!open) return;
    if (!greeted) {
      greeted = true;
      say('m', T('Das ist Bernd, die Bernsteinkugel. Er ist hier der KI-Praktikant: ein kleines neuronales Netz, das das Rollen noch lernt.', 'This is Bernd, the amber marble. He is the AI intern here: a small neural network that is still learning to roll.'));
      say('m', T('Wenn er Mist baut, bitte ich um Nachsicht. Sie können ihn bitten, etwas in den Sand zu malen. Vielleicht kann er es ja schon.', 'If he messes up, please bear with him. You can ask him to draw something in the sand. Maybe he can do it already.'));
      say('b', T(`${FLY.visits > 1 ? `Moin, da sind Sie ja wieder. Besuch Nummer ${FLY.visits}, wenn ich richtig mitgezählt habe` : 'Moin'}. Ich lenke wie eine Fruchtfliege und lerne auf diesem Gerät aus jedem Anstoßen${FLY.lessons ? ` (bisher ${FLY.lessons}-mal)` : ''}. Um meine Kreise ziehe ich Muster, jedes Mal ein anderes. Malen kann ich bisher: Herz, Stern, Blume, Sonne, Spirale, Welle, Kreis, Haus, Fisch, Boot. Schreiben auch, in Großbuchstaben: „schreib …“. Viele Wörter verstehe ich noch nicht.`,
        `${FLY.visits > 1 ? `Hello again. Visit number ${FLY.visits}, if I have counted right` : 'Hello'}. I steer like a fruit fly and learn on this device from every bump${FLY.lessons ? ` (${FLY.lessons} so far)` : ''}. Round my circles I draw ornaments, a different one each time. So far I can draw: heart, star, flower, sun, spiral, wave, circle, house, fish, boat. I can write, too, in capitals: “write …”. Many words I do not understand yet.`));
    }
    input.focus({ preventScroll: true });
  });
  const KNOWN = [[/herz|heart/, 'heart'], [/stern|star/, 'star'], [/blume|blüte|bluete|flower|blossom/, 'flower'], [/sonne|sun/, 'sun'], [/spiral|schneck|snail/, 'spiral'], [/welle|wave/, 'wave'], [/kreis|ring|circle/, 'circle'], [/haus|house|home/, 'house'], [/fisch|fish/, 'fish'], [/boot|schiff|segel|katamaran|boat|ship|sail|catamaran/, 'boat']];
  form.addEventListener('submit', e => { e.preventDefault(); const q = input.value.trim(); if (!q) return; input.value = ''; say('u', q); setTimeout(() => answer(q.toLowerCase()), 420); });
  function answer(q) {
    if (RM) return say('b', T('Auf diesem Gerät ist „Bewegung reduzieren“ eingestellt. Dann halte ich still.', 'This device is set to reduce motion, so I keep still.'));
    if (IDLE.task || bead.mode === 'gowrite' || bead.mode === 'write') return say('b', T('Moment, ich bin noch dran.', 'One moment, I am still at it.'));
    if (!bead.init || bead.mode === 'drag' || bead.mode === 'free') return say('b', T('Gerade nicht. Gleich wieder.', 'Not right now. In a moment.'));
    let path = null, extra = '';
    // Rude words, and the signs and slogans of the far right, it will not write or draw: it writes its refusal instead.
    const flat = q.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
    if (/fick|fuck|arsch|schwanz|penis|pimmel|titt|hure|nutte|fotze|muschi|scheis|kack|wichs|porn|sex|nackt|nude|bitch|slut|cunt|cock|dick|anal|anus|kotz|piss|nazi|hitler|heil|sieg|hakenkreuz|swastika|rune|kkk|1488|juden|neger|nigg|kanak|schwuchtel|spast|hass|kill/.test(flat) || /(^|\s)(ss|sa|hh|ns|88|18)(\s|$)/.test(q)) {
      path = writing(pick(T(['NEIN', 'NÖ', 'LASS DAS', 'LIEB SEIN'], ['NO', 'NOPE', 'NOT NICE', 'BE NICE'])));
      if (!path) return say('b', T('Nein.', 'No.'));
      return go(path, 'Nein.', null);
    }
    const w = q.match(/^(?:schreib\w*|sag\w*|write|say)\s+(.+)$/);
    if (w) {
      const want = w[1].slice(0, 22).toUpperCase().replace(/ß/g, 'SS'), can = [...want].filter(ch => PEN[ch]).join('').trim();
      if (!can.replace(/[ ?!.,-]/g, '')) return say('b', T('Das kann ich nicht schreiben. Ich kann nur Buchstaben.', 'I cannot write that. I only know letters.'));
      if (can.length < want.trim().length) extra = T(' Zahlen und Sonderzeichen lasse ich weg.', ' I leave out numbers and symbols.');
      path = writing(can);
    } else {
      const k = KNOWN.find(([re]) => re.test(q));
      if (!k) {
        // What it has not learnt it does not pretend to draw: it writes that it cannot, or draws something it can.
        const names = T({ heart: 'ein Herz', star: 'einen Stern', flower: 'eine Blume', sun: 'eine Sonne', spiral: 'eine Spirale', wave: 'eine Welle', fish: 'einen Fisch', house: 'ein Haus' }, { heart: 'a heart', star: 'a star', flower: 'a flower', sun: 'a sun', spiral: 'a spiral', wave: 'a wave', fish: 'a fish', house: 'a house' });
        const other = pick(Object.keys(names)), instead = Math.random() < .45;
        path = instead ? drawing(other) : writing(pick(T(['NÖ', 'NEIN', 'NOCH NICHT', 'KANN ICH NICHT'], ['NOPE', 'NO', 'NOT YET', 'CANNOT'])));
        if (!path) return say('b', T('Das habe ich noch nicht gelernt.', 'I have not learnt that yet.'));
        return go(path, instead ? T('Das habe ich noch nicht gelernt. Ich male stattdessen ' + names[other] + '.', 'I have not learnt that yet. I will draw ' + names[other] + ' instead.') : T('Das habe ich noch nicht gelernt. Bisher kann ich: Herz, Stern, Blume, Sonne, Spirale, Welle, Kreis, Haus, Fisch, Boot. Oder „schreib …“.', 'I have not learnt that yet. So far I can draw: heart, star, flower, sun, spiral, wave, circle, house, fish, boat. Or “write …”.'), null);
      }
      path = drawing(k[1]);
    }
    if (!path) return say('b', T('Hier ist kein Platz im Sand. Scrollen Sie ein Stück, dann versuche ich es wieder.', 'There is no room in the sand here. Scroll a little and I will try again.'));
    go(path, T('Ich versuche es.', 'I will try.') + extra, pick(T(['Fertig. Na ja.', 'So ungefähr.', 'Besser kann ich es noch nicht.'], ['Done. Sort of.', 'Roughly like that.', 'That is the best I can do so far.'])));
  }
  function go(path, first, after) {
    sand.forget(); IDLE.wake = 1.4;                              // what it drew before may go
    if (bead.mode === 'ring' && bead.site !== 6) bead.h = orb.a;
    IDLE.path = path; IDLE.task = () => { if (after) say('b', after); };
    bead.out = false; bead.ell = null; bead.mode = 'gowrite';
    say('b', first);
  }
})();

/* ═══════════════ Reveals and anchors ═══════════════ */
const io = new IntersectionObserver(entries => {
  entries.forEach(en => { if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); } });
}, { threshold: .12, rootMargin: '0px 0px -6% 0px' });
$$('[data-reveal]').forEach(e => { if (!e.closest('.hero')) io.observe(e); });

let glide = 0;
const stopGlide = () => { glide++; };
['wheel', 'touchstart', 'keydown'].forEach(t => addEventListener(t, stopGlide, { passive: true }));
$$('a[href^="#"]').forEach(a => a.addEventListener('click', e => {
  const id = a.getAttribute('href'), t = $(id); if (!t) return;
  e.preventDefault();
  const from = scrollY, to = Math.min(t.getBoundingClientRect().top + scrollY, document.documentElement.scrollHeight - innerHeight);
  const done = () => { history.replaceState(null, '', id); if (t.hasAttribute('tabindex')) t.focus({ preventScroll: true }); };
  if (RM) { scrollTo(0, to); done(); return; }
  const dur = clamp(Math.abs(to - from) / 3, 700, 1800), t0 = performance.now(), mine = ++glide;
  const go = now => {
    if (mine !== glide) return;
    const k = clamp((now - t0) / dur); scrollTo(0, lerp(from, to, easeIO(k)));
    if (k < 1) requestAnimationFrame(go); else done();
  };
  requestAnimationFrame(go);
}));

/* ═══════════════ Boot ═══════════════ */
let rz, lastW = innerWidth, lastH = innerHeight;
// the page can grow without the window changing (a list entry opens): plates and circles have to move with it
{ let h0 = 0, tm = 0; new ResizeObserver(() => { clearTimeout(tm); tm = setTimeout(() => { const h = document.documentElement.scrollHeight; if (S.ready && Math.abs(h - h0) > 3) { h0 = h; measure(); } }, 140); }).observe(document.body); }
addEventListener('resize', () => {
  if (!FINE && innerWidth === lastW && Math.abs(innerHeight - lastH) < 140) return;   // mobile URL bar
  clearTimeout(rz);
  rz = setTimeout(() => {
    lastW = innerWidth; lastH = innerHeight;
    [sand, spray].forEach(m => m && m.resize());
    measure();
  }, 120);
});

(function boot() {
  const loader = $('.loader');
  let fontsReady = false;
  Promise.race([document.fonts ? document.fonts.ready : Promise.resolve(), new Promise(r => setTimeout(r, 1800))]).then(() => { fontsReady = true; });
  const t0 = performance.now();
  const tick = now => {
    const shown = Math.min(fontsReady ? 1 : .86, easeIO(clamp((now - t0) / 650)));
    loader.style.setProperty('--p', shown.toFixed(3));
    if (shown < .999) return requestAnimationFrame(tick);
    measure();
    loader.classList.add('is-done'); el.body.classList.remove('is-loading'); S.ready = true; S.readyAt = S.t;
    WAVE.next = S.t + 7;   // the first wave waits until the page is open
    $$('.hero [data-reveal]').forEach(e => e.classList.add('is-in'));
    setTimeout(() => { loader.classList.add('is-gone'); measure(); }, 1250);
  };
  history.scrollRestoration = 'manual';
  measure();
  requestAnimationFrame(tick);
  requestAnimationFrame(frame);
  addEventListener('load', measure);
})();

})();
