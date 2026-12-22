// Mapped trails are drawn by hand and can sit a few meters off. Find the worn, pale path in the photo
// near a line, and say how far to move each vertex sideways. Where no path shows, the line stays.
const REACH = 7, STEP = .5, M = REACH / STEP * 2 + 1;

// photo: { gray, size, half, cx, cn }; pts: vertices about 2 m apart. Returns offsets in meters to the left of travel.
export function tread(photo, pts) {
  const { gray, size, half, cx, cn } = photo, k = size / (2 * half), n = pts.length;
  const at = (x, y) => { const i = Math.round((x - cx + half) * k), j = Math.round((half - y + cn) * k); return i < 1 || j < 1 || i > size - 2 || j > size - 2 ? NaN : (gray[j * size + i] * 2 + gray[j * size + i - 1] + gray[j * size + i + 1] + gray[(j - 1) * size + i] + gray[(j + 1) * size + i]) / 6; };
  const left = pts.map((_, i) => { const a = pts[Math.max(i - 2, 0)], b = pts[Math.min(i + 2, n - 1)], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [-(b[1] - a[1]) / d, (b[0] - a[0]) / d]; });
  const pale = pts.map(([x, y], i) => { // how much paler than the ground 2.5 to 3.5 m to each side; both sides must agree
    const [u, v] = left[i], g = (o) => at(x + u * o, y + v * o), out = new Float32Array(M);
    for (let m = 0; m < M; m++) {
      const o = m * STEP - REACH, c = (g(o - .3) + g(o + .3)) / 2, l = (g(o + 2.5) + g(o + 3.5)) / 2, r = (g(o - 2.5) + g(o - 3.5)) / 2, d = c - Math.max(l, r) * .7 - Math.min(l, r) * .3;
      out[m] = d > 0 ? Math.min(d / 25, 1.2) : 0;
    }
    return out;
  });
  // average along the line, then the best smooth way through
  const cost = pale.map((_, i) => { const c = new Float32Array(M); for (let m = 0; m < M; m++) { let s = 0, w = 0; for (let j = Math.max(i - 3, 0); j <= Math.min(i + 3, n - 1); j++) { s += pale[j][m]; w++; } const o = m * STEP - REACH; c[m] = -s / w + .006 * o * o; } return c; });
  const best = [cost[0]], from = [];
  for (let i = 1; i < n; i++) {
    const b = new Float32Array(M), f = new Int8Array(M);
    for (let m = 0; m < M; m++) {
      let lo = Infinity;
      for (let d = -2; d <= 2; d++) { const q = m + d; if (q < 0 || q >= M) continue; const c = best[i - 1][q] + d * d * .12; if (c < lo) { lo = c; f[m] = d; } }
      b[m] = lo + cost[i][m];
    }
    best.push(b); from.push(f);
  }
  const off = new Float32Array(n);
  let m = best[n - 1].indexOf(Math.min(...best[n - 1]));
  for (let i = n - 1; i >= 0; i--) { off[i] = m * STEP - REACH; if (i) m += from[i - 1][m]; }
  return pts.map((_, i) => { let s = 0, w = 0; for (let j = Math.max(i - 2, 0); j <= Math.min(i + 2, n - 1); j++) { s += off[j]; w++; } return [left[i][0] * s / w, left[i][1] * s / w]; });
}
