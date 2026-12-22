// Reads and unpacks lidar tiles off the main thread, so walking stays smooth while detail loads.
import { createLazPerf } from "https://esm.sh/laz-perf@0.0.6";

const EPT = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/NH_Umbagog_2016";
let hier, bounds, lp, live = 0;

async function get(url, as) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r[as](); }
    catch (e) { if (i >= 3) throw e; await new Promise((ok) => setTimeout(ok, 500 * 2 ** i)); }
  }
}

onmessage = async ({ data: q }) => {
  live = q.id; // a newer request replaces this one
  try {
    bounds ||= (await get(`${EPT}/ept.json`, "json")).bounds;
    hier ||= await get(`${EPT}/ept-hierarchy/0-0-0-0.json`, "json");
    lp ||= await createLazPerf({ locateFile: () => "https://cdn.jsdelivr.net/npm/laz-perf@0.0.6/lib/web/laz-perf.wasm" });
    const [x0, y0, x1, y1] = q.box, todo = [], stack = ["0-0-0-0"];
    while (stack.length) {
      const k = stack.pop();
      if (hier[k] === undefined) continue;
      const [d, x, y, z] = k.split("-").map(Number), s = (bounds[3] - bounds[0]) / 2 ** d;
      const nx = bounds[0] + x * s, ny = bounds[1] + y * s;
      if (nx > x1 || nx + s < x0 || ny > y1 || ny + s < y0) continue;
      if (hier[k] === -1) Object.assign(hier, await get(`${EPT}/ept-hierarchy/${k}.json`, "json"));
      if (live !== q.id) return;
      if (hier[k] > 0) todo.push(k);
      for (let i = 0; i < 8; i++) stack.push([d + 1, 2 * x + (i & 1), 2 * y + (i >> 1 & 1), 2 * z + (i >> 2)].join("-"));
    }
    let done = 0, failed = 0;
    const total = todo.length;
    await Promise.all(Array.from({ length: 10 }, async () => {
      for (let k; (k = todo.pop()) && live === q.id; ) {
        let pts = null;
        try { pts = decode(new Uint8Array(await get(`${EPT}/ept-data/${k}.laz`, "arrayBuffer")), q); }
        catch (e) { failed++; console.error("lidar tile", k, e); }
        if (live !== q.id) return;
        done++;
        postMessage({ id: q.id, pts, done, total }, pts ? [pts.buffer] : []);
      }
    }));
    if (live === q.id) postMessage({ id: q.id, end: true, total, failed });
  } catch (e) { postMessage({ id: q.id, error: e.message }); }
};

function decode(file, { box, CX, CY, K }) {
  const v = new DataView(file.buffer), f = (o) => v.getFloat64(o, true);
  const sx = f(131), sy = f(139), sz = f(147), ox = f(155), oy = f(163), oz = f(171);
  const fp = lp._malloc(file.length), las = new lp.LASZip();
  let pp = 0;
  try {
    lp.HEAPU8.set(file, fp);
    las.open(fp, file.length);
    const n = las.getCount(), six = las.getPointFormat() >= 6, out = new Float32Array(n * 4);
    pp = lp._malloc(las.getPointLength());
    let c = 0;
    for (let i = 0; i < n; i++) {
      las.getPoint(pp);
      const h = lp.HEAPU8, i32 = (o) => h[o] | h[o + 1] << 8 | h[o + 2] << 16 | h[o + 3] << 24;
      const x = i32(pp) * sx + ox, y = i32(pp + 4) * sy + oy;
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
      out[c++] = (x - CX) * K; out[c++] = (y - CY) * K; out[c++] = i32(pp + 8) * sz + oz;
      out[c++] = six ? h[pp + 16] : h[pp + 15] & 31;
    }
    return out.slice(0, c);
  } finally { if (pp) lp._free(pp); lp._free(fp); las.delete(); }
}
