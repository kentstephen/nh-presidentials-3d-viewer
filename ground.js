// The ground: four nested squares, coarse to fine, drawn as one surface. Toward its edge each square eases
// onto the next coarser one (height, lighting and photo), so there is no step, crack or line between them.
import * as THREE from "three";

export const NEAR = 384, N = 769;
// half size, samples a side, photo pixels, and how wide the ease at the edge is, all in meters but the counts
export const LEVELS = [
  { half: 61440, n: 385, px: 2048, band: 0 },
  { half: 12288, n: 513, px: 2560, band: 2000 },
  { half: 1536, n: 513, px: 2560, band: 260 },
  { half: NEAR, n: N, px: 2560, band: 56 },
];
export const NOISE = `
float h21(vec2 p){uvec2 q=uvec2(ivec2(p))*uvec2(1597334673u,3812015801u);return float((q.x^q.y)*1597334673u)/4294967295.;}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*vn(p);p=p*2.03+17.1;a*=.5;}return s;}`;

const blank = (r, g, b) => { const t = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1); t.needsUpdate = true; return t; };
// Shared by the ground and the points: photos, and squares as (x, z, half, band). A half of 0 is not loaded.
export const uniforms = { cover: { value: blank(255, 255, 255) }, above: { value: 0 } };
LEVELS.forEach((_, k) => { uniforms["m" + k] = { value: blank(110, 118, 90) }; uniforms["b" + k] = { value: new THREE.Vector4() }; });
export const GLSL = `
uniform sampler2D m0,m1,m2,m3;uniform vec4 b0,b1,b2,b3;
float inside(vec2 p,vec4 b){vec2 h=abs(p-b.xy);return b.z>0.?1.-smoothstep(b.z-b.w,b.z-b.w*.08,max(h.x,h.y)):0.;}
vec2 at(vec2 p,vec4 b){return (p-b.xy+b.z)/(2.*max(b.z,1.));}`;

const smooth = (t) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
const levels = [], meshes = [], index = new Map();
const height = (x, n, top) => { for (let k = top; k >= 0; k--) if (levels[k]?.grid.has(x, n)) return levels[k].grid.at(x, n); return NaN; };
export const ground = (x, n) => {
  const z = height(x, n, 3);
  return z === z ? z : (levels[0] || levels[1]).grid.at(x, n);
};
export const levelAt = (k) => levels[k];

function triangles(n) {
  if (!index.has(n)) {
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    for (let j = 0, k = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      idx[k++] = a; idx[k++] = a + n; idx[k++] = a + 1; idx[k++] = a + 1; idx[k++] = a + n; idx[k++] = a + n + 1;
    }
    index.set(n, new THREE.BufferAttribute(idx, 1));
  }
  return index.get(n);
}

