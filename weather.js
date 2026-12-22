// Live conditions from people and instruments: the summit observers on Mount Washington, two valley airports for the
// underside of the cloud, and NOAA's snow map. All of it is read when the page asks; nothing is saved.
const NWS = "https://api.weather.gov/stations/";
const SNOW = "https://mapservices.weather.noaa.gov/raster/rest/services/snow/NOHRSC_Snow_Analysis/MapServer/identify";
export const SUMMIT = 1910; // meters
const VALLEYS = { KHIE: 321, KBML: 344 }; // Whitefield and Berlin, NH, meters up
const PART = { FEW: .2, SCT: .45, BKN: .8, OVC: 1, VV: 1 }, FT = .3048;

// One report in METAR code
export function parse(raw, time) {
  const [body, remarks = ""] = raw.split(" RMK"), words = body.split(/\s+/), o = { time, raw, layers: [], under: [], tops: [], wx: [] };
  for (const w of words) {
    let m;
    if ((m = w.match(/^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT$/))) { o.dir = m[1] === "VRB" ? null : +m[1]; o.mph = m[2] * 1.15078; o.gust = m[3] ? m[3] * 1.15078 : 0; }
    else if ((m = w.match(/^M?(?:(\d+)\/(\d+)|(\d+))SM$/))) o.miles = (o.whole || 0) + (m[3] ? +m[3] : m[1] / m[2]);
    else if (/^\d$/.test(w)) o.whole = +w; // "1 1/2SM"
    else if ((m = w.match(/^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/\/\/)/))) (m[2] === "///" ? o.under : o.layers).push({ part: PART[m[1]], sky: m[1] === "VV", up: m[2] === "///" ? null : m[2] * 100 * FT });
    else if ((m = w.match(/^(M?)(\d\d)\/(M?)(\d\d)?$/))) o.temp = (m[1] ? -1 : 1) * m[2];
    else if (/^[-+]?(VC)?(MI|BC|PR|DR|BL|SH|TS|FZ)*(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|HZ)+$/.test(w)) o.wx.push(w);
  }
  for (const m of remarks.matchAll(/TPS LWR (FEW|SCT|BKN|OVC)(\d{3})/g)) o.tops.push({ part: PART[m[1]], up: m[2] * 100 * FT }); // cloud below the summit, by the height of its top
  const deep = remarks.match(/\b4\/(\d{3})\b/), strength = (re) => Math.max(0, ...o.wx.filter((w) => re.test(w)).map((w) => w[0] === "+" ? 1 : w[0] === "-" ? .35 : .65));
  if (deep) o.inches = +deep[1];
  o.fog = o.wx.some((w) => /^(FZ)?FG$/.test(w)) || o.layers.some((l) => l.sky && l.up < 60);
  o.snow = strength(/^[-+]?(SH|TS)?(SN|SG|GS|PL|IC)/); o.rain = strength(/^[-+]?(SH|TS|FZ)*(RA|DZ)/); o.blow = strength(/BLSN|DRSN/);
  return o;
}

async function reports(id) {
  const start = new Date(Date.now() - 28 * 36e5).toISOString().slice(0, 19) + "Z";
  const r = await fetch(`${NWS}${id}/observations?start=${start}&limit=500`, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${id}: HTTP ${r.status}`);
  return (await r.json()).features.map((f) => f.properties).filter((p) => p.rawMessage).map((p) => parse(p.rawMessage, Date.parse(p.timestamp))).sort((a, b) => a.time - b.time);
}
async function snowAt(lon, lat) {
  const r = await fetch(`${SNOW}?geometry=${lon},${lat}&geometryType=esriGeometryPoint&sr=4326&layers=all&tolerance=1&mapExtent=-72,44,-71,45&imageDisplay=400,400,96&returnGeometry=false&f=json`);
  const v = +(await r.json()).results?.find((q) => q.layerId === 3)?.attributes["Service Pixel Value"];
  return v >= 0 && v < 20 ? v : null; // meters
}

export async function readings() {
  const [summit, high, low, ...valleys] = await Promise.all([reports("KMWN"), snowAt(-71.3033, 44.2706).catch(() => null), snowAt(-71.44, 44.258).catch(() => null),
    ...Object.keys(VALLEYS).map((id) => reports(id).catch(() => []))]);
  if (!summit.length) throw new Error("no summit reports in the last day");
  return { summit, high, low, valleys: Object.values(VALLEYS).map((up, i) => ({ up, list: valleys[i] })) };
}

const latest = (list, t, hours) => { const o = list.findLast((q) => q.time <= t); return o && t - o.time < hours * 36e5 ? o : null; };
// Everything the scene needs for one moment
export function conditions(all, t) {
  const top = latest(all.summit, t, 3);
  if (!top) return null;
  const low = all.valleys.map(({ up, list }) => ({ up, o: latest(list, t, 2) })).filter((v) => v.o);
  // The underside of the lowest real cloud layer over the valleys, meters above the sea
  const under = low.flatMap(({ up, o }) => o.layers.filter((l) => l.part > .5).map((l) => ({ part: l.part, up: up + l.up }))).sort((a, b) => a.up - b.up)[0];
  let deck = null;
  const inside = top.fog && (top.miles ?? 0) < 1;
  if (inside) {
    const known = under && under.up < SUMMIT - 60;
    deck = { base: known ? under.up : SUMMIT - 450, top: SUMMIT + 350, part: 1, sight: Math.max((top.miles || 0) * 1609, 70), knownBase: !!known, knownTop: false };
  } else if (top.tops.length || top.under.some((l) => l.part > .4)) {
    const best = [...top.tops].sort((a, b) => b.part - a.part)[0], up = best ? best.up : (under?.up ?? 1100) + 300, known = under && under.up < up - 60;
    deck = { base: known ? under.up : up - 260, top: up, part: Math.max(best?.part ?? 0, ...top.under.map((l) => l.part)), sight: 90, knownBase: !!known, knownTop: !!best };
  }
  const temps = all.summit.filter((o) => o.temp !== undefined && o.time <= t).map((o) => o.temp), inches = all.summit.findLast((o) => o.inches !== undefined && o.time <= t)?.inches ?? all.summit.find((o) => o.inches !== undefined)?.inches;
  return {
    summit: top, valley: low[0]?.o, deck, inside,
    high: Math.max(0, ...top.layers.filter((l) => !l.sky && l.up > 100).map((l) => l.part)),
    snowTop: inches !== undefined ? inches * .0254 : all.high ?? 0, snowLow: all.low ?? 0,
    ice: temps.length > 0 && temps.reduce((a, b) => a + b, 0) / temps.length < -3, // a day this cold; a guess about ice, not a report of it
  };
}

// Where the sun is: height and compass bearing, both in radians
export function sunAt(t, lat, lon) {
  const R = Math.PI / 180, d = t / 864e5 - 10957.5, g = (357.529 + .98560028 * d) * R, L = 280.459 + .98564736 * d;
  const l = (L + 1.915 * Math.sin(g) + .02 * Math.sin(2 * g)) * R, e = 23.439 * R, dec = Math.asin(Math.sin(e) * Math.sin(l)), ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l));
  const h = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * R - ra, p = lat * R;
  return { up: Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(h)), bearing: Math.atan2(-Math.sin(h), Math.tan(dec) * Math.cos(p) - Math.sin(p) * Math.cos(h)) };
}
