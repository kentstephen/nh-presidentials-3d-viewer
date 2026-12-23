// The trail network: edges between junctions, named trails, and where a walker is on them.
import { tread } from "./tread.js";
export const angle = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b)); // a relative to b, -pi to pi

// Resample a line to about `gap` meters
export function dense(line, gap) {
  const out = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = line[i - 1], [c, d] = line[i], k = Math.max(1, Math.ceil(Math.hypot(c - a, d - b) / gap));
    for (let j = 1; j <= k; j++) out.push([a + (c - a) * j / k, b + (d - b) * j / k]);
  }
  return out;
}
// Round the corners of a mapped line (Chaikin, twice); the ends stay put
export function smooth(l) {
  for (let k = 0; k < 2 && l.length > 2; k++) l = [l[0], ...l.slice(1).flatMap(([c, d], i) => { const [a, b] = l[i]; return [[a * .75 + c * .25, b * .75 + d * .25], [a * .25 + c * .75, b * .25 + d * .75]]; }), l.at(-1)];
  return l;
}

export class Line {
  constructor(pts) { this.set(pts); }
  set(pts) {
    this.pts = pts; this.cum = [0];
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    this.len = this.cum.at(-1);
  }
  at(s) {
    const c = this.cum; let lo = 1, hi = c.length - 1;
    while (lo < hi) { const m = lo + hi >> 1; if (c[m] < s) lo = m + 1; else hi = m; }
    const t = Math.min(Math.max((s - c[lo - 1]) / (c[lo] - c[lo - 1] || 1), 0), 1), a = this.pts[lo - 1], b = this.pts[lo];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  // Heading as a yaw: 0 north, positive to the west (as three.js turns)
  yaw(s, dir) {
    const a = this.at(Math.max(s - 1.5, 0)), b = this.at(Math.min(s + 1.5, this.len));
    return Math.atan2(-(b[0] - a[0]) * dir, (b[1] - a[1]) * dir);
  }
  nearest(x, n) {
    let d = Infinity, s = 0;
    for (let i = 1; i < this.pts.length; i++) {
      const [a, b] = this.pts[i - 1], [c, e] = this.pts[i], l = this.cum[i] - this.cum[i - 1];
      const t = l ? Math.min(Math.max(((x - a) * (c - a) + (n - b) * (e - b)) / (l * l), 0), 1) : 0;
      const q = Math.hypot(a + (c - a) * t - x, b + (e - b) * t - n);
      if (q < d) { d = q; s = this.cum[i - 1] + l * t; }
    }
    return { d, s };
  }
}

export function network(ways) {
  const key = (p) => p[0].toFixed(1) + "," + p[1].toFixed(1), used = new Map(), nodes = new Map(), edges = [], names = new Map();
  for (const w of ways) w.geom.forEach((p, i) => { const k = key(p); used.set(k, (used.get(k) || 0) + (i && i < w.geom.length - 1 ? 1 : 2)); });
  const node = (p) => { const k = key(p); if (!nodes.has(k)) nodes.set(k, { p, out: [] }); return nodes.get(k); };
  for (const w of ways) for (let i = 1, from = 0; i < w.geom.length; i++) {
    if (used.get(key(w.geom[i])) < 2) continue;
    const e = new Line(smooth(w.geom.slice(from, i + 1)));
    e.a = node(w.geom[from]); e.b = node(w.geom[i]); e.name = w.tags.name || ""; from = i;
    if (e.len < .05) continue;
    e.a.out.push([e, 1]); e.b.out.push([e, -1]); edges.push(e);
    if (e.name) { if (!names.has(e.name)) names.set(e.name, []); names.get(e.name).push(e); }
  }
  const cells = new Map(), C = 60, cell = (x, n) => Math.floor(x / C) + "," + Math.floor(n / C);
  for (const e of edges) for (const [x, n] of dense(e.pts, 20)) { const k = cell(x, n); (cells.get(k) || cells.set(k, new Set()).get(k)).add(e); }

  // The longest way through edges sharing a name, joined end to end
  const cache = new Map();
  function trail(e) {
    const id = e.name || e;
    if (cache.has(id)) return cache.get(id);
    const set = new Set(e.name ? names.get(e.name) : [e]);
    const reach = (start) => {
      const seen = new Map([[start, { d: 0 }]]), open = new Set([start]); let last = start;
      while (open.size) {
        const c = [...open].reduce((m, v) => seen.get(v).d < seen.get(m).d ? v : m); open.delete(c); last = c;
        for (const [q, dir] of c.out) if (set.has(q)) { const v = dir > 0 ? q.b : q.a, d = seen.get(c).d + q.len; if (!seen.has(v) || d < seen.get(v).d) { seen.set(v, { d, from: c, q, dir }); open.add(v); } }
      }
      return { seen, last };
    };
    let best = null; const left = new Set([...set].flatMap((q) => [q.a, q.b]));
    while (left.size) { // a name can cover separate stretches: keep the longest
      const one = reach([...left][0]), two = reach(one.last); one.seen.forEach((_, v) => left.delete(v));
      if (!best || two.seen.get(two.last).d > best.seen.get(best.last).d) best = two;
    }
    let pts = [];
    for (let v = best.last, r; (r = best.seen.get(v)).from; v = r.from) pts.push(...(r.dir > 0 ? [...r.q.pts].reverse() : r.q.pts));
    if (pts.length < 2) pts = e.pts;
    const line = new Line(pts); line.name = e.name || "Unnamed path";
    cache.set(id, line);
    return line;
  }
  edges.forEach((e, i) => { e.id = i; });
  // Every way on from a junction, except back along `from`. Junctions a few steps apart count as one.
  function waysOn(start, from, dir) {
    const seen = new Set([start]), list = [start], ways = [];
    for (const v of list) for (const [e, d] of v.out) {
      if (e === from && (d === -dir || from.len < 12)) continue;
      const end = d > 0 ? e.b : e.a;
      if (e.len < 12 && end.out.length > 1) { if (!seen.has(end)) { seen.add(end); list.push(end); } continue; }
      const m = Math.min(12, e.len), a = d > 0 ? e.at(0) : e.at(e.len), b = d > 0 ? e.at(m) : e.at(e.len - m);
      ways.push({ id: e.id * 2 + (d > 0 ? 1 : 0), edge: e, dir: d, yaw: Math.atan2(-(b[0] - a[0]), b[1] - a[1]) });
    }
    return ways;
  }
  // Move trails onto the worn path in a photo square. Work done in earlier squares is kept.
  // `clear` moves a spot that ended up in a lake, or at its very edge, back onto the shore.
  function fit(photo, clear = (p) => p) {
    const inIt = ([x, n]) => Math.max(Math.abs(x - photo.cx), Math.abs(n - photo.cn)) < photo.half - 10, moved = new Set();
    for (const e of edges) {
      if (!e.pts.some(inIt)) continue;
      e.raw ||= dense(e.pts, 2); e.off ||= e.raw.map(() => [0, 0]); e.done ||= new Uint8Array(e.raw.length);
      for (let i = 0; i < e.raw.length; i++) {
        if (!inIt(e.raw[i])) continue;
        const from = i; while (i < e.raw.length && inIt(e.raw[i])) i++;
        if (i - from < 6 || e.done.subarray(from, i).every(Boolean)) continue;
        const off = tread(photo, e.raw.slice(from, i)), cutA = from > 0, cutB = i < e.raw.length;
        off.forEach(([x, n], j) => { // where the square cuts a trail, ease back to the map and finish it next time
          const w = Math.min(1, cutA ? j / 8 : 1, cutB ? (off.length - 1 - j) / 8 : 1), k = from + j;
          if (!e.done[k]) { e.off[k] = [x * w, n * w]; if (w === 1) e.done[k] = 1; }
        });
        moved.add(e);
      }
    }
    if (!moved.size) return false;
    const touch = new Set([...moved].flatMap((e) => [e.a, e.b]));
    for (const v of touch) { // a junction goes with the trail that runs through it
      const ends = v.out.filter(([e]) => e.off).map(([e, d]) => ({ name: e.name, o: d > 0 ? e.off[Math.min(2, e.off.length - 1)] : e.off[Math.max(e.off.length - 3, 0)] }));
      const through = ends.filter((a) => a.name && ends.filter((b) => b.name === a.name).length > 1), use = through.length ? through : ends;
      if (use.length) v.move = [0, 1].map((k) => use.reduce((s, q) => s + q.o[k], 0) / use.length);
    }
    for (const e of new Set([...touch].flatMap((v) => v.out.map(([q]) => q)))) {
      e.raw ||= dense(e.pts, 2); e.off ||= e.raw.map(() => [0, 0]); e.done ||= new Uint8Array(e.raw.length);
      const l = e.raw.length - 1, A = e.a.move || [0, 0], B = e.b.move || [0, 0];
      e.set(e.raw.map((p, i) => {
        const a = Math.max(0, 1 - i / Math.min(6, l / 2)), b = Math.max(0, 1 - (l - i) / Math.min(6, l / 2)), o = e.off[i];
        return clear([0, 1].map((k) => p[k] + o[k] * (1 - a - b) + A[k] * a + B[k] * b));
      }));
    }
    cache.clear();
    return true;
  }
  return {
    fit, waysOn, edges, names: [...names.keys()], trail: (e) => trail(e), byName: (n) => trail(names.get(n)[0]),
    near(x, n, r) {
      let best = null; const seen = new Set(), k = Math.ceil((r + 20) / C);
      for (let i = -k; i <= k; i++) for (let j = -k; j <= k; j++) for (const e of cells.get(cell(x + i * C, n + j * C)) || []) if (!seen.has(e)) {
        seen.add(e); const q = e.nearest(x, n); if (q.d <= r && (!best || q.d < best.d)) best = { edge: e, ...q };
      }
      return best;
    },
  };
}