let dress = () => {}, extra = ""; // weather, added by the page before the first square is drawn
export const weathered = (f, glsl) => { dress = f; extra = glsl; };
function material(k) {
  const mat = new THREE.MeshLambertMaterial(), finer = LEVELS.map((_, i) => i).filter((i) => i > k);
  mat.customProgramCacheKey = () => "ground" + k;
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 wp,wn;").replace("#include <begin_vertex>", "#include <begin_vertex>\nwp=position;wn=normal;");
    // A finer square replaces this one, less a sliver of overlap where the two surfaces are the same
    const holes = finer.map((i) => `{vec2 h=abs(wp.xz-b${i}.xy);if(max(h.x,h.y)<b${i}.z-${(LEVELS[i].half * 2 / (LEVELS[i].n - 1) * 3).toFixed(2)})discard;}`).join("");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>
      varying vec3 wp,wn;uniform sampler2D cover;uniform float above;${GLSL}${NOISE}
      vec4 stones(vec2 p){vec2 i=floor(p),f=fract(p);float a=9.,b=9.,id=0.;
        for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 g=vec2(x,y),c=i+g,o=vec2(h21(c+301.),h21(c+977.))*.8+.1;float d=length(g+o-f);if(d<a){b=a;a=d;id=h21(c+53.);}else if(d<b)b=d;}
        return vec4(b-a,id,a,0.);}`)
      .replace("#include <map_fragment>", `${holes}
      vec3 p1=texture2D(m1,at(wp.xz,b1)).rgb,p0=b0.z>0.?texture2D(m0,at(wp.xz,b0)).rgb:p1;
      vec3 p2=texture2D(m2,at(wp.xz,b2)).rgb,p3=texture2D(m3,at(wp.xz,b3)).rgb;
      diffuseColor.rgb=mix(mix(mix(p0,p1,inside(wp.xz,b1)),p2,inside(wp.xz,b2)),p3,inside(wp.xz,b3));
      // Past the lidar there is nowhere to walk: quieter from above
      if(above>0.&&b0.z>0.){float in_=smoothstep(.35,.65,texture2D(cover,at(wp.xz,b0)).r);diffuseColor.rgb=mix(vec3(dot(diffuseColor.rgb,vec3(.3,.6,.1)))*.5,diffuseColor.rgb,in_);}
      // Stones and turf close to the eye, where the photo runs out
      float dist=length(wp-cameraPosition),near=1.-smoothstep(18.,95.,dist);
      if(near>0.){vec2 q=wp.xz+wp.y*vec2(.35,.25);vec3 c=diffuseColor.rgb;
      float hi=max(c.r,max(c.g,c.b)),lo=min(c.r,min(c.g,c.b)),rock=1.-smoothstep(.22,.5,(hi-lo)/max(hi,.01));
      vec2 warp=vec2(vn(q*2.1),vn(q*2.1+40.))*.9+vec2(vn(q*8.),vn(q*8.+40.))*.16;
      vec4 big=stones(q*.8+warp),small=stones(q*2.9+warp*1.7);
      float turf=.72+.56*fbm(q*9.)*1.1,grain=.8+.4*vn(q*47.),lichen=.8+.4*fbm(q*1.9+7.),broken=smoothstep(.3,.62,vn(q*.9+11.));
      float s1=mix(1.,mix(.84,1.,smoothstep(.0,.3,big.x)),broken)*(.86+.28*big.y),s2=mix(.8,1.,smoothstep(.0,.34,small.x))*(.84+.32*small.y);
      float fine=1.-smoothstep(5.,32.,dist);
      diffuseColor.rgb*=mix(1.,mix(turf,s1*lichen*mix(1.,s2,.35+.65*fine)*1.14,rock),near)*mix(1.,grain,fine);}
      ${extra}`);
    dress(s);
  };
  return mat;
}

// Put a level's vertices on its heights, eased onto the coarser ground at the edge. `lift` adds boulders and lake beds.
function lay(k) {
  const L = levels[k];
  if (!L) return;
  const { grid: g, lift } = L, { n, half, step, raw, z, cx, cn } = g, band = LEVELS[k].band;
  const pos = L.geo.attributes.position, nor = L.geo.attributes.normal, p = pos.array, q = nor.array, w = L.w, base = levels.findLast((v, i) => i < k && v)?.grid;
  for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++, o++) {
    const x = cx + i * step - half, m = cn + half - j * step, e = Math.max(Math.abs(x - cx), Math.abs(m - cn));
    let f = base && band ? 1 - smooth((e - half + band) / (band * .92)) : 1, h = raw[o];
    if (f < 1) { const c = height(x, m, k - 1); if (c === c) h = c + (h - c) * f; else f = 1; }
    w[o] = f; z[o] = h; p[o * 3] = x; p[o * 3 + 1] = h + (lift ? lift[o] * f : 0); p[o * 3 + 2] = -m;
  }
  for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++, o++) {
    const l = i ? o - 1 : o, r = i < n - 1 ? o + 1 : o, u = j ? o - n : o, d = j < n - 1 ? o + n : o, f = w[o];
    let a = (p[r * 3 + 1] - p[l * 3 + 1]) / ((r - l) * step), b = (p[d * 3 + 1] - p[u * 3 + 1]) / ((d - u) / n * step);
    if (f < 1) {
      const x = p[o * 3], m = -p[o * 3 + 2], s = base.step;
      const ca = (height(x + s, m, k - 1) - height(x - s, m, k - 1)) / (2 * s), cb = (height(x, m - s, k - 1) - height(x, m + s, k - 1)) / (2 * s);
      if (ca === ca && cb === cb) { a = ca + (a - ca) * f; b = cb + (b - cb) * f; }
    }
    const t = 1 / Math.hypot(a, 1, b);
    q[o * 3] = -a * t; q[o * 3 + 1] = t; q[o * 3 + 2] = -b * t;
  }
  pos.needsUpdate = nor.needsUpdate = true;
}
// Finer levels rest on this one, so they are laid again too
export const relay = (k) => { for (let i = k; i < LEVELS.length; i++) lay(i); };

export function setLevel(k, grid, img, scene, renderer, lift) {
  const { n } = grid, geo = new THREE.BufferGeometry();
  grid.raw ||= grid.z.slice();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * n * 3), 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(n * n * 3), 3));
  geo.setIndex(triangles(n));
  const old = levels[k];
  levels[k] = { grid, geo, lift, w: new Float32Array(n * n) };
  relay(k);
  if (!meshes[k]) { meshes[k] = new THREE.Mesh(geo, material(k)); meshes[k].frustumCulled = false; scene.add(meshes[k]); } else meshes[k].geometry = geo;
  if (old) { old.geo.index = null; old.geo.dispose(); }
  const tex = new THREE.Texture(img);
  tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = renderer.capabilities.getMaxAnisotropy(); tex.needsUpdate = true;
  uniforms["m" + k].value.dispose(); uniforms["m" + k].value = tex;
  uniforms["b" + k].value.set(grid.cx, -grid.cn, grid.half, LEVELS[k].band || 1);
}
// How much of the finest square's own detail shows at a spot: 1 inside, 0 at its edge
export const fade = (k, x, n) => { const g = levels[k]?.grid, b = LEVELS[k].band; return g ? 1 - smooth((Math.max(Math.abs(x - g.cx), Math.abs(n - g.cn)) - g.half + b) / (b * .92)) : 0; };
