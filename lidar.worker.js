// Reads and unpacks lidar tiles off the main thread, then turns returns into boulders, foliage and tree trunks.
import { createLazPerf } from "https://esm.sh/laz-perf@0.0.6";

const S3 = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/";
// The 2016 survey first. The 2015 one fills in to the west, where the first has no data.
const SURVEYS = ["NH_Umbagog_2016", "USGS_LPC_CT_River_Lot6_Winnipesaulee_2015_LAS_2017"].map((name) => ({ url: S3 + name }));
let lp, live = 0;

async function get(url, as) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r[as](); }
    catch (e) { if (i >= 3) throw e; await new Promise((ok) => setTimeout(ok, 500 * 2 ** i)); }
  }
}
const open = (s) => s.ready ||= Promise.all([get(`${s.url}/ept.json`, "json"), get(`${s.url}/ept-hierarchy/0-0-0-0.json`, "json")]).then(([e, h]) => { s.bounds = e.bounds; s.hier = h; s.flat = new Set(Object.keys(h).filter((k) => k.startsWith("8-")).map((k) => k.split("-").slice(1, 3).join())); }).catch((e) => { s.ready = null; throw e; });

// Tiles of one survey touching a box, down to a depth
async function tiles(s, [x0, y0, x1, y1], deepest, id, core) {
  await open(s);
  const { bounds: b, hier } = s, out = [], main = SURVEYS[0];
  if (s !== main) await open(main);
  // Is this tile well inside the first survey? Then its returns would only repeat what is there.
  const repeats = (x, y, w) => {
    if (s === main || w > 1200) return false;
    const m = main.bounds, c = (m[3] - m[0]) / 256, i = Math.floor((x + w / 2 - m[0]) / c), j = Math.floor((y + w / 2 - m[1]) / c);
    for (let a = -1; a <= 1; a++) for (let e = -1; e <= 1; e++) if (!main.flat.has(`${i + a},${j + e}`)) return false;
    return true;
  };
  let level = ["0-0-0-0"];
  while (level.length) {
    const next = [], here = [];
    for (const k of level) {
      const [d, x, y] = k.split("-").map(Number), w = (b[3] - b[0]) / 2 ** d, nx = b[0] + x * w, ny = b[1] + y * w;
      if (hier[k] !== undefined && d <= deepest && nx < x1 && nx + w > x0 && ny < y1 && ny + w > y0 && !repeats(nx, ny, w)
        && (d < 11 || !core || (nx < core[2] && nx + w > core[0] && ny < core[3] && ny + w > core[1]))) here.push(k); // the densest returns only near the person
    }
    await Promise.all(here.filter((k) => hier[k] === -1).map(async (k) => Object.assign(hier, await get(`${s.url}/ept-hierarchy/${k}.json`, "json"))));
    if (live !== id) return [];
    for (const k of here) {
      if (hier[k] > 0) out.push(`${s.url}/ept-data/${k}.laz`);
      const [d, x, y, z] = k.split("-").map(Number);
      for (let i = 0; i < 8; i++) next.push([d + 1, 2 * x + (i & 1), 2 * y + (i >> 1 & 1), 2 * z + (i >> 2)].join("-"));
    }
    level = next;
  }
  return out;
}

onmessage = async ({ data: q }) => {
  live = q.id; // a newer request replaces this one
  if (q.fine) { const r = INNER / q.K, x = (q.box[0] + q.box[2]) / 2, y = (q.box[1] + q.box[3]) / 2; q.core = [x - r, y - r, x + r, y + r]; }
  try {
    const wasm = lp ||= createLazPerf({ locateFile: () => "https://cdn.jsdelivr.net/npm/laz-perf@0.0.6/lib/web/laz-perf.wasm" });
    const todo = (await Promise.all(SURVEYS.map((s, i) => tiles(s, q.box, q.fine ? q.deepest - i : q.deepest, q.id, q.core)))).flat();
    const las = await wasm, parts = [], total = todo.length;
    let done = 0, failed = 0;
    await Promise.all(Array.from({ length: 12 }, async () => {
      for (let u; live === q.id && (u = todo.pop()); ) {
        try { parts.push(decode(las, new Uint8Array(await get(u, "arrayBuffer")), q)); }
        catch (e) { failed++; console.error("lidar tile", u, e); }
        if (live === q.id) postMessage({ id: q.id, done: ++done, total });
      }
    }));
    if (live !== q.id) return;
    const out = build(parts, q);
    postMessage({ id: q.id, end: true, total, failed, ...out }, [...out.chunks.flatMap((c) => [c.pos.buffer, c.aux.buffer, c.nrm.buffer]), out.low.buffer, out.huts.buffer, out.trees.buffer]);
  } catch (e) { postMessage({ id: q.id, error: e.message }); }
};

