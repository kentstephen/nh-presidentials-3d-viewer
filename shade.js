// Shadows the mountains cast. For each spot, how high the shadow reaches: anything lower is out of the sun.
import * as THREE from "three";
const off = () => { const t = new THREE.DataTexture(new Float32Array([-1e4]), 1, 1, THREE.RedFormat, THREE.FloatType); t.needsUpdate = true; return t; };
export const shade = { dusk1: { value: off() }, dusk2: { value: off() }, d1: { value: new THREE.Vector4() }, d2: { value: new THREE.Vector4() }, beam: { value: 0 } }; // beam: how much of the light is direct sun
export const SHADE = `
uniform sampler2D dusk1,dusk2;uniform vec4 d1,d2;uniform float beam;
float sunlit(vec3 p){
  float a=mix(1.,smoothstep(-16.,0.,p.y-texture2D(dusk1,at(p.xz,d1)).r),inside(p.xz,d1));
  return mix(a,smoothstep(-3.5,0.,p.y-texture2D(dusk2,at(p.xz,d2)).r),inside(p.xz,d2));
}`;
// Walk away from the sun a row at a time, each spot taking the shadow of the one before it, a little lower
function sweep({ z, n, step, half, cx, cn }, sun, before) {
  const out = new Float32Array(n * n), e = sun.x, s = sun.z, flat = Math.hypot(e, s) || 1e-6, fall = Math.max(sun.y / flat, .009), across = Math.abs(e) >= Math.abs(s), main = across ? e : s, side = (across ? s : e) / Math.abs(main);
  const d = step * Math.hypot(1, side) * fall, dir = main > 0 ? 1 : -1, first = dir > 0 ? n - 1 : 0, id = across ? (a, b) => b * n + a : (a, b) => a * n + b;
  for (let k = 0; k < n; k++) {
    const a = first - dir * k;
    for (let b = 0; b < n; b++) {
      const q = b + side, i = Math.floor(q), f = q - i, o = id(a, b); let h;
      if (!k || i < 0 || i + 1 >= n) { const x = across ? a : b, j = across ? b : a; h = before ? before(cx - half + x * step, cn + half - j * step) : -1e4; }
      else { const p = id(a + dir, i), r = id(a + dir, i + 1); h = Math.max(z[p], out[p]) * (1 - f) + Math.max(z[r], out[r]) * f - d; }
      out[o] = h;
    }
  }
  return out;
}
const did = [];
export function cast(far, mid, sun, bands) {
  const same = did[0] === far && did[1] === mid && did[2]?.distanceTo(sun) < .004;
  if (same || !far) return;
  did[0] = far; did[1] = mid; did[2] = sun.clone();
  const a = sweep(far, sun), put = (g, data, tex, box, band) => {
    const t = new THREE.DataTexture(data, g.n, g.n, THREE.RedFormat, THREE.FloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
    tex.value.dispose(); tex.value = t; box.value.set(g.cx, -g.cn, g.half, band);
  };
  put(far, a, shade.dusk1, shade.d1, bands[0]);
  if (!mid) { shade.d2.value.z = 0; return; }
  put(mid, sweep(mid, sun, (x, n) => { const i = Math.round((x - far.cx + far.half) / far.step), j = Math.round((far.half - n + far.cn) / far.step); return a[Math.min(Math.max(j, 0), far.n - 1) * far.n + Math.min(Math.max(i, 0), far.n - 1)]; }), shade.dusk2, shade.d2, bands[1]);
}
