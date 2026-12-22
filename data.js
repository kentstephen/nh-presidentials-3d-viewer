// Live readers. Everything is fetched when the page asks for it; nothing is saved.
import { fromArrayBuffer } from "geotiff";

export const CENTER = { lat: 44.2589, lon: -71.3178 };
const R = 6378137, RAD = Math.PI / 180;
const K = Math.cos(CENTER.lat * RAD); // Web Mercator units to true meters here
const mx = (lon) => lon * RAD * R, my = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2)) * R;
const CX = mx(CENTER.lon), CY = my(CENTER.lat);
// Local frame in meters: x east, n north (the scene uses z = -n)
export const toLocal = (lat, lon) => [(mx(lon) - CX) * K, (my(lat) - CY) * K];

const DEM = "https://nhgeodata.unh.edu/image/rest/services/ImageServices/LiDAR_Bare_Earth_DEM_NH_2022/ImageServer/exportImage";
const DEM2 = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage";
const PHOTO = "https://nhgeodata.unh.edu/image/rest/services/ImageServices/NH_NAIP_2023_30cm/ImageServer/exportImage";
const FARPHOTO = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage";

async function get(url, as, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r[as]();
    } catch (e) {
      if (i + 1 >= tries) throw new Error(`${new URL(url).host}: ${e.message}`);
      await new Promise((ok) => setTimeout(ok, 700 * 2 ** i));
    }
  }
}
const box = (half, x, n) => [CX + (x - half) / K, CY + (n - half) / K, CX + (x + half) / K, CY + (n + half) / K];

// Square height grid around (cx, cn), n samples a side, row 0 at the north edge, samples on the edges
export async function heights(half, n, cx = 0, cn = 0) {
  const step = 2 * half / (n - 1);
  const q = `bbox=${box(half + step / 2, cx, cn)}&bboxSR=3857&imageSR=3857&size=${n},${n}&f=image&format=tiff&pixelType=F32&interpolation=RSP_BilinearInterpolation`;
  const buf = await get(`${DEM}?${q}`, "arrayBuffer", 2).catch(() => get(`${DEM2}?${q}`, "arrayBuffer"));
  const tif = await fromArrayBuffer(buf);
  const z = new Float32Array((await (await tif.getImage()).readRasters({ interleave: true })));
  for (let i = 0; i < z.length; i++) if (!(z[i] > -100 && z[i] < 3000)) z[i] = z[i - 1] || 0;
  return { half, n, step, z, cx, cn, has: (x, north) => Math.abs(x - cx) <= half && Math.abs(north - cn) <= half, at(x, north) {
    const u = Math.min(Math.max((x - cx + half) / step, 0), n - 1.001), v = Math.min(Math.max((half - north + cn) / step, 0), n - 1.001);
    const i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * n + i;
    // Same diagonal as the mesh triangles, so things laid on the ground stay on it
    return a + b <= 1 ? z[o] + a * (z[o + 1] - z[o]) + b * (z[o + n] - z[o])
      : z[o + n + 1] + (1 - a) * (z[o + n] - z[o + n + 1]) + (1 - b) * (z[o + 1] - z[o + n + 1]);
  } };
}

export async function photo(half, px, cx = 0, cn = 0, far = false) {
  const q = `bbox=${box(half, cx, cn)}&bboxSR=3857&imageSR=3857&size=${px},${px}&f=image&format=jpgpng&bandIds=0,1,2`;
  const urls = far ? [FARPHOTO, PHOTO] : [PHOTO, FARPHOTO];
  try { return await createImageBitmap(await get(`${urls[0]}?${q}`, "blob", 2)); }
  catch { return createImageBitmap(await get(`${urls[1]}?${q}`, "blob")); }
}

// OpenStreetMap as [{tags, geom: [[x, north], ...]}]. A small area around the lakes comes at once...
export async function osmNear() {
  const d = await get("https://api.openstreetmap.org/api/0.6/map.json?bbox=-71.3265,44.2535,-71.3080,44.2650", "json");
  const nodes = new Map(d.elements.filter((e) => e.type === "node").map((e) => [e.id, e]));
  return d.elements.filter((e) => e.tags && e.type !== "relation" && (e.type === "way" || e.tags.natural === "peak")).map((e) => ({ tags: e.tags,
    geom: (e.type === "way" ? e.nodes.map((i) => nodes.get(i)).filter(Boolean) : [e]).map((p) => toLocal(p.lat, p.lon)) }));
}
// ...and the whole range follows. These servers are slow, so the browser keeps the reply for a week.
export async function osmRange() {
  const b = "44.20,-71.40,44.345,-71.23";
  const q = `[out:json][timeout:60];(way["highway"~"^(path|footway|track|steps)$"](${b});way["natural"="water"](${b});way["building"]["name"](${b});way["waterway"="stream"]["name"](${b});way["railway"](44.24,-71.36,44.30,-71.29);node["natural"="peak"]["name"](44.18,-71.45,44.36,-71.20););out tags geom;`;
  const urls = ["https://overpass-api.de/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"].map((u) => u + "?data=" + encodeURIComponent(q));
  const cache = await caches.open("osm-range").catch(() => null), key = urls[0];
  const read = (text) => { const d = JSON.parse(text); if (!d.elements.some((e) => e.tags?.highway)) throw new Error("no trails in the reply"); return d.elements.map((e) => ({ tags: e.tags || {}, geom: (e.geometry || [e]).map((p) => toLocal(p.lat, p.lon)) })); };
  const kept = await cache?.match(key);
  if (kept && Date.now() - kept.headers.get("x-read") < 7 * 864e5) return read(await kept.text());
  const [text, map] = await Promise.any(urls.map(async (u) => { const t = await get(u, "text", 3); return [t, read(t)]; }));
  await cache?.put(key, new Response(text, { headers: { "x-read": String(Date.now()) } })).catch(() => {});
  return map;
}

// Lidar in a square, unpacked in a worker. A newer call replaces an older one, whose promise never settles.
let worker, last = 0, job;
export function lidar(half, cx, cn, onPoints) {
  worker ||= Object.assign(new Worker("lidar.worker.js", { type: "module" }), {
    onmessage: ({ data: m }) => { if (m.id !== last) return; if (m.error) job.no(new Error(m.error)); else if (m.end) job.ok(m); else job.onPoints(m.pts, m.done, m.total); },
    onerror: (e) => job.no(new Error(e.message || "the lidar reader did not start")),
  });
  return new Promise((ok, no) => { job = { ok, no, onPoints }; worker.postMessage({ id: ++last, half, box: box(half, cx, cn), CX, CY, K }); });
}