function decode(lp, file, { box, CX, CY, K }) {
  const v = new DataView(file.buffer), f = (o) => v.getFloat64(o, true);
  const sx = f(131), sy = f(139), sz = f(147), ox = f(155), oy = f(163), oz = f(171);
  const fp = lp._malloc(file.length), las = new lp.LASZip();
  let pp = 0;
  try {
    lp.HEAPU8.set(file, fp);
    las.open(fp, file.length);
    const n = las.getCount(), six = las.getPointFormat() >= 6, out = new Float32Array(n * 3);
    pp = lp._malloc(las.getPointLength());
    let c = 0;
    for (let i = 0; i < n; i++) {
      las.getPoint(pp);
      const h = lp.HEAPU8, i32 = (o) => h[o] | h[o + 1] << 8 | h[o + 2] << 16 | h[o + 3] << 24;
      const kind = six ? h[pp + 16] : h[pp + 15] & 31;
      if (kind === 7 || kind === 18 || kind === 2) continue; // noise, and bare ground, which comes from the elevation model
      const x = i32(pp) * sx + ox, y = i32(pp + 4) * sy + oy;
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
      out[c++] = (x - CX) * K; out[c++] = (y - CY) * K; out[c++] = i32(pp + 8) * sz + oz;
    }
    return out.slice(0, c);
  } finally { if (pp) lp._free(pp); lp._free(fp); las.delete(); }
}

