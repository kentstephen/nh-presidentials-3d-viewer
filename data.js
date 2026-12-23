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
const SPAREPHOTO = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export";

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
  const read = async (url, tries) => { const tif = await fromArrayBuffer(await get(`${url}?${q}`, "arrayBuffer", tries)); return new Float32Array(await (await tif.getImage()).readRasters({ interleave: true })); };
  const bad = (v) => !(v > -100 && v < 3000);
  let z = await read(DEM, 2).catch(() => null);
  if (!z || z.some(bad)) { // the state's model stops at the state line; the national one goes on, slowly
    const wide = await read(DEM2);
    if (z) for (let i = 0; i < z.length; i++) { if (bad(z[i])) z[i] = wide[i]; } else z = wide;
  }
  for (let i = 0; i < z.length; i++) if (bad(z[i])) z[i] = z[i - 1] || 0;
  return { half, n, step, z, cx, cn, has: (x, north) => Math.abs(x - cx) <= half && Math.abs(north - cn) <= half, at(x, north) {
    const u = Math.min(Math.max((x - cx + half) / step, 0), n - 1.001), v = Math.min(Math.max((half - north + cn) / step, 0), n - 1.001);
    const i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * n + i;
    // Same diagonal as the mesh triangles, so things laid on the ground stay on it
    return a + b <= 1 ? z[o] + a * (z[o + 1] - z[o]) + b * (z[o + n] - z[o])
      : z[o + n + 1] + (1 - a) * (z[o + n] - z[o + n + 1]) + (1 - b) * (z[o + 1] - z[o + n + 1]);
  } };
}

// A failing server can answer 200 with an error message labeled as a JPEG, so only a picture that decodes counts
async function picture(url, tries) {
  const blob = await get(url, "blob", tries);
  const img = await createImageBitmap(blob).catch(() => { throw new Error(`${new URL(url).host}: no picture in the answer`); });
  return { img, holes: blob.type === "image/png" }; // a PNG has empty pixels
}

// The national photo. If it fails or is slow to answer, the USGS base map stands in, and goes first from then on.
let spare = false;
async function nationalPhoto(q) {
  const stand = () => picture(`${SPAREPHOTO}?${q.replace("jpgpng", "jpg")}`, 3);
  if (spare) return (await stand()).img;
  const first = picture(`${FARPHOTO}?${q}`, 2);
  const late = Promise.race([first, new Promise((_, no) => setTimeout(no, 8000))]).then(() => first, () => stand().then((p) => { spare = true; return p; }));
  return (await Promise.any([first, late])).img;
}

// The state's photo, with the national one behind it past the state line
export async function photo(half, px, cx = 0, cn = 0, national = false) {
  const q = `bbox=${box(half, cx, cn)}&bboxSR=3857&imageSR=3857&size=${px},${px}&f=image&format=jpgpng&bandIds=0,1,2`;
  if (national) return nationalPhoto(q);
  const state = await picture(`${PHOTO}?${q}`, 2).catch((e) => { console.warn(e.message); return null; });
  if (!state) return nationalPhoto(q);
  if (!state.holes) return state.img;
  const c = new OffscreenCanvas(px, px), g = c.getContext("2d");
  await nationalPhoto(q).then((b) => g.drawImage(b, 0, 0)).catch(console.error); g.drawImage(state.img, 0, 0);
  return c.transferToImageBitmap();
}

