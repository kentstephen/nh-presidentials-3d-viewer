// Just enough GRIB2 to read NOAA's radar mosaic and wind analysis in the browser.
const text = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); });
const bytes = async (u, from, to) => { const r = await fetch(u, from === undefined ? {} : { headers: { Range: `bytes=${from}-${to}` } }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return new Uint8Array(await r.arrayBuffer()); };
const day = (t) => new Date(t).toISOString().slice(0, 10).replaceAll("-", ""), hms = (t) => new Date(t).toISOString().slice(11, 19).replaceAll(":", "");
const signed = (v, o) => { const x = v.getUint16(o); return x & 0x8000 ? -(x & 0x7fff) : x; };
const stamp = (d, h) => Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${h.slice(0, 2)}:${h.slice(2, 4)}:00Z`);

function sections(b) { // offsets of each section; the data section may run past what was read
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), at = {};
  for (let p = 16; p + 5 <= b.length;) { const n = v.getUint32(p), s = b[p + 4]; if (s < 1 || s > 7) break; at[s] = p; p += n; }
  const p = at[5];
  return { v, at, R: v.getFloat32(p + 11), E: 2 ** signed(v, p + 15), D: 10 ** -signed(v, p + 17), bits: b[p + 19], template: v.getUint16(p + 9) };
}

// ---- radar: MRMS, one cell each 0.01 degree, every 2 minutes ----
export const RADAR = { north: 45.6, south: 43.3, west: -73, east: -69.6, step: .01, w: 340, h: 230 };
const MRMS = "https://noaa-mrms-pds.s3.amazonaws.com/";
async function mosaic(name, t) {
  const from = t - 25 * 6e4, pre = `CONUS/${name}/${day(t)}/`, start = day(from) === day(t) ? `${pre}MRMS_${name}_${day(t)}-${hms(from)}` : pre;
  const until = `${day(t)}-${hms(t)}`, keys = [...(await text(`${MRMS}?list-type=2&prefix=${pre}&start-after=${start}`)).matchAll(/<Key>([^<]+)</g)].map((m) => m[1]).filter((k) => k.match(/(\d{8}-\d{6})\.grib2/)[1] <= until);
  if (!keys.length) throw new Error(`no ${name} for that time`);
  const key = keys.at(-1), [, d, h] = key.match(/(\d{8})-(\d{6})\.grib2/);
  const zipped = await fetch(MRMS + key); if (!zipped.ok) throw new Error(`HTTP ${zipped.status}`);
  const b = new Uint8Array(await new Response(zipped.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()), g = sections(b);
  if (g.template !== 41) throw new Error(`radar packing ${g.template}`);
  const y0 = Math.round((54.995 - RADAR.north + .005) / .01), x0 = Math.round((RADAR.west + .005 + 129.995) / .01);
  const px = await png(b.subarray(g.at[7] + 5), y0 + RADAR.h), out = new Float32Array(RADAR.w * RADAR.h), two = px.depth === 16;
  for (let j = 0; j < RADAR.h; j++) for (let i = 0; i < RADAR.w; i++) { const o = (y0 + j) * px.w + x0 + i; out[j * RADAR.w + i] = (g.R + (two ? px.data[o * 2] << 8 | px.data[o * 2 + 1] : px.data[o]) * g.E) * g.D; }
  return { out, time: stamp(d, h) };
}
// Gray PNG, only as many rows as asked for
async function png(b, rows) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), w = v.getUint32(16), depth = b[24], parts = [];
  for (let p = 8; p < b.length;) { const n = v.getUint32(p), k = String.fromCharCode(...b.subarray(p + 4, p + 8)); if (k === "IDAT") parts.push(b.subarray(p + 8, p + 8 + n)); if (k === "IEND") break; p += n + 12; }
  const bp = depth / 8, line = w * bp, need = rows * (line + 1), raw = new Uint8Array(need), rd = new Blob(parts).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  for (let got = 0; got < need;) { const { done, value } = await rd.read(); if (done) throw new Error("the radar image is cut short"); raw.set(value.subarray(0, need - got), got); got += value.length; }
  rd.cancel().catch(() => {});
  const data = new Uint8Array(rows * line);
  for (let j = 0; j < rows; j++) {
    const f = raw[j * (line + 1)], s = j * (line + 1) + 1, o = j * line;
    for (let i = 0; i < line; i++) {
      const a = i >= bp ? data[o + i - bp] : 0, u = j ? data[o + i - line] : 0, c = i >= bp && j ? data[o + i - line - bp] : 0; let q = 0;
      if (f === 1) q = a; else if (f === 2) q = u; else if (f === 3) q = a + u >> 1; else if (f === 4) { const e = a + u - c, x = Math.abs(e - a), y = Math.abs(e - u), z = Math.abs(e - c); q = x <= y && x <= z ? a : y <= z ? u : c; }
      data[o + i] = raw[s + i] + q;
    }
  }
  return { w, depth, data };
}
export async function radar(t) {
  const [rate, kind, sees] = await Promise.all([mosaic("PrecipRate_00.00", t), mosaic("PrecipFlag_00.00", t), mosaic("RadarQualityIndex_00.00", t)]);
  return { time: rate.time, rate: rate.out, kind: kind.out, sees: sees.out }; // mm an hour; 3 is snow; 0 to 1
}

// ---- wind: RTMA Rapid Update, 2.5 km, every 15 minutes ----
const RTMA = "https://noaa-rtma-pds.s3.amazonaws.com/", RAD = Math.PI / 180;
const CONE = Math.sin(25 * RAD), SPHERE = 6371200, F = Math.cos(25 * RAD) * Math.tan(Math.PI / 4 + 12.5 * RAD) ** CONE / CONE;
const lambert = (lat, lon) => { const r = SPHERE * F / Math.tan(Math.PI / 4 + lat * RAD / 2) ** CONE, a = CONE * (lon + 95) * RAD; return [r * Math.sin(a), -r * Math.cos(a)]; };
export async function windGrid(t) {
  let keys = [];
  for (const at of [t, t - 36e5, t - 72e5]) { // files are listed by the hour
    const xml = await text(`${RTMA}?list-type=2&prefix=rtma2p5_ru.${day(at)}/rtma2p5_ru.t${hms(at).slice(0, 2)}`);
    keys = [...xml.matchAll(/<Key>([^<]+2dvaranl_ndfd\.grb2)</g)].map((m) => m[1]).filter((k) => { const [, d, h] = k.match(/ru\.(\d{8})\/.*t(\d{4})z/); return stamp(d, h) <= t; });
    if (keys.length) break;
  }
  if (!keys.length) throw new Error("no wind analysis for that time");
  const key = keys.at(-1), [, d, h] = key.match(/ru\.(\d{8})\/.*t(\d{4})z/), idx = (await text(RTMA + key + ".idx")).split("\n");
  const start = (name) => +idx.find((l) => l.includes(name)).split(":")[1];
  const corner = [], read = async (off) => {
    const s = sections(await bytes(RTMA + key, off, off + 1023)), g = s.at[3], v = s.v, W = v.getUint32(g + 30), H = v.getUint32(g + 34), dx = v.getUint32(g + 55) / 1000;
    if (s.template !== 0 || v.getUint8(g + 64) !== 64) throw new Error(`wind packing ${s.template}`);
    const [X, Y] = lambert(v.getInt32(g + 38) / 1e6, v.getUint32(g + 42) / 1e6 - 360), ends = [[RADAR.south, RADAR.west], [RADAR.south, RADAR.east], [RADAR.north, RADAR.west], [RADAR.north, RADAR.east]].map(([a, o]) => lambert(a, o)).map(([x, y]) => [(x - X) / dx, (y - Y) / dx]);
    const i0 = Math.max(Math.floor(Math.min(...ends.map((e) => e[0]))) - 1, 0), i1 = Math.min(Math.ceil(Math.max(...ends.map((e) => e[0]))) + 1, W - 1), j0 = Math.floor(Math.min(...ends.map((e) => e[1]))) - 1, j1 = Math.min(Math.ceil(Math.max(...ends.map((e) => e[1]))) + 1, H - 1);
    const first = (j0 * W + i0) * s.bits, last = (j1 * W + i1 + 1) * s.bits, data = off + s.at[7] + 5, b = await bytes(RTMA + key, data + (first >> 3), data + (last >> 3) + 3);
    const w = i1 - i0 + 1, n = j1 - j0 + 1, out = new Float32Array(w * n), base = Math.floor(first / 8) * 8;
    for (let j = 0; j < n; j++) for (let i = 0; i < w; i++) {
      const p = ((j0 + j) * W + i0 + i) * s.bits - base, o = Math.floor(p / 8), word = (b[o] * 2 ** 24 + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]);
      out[j * w + i] = (s.R + (Math.floor(word / 2 ** (32 - (p & 7) - s.bits)) % 2 ** s.bits) * s.E) * s.D;
    }
    corner.splice(0, 9, X + i0 * dx, Y + j0 * dx, dx, w, n);
    return out;
  };
  const u = await read(start(":UGRD:10 m")), v = await read(start(":VGRD:10 m")), [X, Y, dx, w, n] = corner;
  return { time: stamp(d, h), at(lat, lon) { // meters a second, toward the east and the north
    const [x, y] = lambert(lat, lon), p = Math.min(Math.max((x - X) / dx, 0), w - 1.001), q = Math.min(Math.max((y - Y) / dx, 0), n - 1.001), i = p | 0, j = q | 0, a = p - i, b = q - j, o = j * w + i;
    const mix = (g) => (g[o] * (1 - a) + g[o + 1] * a) * (1 - b) + (g[o + w] * (1 - a) + g[o + w + 1] * a) * b, e = mix(u), f = mix(v), r = CONE * (lon + 95) * RAD; // the grid leans here
    return [e * Math.cos(r) + f * Math.sin(r), f * Math.cos(r) - e * Math.sin(r)];
  } };
}