// q.mask, a meter a cell: 1 lake, 2 on a trail, 4 in a building, 8 beside one
const LAKE = 1, TRAIL = 2, HUT = 4, BY = 8, INNER = 230, TREELINE = 1560;
// base: the coarse ground the outer ring is drawn on. Its tufts stand on that, not at their own height, or they would float.
function build(parts, { grid, mask, half, cx, cn, fine, base }) {
  const { z, n, step } = grid, cell = fine ? 1 : base ? 12 : 4, W = Math.ceil(2 * half / cell) + 1, top = new Float32Array(W * W), low = new Float32Array(fine ? n * n : 0), huts = [];
  const above = (x, m, t) => { // height over the ground
    const u = Math.min(Math.max((x - cx + grid.half) / step, 0), n - 1.001), v = Math.min(Math.max((grid.half - m + cn) / step, 0), n - 1.001), i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * n + i;
    return t - (z[o] * (1 - a) * (1 - b) + z[o + 1] * a * (1 - b) + z[o + n] * (1 - a) * b + z[o + n + 1] * a * b);
  };
  const floor = (x, m) => {
    const u = Math.min(Math.max((x - base.cx + base.half) / base.step, 0), base.n - 1.001), v = Math.min(Math.max((base.half - m + base.cn) / base.step, 0), base.n - 1.001), i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * base.n + i, q = base.z;
    return q[o] * (1 - a) * (1 - b) + q[o + 1] * a * (1 - b) + q[o + base.n] * (1 - a) * b + q[o + base.n + 1] * a * b;
  };
  const tilt = (x, m) => Math.hypot(above(x + step, m, 0) - above(x - step, m, 0), above(x, m + step, 0) - above(x, m - step, 0)) / (2 * step);
  const at = (x, m) => Math.min(Math.max(Math.round((half - m + cn) / cell), 0), W - 1) * W + Math.min(Math.max(Math.round((x - cx + half) / cell), 0), W - 1);
  const on = (x, m) => mask ? mask[Math.round(grid.half - m + cn) * n + Math.round(x - cx + grid.half)] : 0;
  for (const p of parts) for (let i = 0; i < p.length; i += 3) {
    const x = p[i], m = p[i + 1], h = above(x, m, p[i + 2]), k = on(x, m);
    if (k & (HUT | BY)) huts.push(x, m, p[i + 2]);
    if (h < .25 || h > 42 || k & (LAKE | HUT)) continue;
    const o = at(x, m);
    top[o] = Math.max(top[o], h);
    if (fine && h < .7) { const g = Math.round(grid.half - m + cn) * n + Math.round(x - cx + grid.half); low[g] = Math.max(low[g], h); }
  }
  // A smooth canopy surface gives each tuft a side that faces the light
  const crown = blur(blur(top, W), W), slope = (o, d) => (crown[Math.min(o + d, W * W - 1)] - crown[Math.max(o - d, 0)]) / (2 * cell);
  if (fine) for (let o = 0; o < low.length; o++) if (low[o] && top[Math.min(o, top.length - 1)] > 1.2 && W === n) low[o] = 0; // brush, not a boulder

  // Thin to one return per small box: finer where the person can walk before new ground loads
  const seen = [.38, .6, 1.15].map((s) => ({ s, w: Math.ceil(2 * half / s) + 1, bits: null })), gap = base ? 10 : 3.4, far = { s: gap, w: Math.ceil(2 * half / gap) + 1, bits: null };
  const first = (g, x, m, h) => {
    g.bits ||= new Uint32Array(Math.ceil(g.w * g.w * Math.ceil(43 / g.s) / 32));
    const b = (Math.floor(h / g.s) * g.w + Math.floor((m - cn + half) / g.s)) * g.w + Math.floor((x - cx + half) / g.s);
    if (g.bits[b >>> 5] >>> (b & 31) & 1) return false;
    g.bits[b >>> 5] |= 1 << (b & 31); return true;
  };
  const SIDE = fine ? 4 : 8, pos = Array.from({ length: SIDE * SIDE }, () => []), aux = pos.map(() => []);
  const put = (x, m, t, size, shade, hard, o, tall) => {
    const c = Math.min(Math.floor((m - cn + half) / (2 * half) * SIDE), SIDE - 1) * SIDE + Math.min(Math.floor((x - cx + half) / (2 * half) * SIDE), SIDE - 1);
    if (!pos[c]) return;
    pos[c].push(x, t, -m); aux[c].push(size / 6 * 255, shade * 255, Math.random() * 255, hard ? 255 : Math.min(tall * 6, 250), o); // 255 is something built
  };
  for (const p of parts) for (let i = 0; i < p.length; i += 3) {
    const x = p[i], m = p[i + 1], t = p[i + 2], h = above(x, m, t), k = on(x, m);
    if (h < (fine ? .6 : 1.2) || h > 42 || k & (LAKE | HUT) || (k & TRAIL && h < 2.5)) continue;
    // Nothing grows this tall up there: masts, tanks and rails
    if (k & BY) continue; // eaves and walls, already drawn with the building
    const hard = t - h > TREELINE && h > 2.6 ? 1 : 0, inner = Math.max(Math.abs(x - cx), Math.abs(m - cn)) < INNER;
    const g = !fine ? far : hard ? seen[0] : !inner ? seen[2] : h < 3 ? seen[0] : seen[1];
    const o = at(x, m);
    // The wide sets are measured from coarser ground, which is off by more than a shrub on steep slopes
    if (!fine && h < 1.4 + tilt(x, m) * step / 2 || base && hard) continue;
    if (!first(g, x, m, h)) continue;
    const depth = Math.max(top[o], crown[o], h) - h, shade = Math.max(.22, Math.exp(-depth * (h > 4 ? .2 : .45)));
    if (hard) { put(x, m, t, .28, 1, 1, o, h); continue; }
    if (!fine) { put(x, m, base ? floor(x, m) + h : t - .4, Math.min(1.5 + h * .42, 4.8), shade, 0, o, h); continue; }
    const size = !inner ? 1.75 : h < 3 ? .62 : 1.05;
    put(x, m, t - size * .2, size, shade, 0, o, h);
    if (h < 3.5) for (let c = 1; c < 3; c++) { // the laser rarely reaches the skirts of a shrub: fill down toward the ground
      const f = 1 - c * .33;
      put(x + (Math.random() - .5) * .7, m + (Math.random() - .5) * .7, t - h * (1 - f), size * 1.05, shade * (.45 + .4 * f), 0, o, h * f);
    }
  }
  const chunks = pos.map((p, c) => {
    const N = p.length / 3, xyz = new Float32Array(N * 3), order = Uint32Array.from({ length: N }, (_, i) => i), a = new Uint8Array(N * 4), r = new Int8Array(N * 4), s = aux[c];
    for (let i = N - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0, t = order[i]; order[i] = order[j]; order[j] = t; } // so any first part of them is an even sample
    for (let i = 0; i < N; i++) {
      const from = order[i], o = s[from * 5 + 4], gx = -slope(o, 1) + (Math.random() - .5) * .9, gz = -slope(o, W) + (Math.random() - .5) * .9, l = 127 / Math.hypot(gx, .8, gz);
      for (let j = 0; j < 4; j++) a[i * 4 + j] = Math.min(s[from * 5 + j], 255);
      for (let j = 0; j < 3; j++) xyz[i * 3 + j] = p[from * 3 + j];
      r[i * 4] = gx * l; r[i * 4 + 1] = .8 * l; r[i * 4 + 2] = gz * l;
    }
    return { pos: xyz, aux: a, nrm: r };
  }).filter((c) => c.pos.length);
  // Trees stand at the tops of the canopy
  const trees = [];
  if (fine) for (let j = 2; j < W - 2; j++) for (let i = 2; i < W - 2; i++) {
    const o = j * W + i, h = crown[o], x = cx + i - half, m = cn + half - j;
    if (h < 3.5 || Math.max(Math.abs(x - cx), Math.abs(m - cn)) > INNER || on(x, m) || z[Math.round(grid.half - m + cn) * n + Math.round(x - cx + grid.half)] > TREELINE) continue;
    let peak = true;
    for (let a = -2; a <= 2 && peak; a++) for (let b = -2; b <= 2; b++) if (crown[o + a * W + b] > h) { peak = false; break; }
    if (peak) trees.push(x + (Math.random() - .5) * .6, m + (Math.random() - .5) * .6, Math.max(top[o], h));
  }
  return { chunks, low, huts: new Float32Array(huts), trees: new Float32Array(trees) };
}
function blur(a, W) {
  const b = new Float32Array(a.length);
  for (let j = 1; j < W - 1; j++) for (let i = 1; i < W - 1; i++) { const o = j * W + i; b[o] = (a[o] * 2 + a[o - 1] + a[o + 1] + a[o - W] + a[o + W]) / 6; }
  return b;
}