// OpenStreetMap as [{tags, geom: [[x, north], ...]}]. A small area around the lakes comes at once...
export async function osmNear() {
  const d = await get("https://api.openstreetmap.org/api/0.6/map.json?bbox=-71.3265,44.2535,-71.3080,44.2650", "json");
  const nodes = new Map(d.elements.filter((e) => e.type === "node").map((e) => [e.id, e]));
  return d.elements.filter((e) => e.tags && e.type !== "relation" && (e.type === "way" || e.tags.natural === "peak")).map((e) => ({ id: e.type + e.id, tags: e.tags,
    geom: (e.type === "way" ? e.nodes.map((i) => nodes.get(i)).filter(Boolean) : [e]).map((p) => toLocal(p.lat, p.lon)) }));
}
// ...then the range, then more as the person goes. These servers are slow, so the browser keeps each reply for a week.
export const RANGE = [44.20, -71.40, 44.345, -71.23]; // south, west, north, east
export const AROUND = [44.10, -71.55, 44.40, -71.10]; // read after the start, so the opening stays quick
export const tileAt = (x, n) => { const lat = toLat(n), lon = toLon(x), s = Math.floor(lat * 10) / 10, w = Math.floor(lon / .15) * .15; return [s, w, s + .1, w + .15].map((v) => +v.toFixed(3)); };
export const toLon = (x) => (x / K + CX) / R / RAD, toLat = (n) => (2 * Math.atan(Math.exp((n / K + CY) / R)) - Math.PI / 2) / RAD;
export async function osmBox(area = RANGE) {
  const b = area.join(), rail = area === RANGE ? 'way["railway"](44.24,-71.36,44.30,-71.29);' : "", peaks = area === RANGE ? "44.18,-71.45,44.36,-71.20" : b;
  const q = `[out:json][timeout:60];(way["highway"~"^(path|footway|track|steps)$"](${b});way["natural"="water"](${b});way["building"]["name"](${b});way["waterway"="stream"]["name"](${b});${rail}node["natural"="peak"]["name"](${peaks}););out tags geom;`;
  const urls = ["https://overpass-api.de/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"].map((u) => u + "?data=" + encodeURIComponent(q));
  const cache = await caches.open("osm-range").catch(() => null), key = urls[0];
  const read = (text) => { const d = JSON.parse(text); if (d.remark || (area === RANGE && !d.elements.some((e) => e.tags?.highway))) throw new Error(d.remark || "no trails in the reply"); return d.elements.map((e) => ({ id: e.type + e.id, tags: e.tags || {}, geom: (e.geometry || [e]).map((p) => toLocal(p.lat, p.lon)) })); };
  const kept = await cache?.match(key);
  if (kept && Date.now() - kept.headers.get("x-read") < 7 * 864e5) return read(await kept.text());
  const [text, map] = await Promise.any(urls.map(async (u) => { const t = await get(u, "text", 3); return [t, read(t)]; }));
  await cache?.put(key, new Response(text, { headers: { "x-read": String(Date.now()) } })).catch(() => {});
  return map;
}

// Lidar in a square, unpacked in a worker. A newer call for the same set replaces an older one, whose promise never settles.
const jobs = {};
export function lidar(set, { half, cx, cn, grid, mask, deepest, base }, onTile) {
  const j = jobs[set] ||= { id: 0 };
  j.worker ||= Object.assign(new Worker("lidar.worker.js", { type: "module" }), {
    onmessage: ({ data: m }) => { if (m.id !== j.id) return; if (m.error) j.no(new Error(m.error)); else if (m.end) j.ok(m); else j.onTile?.(m.done, m.total); },
    onerror: (e) => j.no(new Error(e.message || "the lidar reader did not start")),
  });
  return new Promise((ok, no) => {
    Object.assign(j, { ok, no, onTile });
    j.worker.postMessage({ id: ++j.id, fine: set === "near", deepest, half, cx, cn, mask, box: box(half, cx, cn), CX, CY, K, grid: { z: grid.z, n: grid.n, step: grid.step, half: grid.half },
      base: base && { z: base.z, n: base.n, step: base.step, half: base.half, cx: base.cx, cn: base.cn } });
  });
}
// Where there is lidar to stand on, from the top of each survey's tile index
export async function coverage() {
  const S = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/";
  const sets = await Promise.all(["NH_Umbagog_2016", "USGS_LPC_CT_River_Lot6_Winnipesaulee_2015_LAS_2017"].map(async (name) => {
    const [e, h] = await Promise.all([get(`${S}${name}/ept.json`, "json"), get(`${S}${name}/ept-hierarchy/0-0-0-0.json`, "json")]);
    return { b: e.bounds, w: (e.bounds[3] - e.bounds[0]) / 256, cells: new Set(Object.keys(h).filter((k) => k.startsWith("8-")).map((k) => k.split("-").slice(1, 3).join())) };
  }));
  return (x, n) => { const X = x / K + CX, Y = n / K + CY; return sets.some(({ b, w, cells }) => cells.has(Math.floor((X - b[0]) / w) + "," + Math.floor((Y - b[1]) / w))); };
}
// The newest clear satellite look at the snow, over the 24 km square
let looker, looks = 0;
export function snowSeen({ half, cx, cn }, until) {
  looker ||= new Worker("snow.worker.js", { type: "module" });
  return new Promise((ok, no) => { const id = ++looks; looker.onerror = (e) => no(new Error(e.message || "the snow reader did not start")); looker.addEventListener("message", function hear({ data: m }) { if (m.id !== id) return; looker.removeEventListener("message", hear); m.error ? no(new Error(m.error)) : ok(m); }); looker.postMessage({ id, half, cx, cn, CX, CY, K, until }); });
}
export const FRAME = { CX, CY, K, R };
