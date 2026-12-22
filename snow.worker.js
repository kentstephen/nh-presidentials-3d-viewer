// Where snow really lay, from the newest clear Sentinel-2 pixels: snow is bright in green light and dark in short-wave infrared.
import { fromUrl } from "https://esm.sh/geotiff@2.1.3";

const RAD = Math.PI / 180, SIZE = 800, CLOUDY = new Set([3, 8, 9, 10]);
// Latitude and longitude to UTM meters
function utm(lat, lon, zone) {
  const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), p = e2 / (1 - e2), s = Math.sin(lat * RAD), c = Math.cos(lat * RAD), t = (s / c) ** 2, n = a / Math.sqrt(1 - e2 * s * s), C = p * c * c, A = (lon - (zone * 6 - 183)) * RAD * c, L = lat * RAD;
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * L - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * L) + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * L) - 35 * e2 ** 3 / 3072 * Math.sin(6 * L));
  return [500000 + .9996 * n * (A + (1 - t + C) * A ** 3 / 6 + (5 - 18 * t + t * t + 72 * C - 58 * p) * A ** 5 / 120), .9996 * (M + n * Math.tan(L) * (A * A / 2 + (5 - t + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * t + t * t + 600 * C - 330 * p) * A ** 6 / 720))];
}
// One band as 20 m pixels over a UTM box
async function band(url, box) {
  const tif = await fromUrl(url), full = await tif.getImage(0), [x0, y0, x1, y1] = full.getBoundingBox(); let img = full;
  if (full.getResolution()[0] < 15) img = await tif.getImage(1); // half size copy
  const r = (x1 - x0) / img.getWidth(), W = img.getWidth(), H = img.getHeight(), clamp = (v, m) => Math.min(Math.max(v, 0), m);
  const win = [clamp(Math.floor((box[0] - x0) / r), W), clamp(Math.floor((y1 - box[3]) / r), H), clamp(Math.ceil((box[2] - x0) / r), W), clamp(Math.ceil((y1 - box[1]) / r), H)];
  if (win[2] - win[0] < 2 || win[3] - win[1] < 2) return null;
  const data = await img.readRasters({ window: win, interleave: true }), w = win[2] - win[0], h = win[3] - win[1], ox = x0 + win[0] * r, oy = y1 - win[1] * r;
  return (x, y) => { const i = Math.floor((x - ox) / r), j = Math.floor((oy - y) / r); return i < 0 || j < 0 || i >= w || j >= h ? 0 : data[j * w + i]; };
}
onmessage = async ({ data: q }) => {
  try {
    const { half, cx, cn, CX, CY, K, until } = q, R = 6378137, toLon = (x) => (x / K + CX) / R / RAD, toLat = (n) => (2 * Math.atan(Math.exp((n / K + CY) / R)) - Math.PI / 2) / RAD;
    const body = { collections: ["sentinel-2-c1-l2a"], intersects: { type: "Point", coordinates: [toLon(cx), toLat(cn)] }, datetime: `${new Date(until - 35 * 864e5).toISOString()}/${new Date(until).toISOString()}`, limit: 40, query: { "eo:cloud_cover": { lt: 85 } }, sortby: [{ field: "properties.datetime", direction: "desc" }] };
    const res = await fetch("https://earth-search.aws.element84.com/v1/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const scenes = (await res.json()).features.slice(0, 7), out = new Uint8Array(SIZE * SIZE * 4), dates = [], total = SIZE * SIZE; let known = 0;
    for (const s of scenes) {
      if (known > total * .97) break;
      const zone = +(s.properties["proj:epsg"] ?? s.properties["proj:code"]?.split(":")[1]) % 100, at = (x, n) => utm(toLat(n), toLon(x), zone);
      const c = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => at(cx + a * half, cn + b * half)), box = [Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])), Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1]))];
      const bands = await Promise.all(["green", "swir16", "scl"].map((k) => band(s.assets[k].href, box))).catch((e) => { console.error("snow scene", s.id, e); return [null]; });
      if (bands.includes(null)) continue;
      const [green, swir, kind] = bands, off = s.assets.green["raster:bands"]?.[0]?.offset ?? 0; let used = 0;
      for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) {
        const o = (j * SIZE + i) * 4;
        if (out[o + 1]) continue;
        const [x, y] = at(cx - half + (i + .5) / SIZE * 2 * half, cn + half - (j + .5) / SIZE * 2 * half), k = kind(x, y);
        if (!k) continue;
        const g = Math.max(green(x, y) * 1e-4 + off, 0), w = Math.max(swir(x, y) * 1e-4 + off, 0), nd = (g - w) / Math.max(g + w, .001);
        if (g + w < .025 || (nd < .4 && CLOUDY.has(k))) continue; // too dark to tell, or cloud: ask an older pass. Cloud is never this dark in infrared, so a high index is snow whatever its label.
        out[o] = 255 * Math.min(Math.max((nd - .05) / .5, 0), 1); out[o + 1] = 255; known++; used++;
      }
      if (used > total * .02) dates.push({ day: s.properties.datetime, share: used / total });
    }
    postMessage({ id: q.id, out, size: SIZE, dates, known: known / total }, [out.buffer]);
  } catch (e) { postMessage({ id: q.id, error: e.message }); }
};
