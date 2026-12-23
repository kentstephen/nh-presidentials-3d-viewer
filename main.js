import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Reflector } from "three/addons/objects/Reflector.js";
import { heights, photo, osmNear, osmBox, RANGE, AROUND, tileAt, lidar, coverage, toLocal, CENTER, toLat, toLon, snowSeen, FRAME } from "./data.js";
import { LEVELS, NEAR, N, NOISE, ground, relay, setLevel, levelAt, uniforms as land, weathered } from "./ground.js";
import { air, airy, AIR, weatherfall } from "./air.js";
import { radar, windGrid, RADAR } from "./grib.js";
import { shade, SHADE, cast } from "./shade.js";
import { Flow } from "./flow.js";
import { readings, conditions, sunAt, SUMMIT } from "./weather.js";
import { foliage, prepare, keep, RING } from "./points.js";
import { network, dense, smooth, angle, Line } from "./trails.js";

const $ = (id) => document.getElementById(id);
const EYE = 1.7;
const OVER = 1, GROUND = 2; // layers seen by only one camera
const say = (t) => { $("status").textContent = t; };
const state = { view: innerWidth > innerHeight ? "both" : "ground", x: 0, n: 0, yaw: 0, eye: 0, pitch: -0.05, edge: null, s: 0, dir: 1, free: 0, walking: false, pace: 4, keys: new Set() };

const renderer = new THREE.WebGLRenderer({ canvas: $("gl"), antialias: true, powerPreference: "high-performance" });
renderer.setScissorTest(true);
const scene = new THREE.Scene();
const HAZE = new THREE.Color(0xc3d3df);
scene.background = HAZE;
scene.fog = new THREE.FogExp2(HAZE, 0.00005);
const SUN = new THREE.Vector3(0.45, 0.62, 0.55).normalize();
const sun = new THREE.DirectionalLight(0xfff3dd, 2.4);
sun.position.copy(SUN);
const dome = new THREE.HemisphereLight(0xdcebfa, 0x8a8470, 1.7);
scene.add(sun, dome);
const time = { value: 0 };

const sky = new THREE.Mesh(new THREE.SphereGeometry(40000, 48, 24), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, depthTest: false, uniforms: { sun: { value: SUN }, haze: { value: HAZE }, time, ...air, blue: { value: new THREE.Color(.10, .27, .56) }, part: { value: .45 }, disk: { value: 1 } },
  vertexShader: `varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader: `varying vec3 d;uniform vec3 sun,haze,blue,shine;uniform float time,part,disk,above;${NOISE}${AIR}
  void main(){vec3 v=normalize(d);float u=max(v.y,0.);vec3 c=mix(haze,blue,pow(u,.55));
  float k=smoothstep(.72-part*.55,1.02-part*.55,fbm(v.xz/(u+.12)*1.3+time*.004))*smoothstep(.02,.22,u)*step(.01,part);c=mix(c,vec3(.95)*shine,k*.85);
  c+=vec3(1.,.85,.6)*pow(max(dot(v,sun),0.),400.)*.8*disk;
  if(above<=0.){vec4 f=veil(cameraPosition+v*60000.,0.);c=mix(c,f.rgb,f.a);}gl_FragColor=vec4(c,1.);
  #include <colorspace_fragment>
  }` }));
sky.renderOrder = -10; sky.frustumCulled = false;
scene.add(sky);

const overCam = new THREE.PerspectiveCamera(42, 1, 5, 90000);
overCam.layers.enable(OVER);
const eyeCam = new THREE.PerspectiveCamera(60, 1, 0.3, 90000);
eyeCam.layers.enable(GROUND); eyeCam.rotation.order = "YXZ";
const orbit = new OrbitControls(overCam, $("over"));
Object.assign(orbit, { maxPolarAngle: 1.25, minDistance: 60, maxDistance: 45000, enableDamping: true });

const inside = (x, n, ring) => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i], [p, q] = ring[j];
    if ((b > n) !== (q > n) && x < (p - a) * (n - b) / (q - b) + a) c = !c;
  }
  return c;
};

function lake(ring, y, group) {
  const water = new Reflector(new THREE.ShapeGeometry(new THREE.Shape(ring.map(([x, n]) => new THREE.Vector2(x, n)))), {
    textureWidth: 1024, textureHeight: 768, clipBias: 0.02, multisample: 0,
    shader: {
      name: "Lake", uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, time: { value: 0 }, mirror: { value: 0 }, ...Object.fromEntries(Object.keys(air).map((k) => [k, { value: null }])) },
      vertexShader: `uniform mat4 textureMatrix;varying vec4 r;varying vec3 w;
      #include <common>
      void main(){r=textureMatrix*vec4(position,1.);w=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
      fragmentShader: `uniform sampler2D tDiffuse;uniform float time,mirror,ice,above;uniform vec3 shine;varying vec4 r;varying vec3 w;${NOISE}${AIR}
      void main(){
      vec3 v=cameraPosition-w;float d=length(v);v/=d;vec2 p=w.xz*1.7;
      vec2 rip=vec2(fbm(p+time*.35)-.5,fbm(p.yx*1.2-time*.3)-.5)*(1.-smoothstep(10.,110.,d));
      vec3 n=normalize(vec3(rip.x*.16,1.,rip.y*.16));
      vec3 ref=mirror>.5?texture2D(tDiffuse,r.xy/r.w+rip*vec2(.03,.07)).rgb:vec3(.16,.30,.48);
      float f=.03+.97*pow(1.-max(dot(n,v),0.),4.);
      vec3 c=mix(vec3(.018,.045,.05),mirror>.5?ref:ref*shine,clamp(f+.12,0.,1.));
      // Frozen: gray ice the wind has swept, with snow left in patches and a few long cracks
      float lie=smoothstep(.38,.6,fbm(w.xz*.16+3.)),crack=1.-smoothstep(.0,.014,abs(fbm(w.xz*.09+20.)-.5));
      c=mix(c,mix(mix(vec3(.30,.40,.46),ref*shine,f*.35)+crack*.18,vec3(.80,.85,.91),lie)*(.92+.12*fbm(w.xz*3.))*shine,ice);
      vec4 fog_=veil(w,above);gl_FragColor=vec4(mix(c,fog_.rgb,fog_.a),1.);
      #include <colorspace_fragment>
      }`,
    },
  });
  Object.assign(water.material.uniforms, air); // shared, so the weather reaches every lake
  water.rotation.x = -Math.PI / 2; water.position.y = y;
  const draw = water.onBeforeRender;
  water.onBeforeRender = (...a) => {
    // From above a lake mirrors open sky, so only the ground view needs the second drawing
    water.material.uniforms.mirror.value = a[2] === eyeCam && air.ice.value < .5 ? 1 : 0;
    if (a[2] !== eyeCam || air.ice.value > .5) return;
    water.material.uniforms.time.value = time.value; renderer.setScissorTest(false); const c = detail?.clouds, p = c?.visible; if (c) c.visible = false; draw(...a); if (c) c.visible = p; renderer.setScissorTest(true); };
  group.add(water);
}

// Painted lines. Heights are laid again (drape) whenever finer ground comes in underneath.
const strips = [];
function strip(lines, color, width, lift, layer, opacity, gap) {
  const pos = [], side = [], idx = [], at = [];
  for (const l of lines) {
    const p = dense(l, gap);
    p.forEach(([x, n], i) => {
      const a = p[Math.max(i - 1, 0)], b = p[Math.min(i + 1, p.length - 1)], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const u = -(b[1] - a[1]) / d, v = (b[0] - a[0]) / d, o = pos.length / 3;
      for (const q of [-1, 1]) { pos.push(x + u * q * width / 2, 0, -n - v * q * width / 2); side.push(u * q, 0, -v * q); at.push(x, n); }
      if (i) idx.push(o - 2, o - 1, o, o - 1, o + 1, o);
    });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("side", new THREE.Float32BufferAttribute(side, 3)); g.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity, depthWrite: false }), grow = { value: 0 };
  mat.onBeforeCompile = (s) => {
    s.uniforms.grow = grow; airy(s);
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute vec3 side;uniform float grow;").replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed+=side*grow;")
      .replace("#include <project_vertex>", "#include <project_vertex>" + (layer === OVER ? "\nfloat away=length(mvPosition.xyz);vec4 pulled=projectionMatrix*vec4(mvPosition.xyz*(1.-min((5.+away*.012)/away,.5)),1.);gl_Position.z=pulled.z/pulled.w*gl_Position.w;" : ""));
    // (paint on the ground stays put on screen from any angle; only its depth is nudged)
  };
  const m = new THREE.Mesh(g, mat);
  m.layers.set(layer); m.renderOrder = 2; m.frustumCulled = false; m.grow = grow;
  m.drape = (height = ground) => {
    const a = g.attributes.position.array;
    for (let i = 0; i < at.length; i += 4) { // the higher edge carries both, so banks don't cut in
      const o = i / 2 * 3, y = layer === OVER ? height(at[i], at[i + 1]) : NaN;
      a[o + 1] = (y || height(a[o], -a[o + 2])) + lift; a[o + 4] = (y || height(a[o + 3], -a[o + 5])) + lift;
    }
    g.attributes.position.needsUpdate = true;
  };
  return m;
}
const drop = (m) => { if (!m) return; m.removeFromParent(); m.traverse((o) => { if (!o.isInstancedMesh) o.geometry?.dispose(); else o.dispose(); if (o.material && !keep.has(o.material)) { o.material.map?.dispose(); o.material.dispose(); } o.getRenderTarget?.().dispose(); }); };

let tags = [];
function tag(text, x, n, lift, kind, panes, line) {
  for (const id of panes) {
    const el = document.createElement(line ? "button" : "div");
    el.className = "tag " + kind; el.textContent = text; $(id).append(el);
    if (line) { el.title = "Go to this trail"; el.tabIndex = -1; el.onpointerdown = (e) => e.stopPropagation(); el.onclick = () => jump(t.x, t.n); }
    const t = { el, id, x, n, lift, kind, line, p: new THREE.Vector3() };
    tags.push(t);
  }
}
const drapeTags = () => tags.forEach((t) => t.p.set(t.x, ground(t.x, t.n) + t.lift, -t.n));

let net, features = [], here, detail; // here: the named trail the slider covers
let covered = () => true; // is there lidar here?

function person() {
  const g = new THREE.Group(), blue = new THREE.MeshBasicMaterial({ color: 0x0b62b0, depthTest: false, transparent: true });
  const dot = new THREE.Mesh(new THREE.CircleGeometry(1, 32), blue);
  const ring = new THREE.Mesh(new THREE.RingGeometry(1, 1.35, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
  dot.rotation.x = ring.rotation.x = -Math.PI / 2;
  const cone = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: 0x3aa0ff, opacity: .42, transparent: true, depthTest: false, side: THREE.DoubleSide }));
  g.add(cone, ring, dot);
  g.traverse((o) => { o.layers.set(OVER); o.renderOrder = 5; o.frustumCulled = false; });
  g.cone = cone; scene.add(g);
  return g;
}

function hut(ring, points, ground, group) {
  // Walls from the mapped footprint; the roof is the lidar surface over it
  const base = Math.min(...ring.map(([x, n]) => ground(x, n))) - .5;
  const xs = ring.map((p) => p[0]), ns = ring.map((p) => p[1]);
  const pts = points.filter((p) => inside(p[0], p[1], ring) && p[2] > ground(p[0], p[1]) + 1.5);
  if (pts.length < 8) return;
  // The upper returns nearby, short of the highest: a mast does not pull the roof into a tent, nor a wall drag its edge down
  const top = (x, n) => {
    let near = [];
    for (let r = 1.3; near.length < 5 && near.length < pts.length; r *= 1.7) near = pts.filter((p) => (p[0] - x) ** 2 + (p[1] - n) ** 2 < r * r).map((p) => p[2]);
    return near.sort((a, b) => a - b)[Math.floor(near.length * .75)];
  };
  const wall = [], roof = [], edge = dense([...ring, ring[0]], 1);
  for (let i = 1; i < edge.length; i++) {
    const [a, b] = edge[i - 1], [c, d] = edge[i], t = top(a, b), u = top(c, d);
    wall.push(a, base, -b, c, base, -d, a, t, -b, c, base, -d, c, u, -d, a, t, -b);
  }
  const G = .5;
  for (let x = Math.min(...xs); x < Math.max(...xs); x += G) for (let n = Math.min(...ns); n < Math.max(...ns); n += G) {
    if (!inside(x + G / 2, n + G / 2, ring)) continue;
    const q = [[x, n], [x + G, n], [x + G, n + G], [x, n + G]].map(([p, r]) => [p, top(p, r) + .05, -r]);
    roof.push(...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3]);
  }
  for (const [v, color] of [[wall, 0x7a6a58], [roof, 0xb9bfc2]]) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide }); mat.onBeforeCompile = airy;
    group.add(new THREE.Mesh(g, mat));
  }
}

// The radar, on the overhead map only: darker blue is heavier, dots are snow, thin stripes are where the radar sees poorly
const RAINMAP = `
if(above>0.&&raining>0.){
  float lat=(2.*atan(exp((-wp.z/${FRAME.K.toFixed(8)}+${FRAME.CY.toFixed(2)})/${FRAME.R.toFixed(1)}))-1.5707963)*57.2957795,lon=(wp.x/${FRAME.K.toFixed(8)}+${FRAME.CX.toFixed(2)})/${FRAME.R.toFixed(1)}*57.2957795;
  vec4 r=texture2D(rain,vec2((lon-(${RADAR.west.toFixed(3)}))/${(RADAR.east - RADAR.west).toFixed(3)},(${RADAR.north.toFixed(3)}-lat)/${(RADAR.north - RADAR.south).toFixed(3)}));
  float t=r.r,on=smoothstep(.03,.09,t),px=length(fwidth(wp.xz))*.7;
  vec2 g=wp.xz/(px*9.);float dots=1.-smoothstep(.24,.34,length(fract(g)-.5)),stripe=smoothstep(.8,.9,fract((g.x+g.y)*.35));
  vec3 blue=mix(vec3(.30,.62,.90),vec3(.01,.05,.28),smoothstep(.1,.9,t));
  gl_FragColor.rgb=mix(gl_FragColor.rgb,blue,on*mix(.72,.22+.7*dots,step(.5,r.g/max(on,.01))));
  gl_FragColor.rgb=mix(gl_FragColor.rgb,vec3(.25,.29,.34),stripe*.28*(1.-smoothstep(.2,.35,r.b)));
}`;
// Snow over the photo, which was taken in September. Above the trees and in clearings it lies where the satellite last saw it;
// where that is not known it is deep in the lee and scoured thin where the ground faces the wind.
weathered((s) => { s.fragmentShader = s.fragmentShader.replace("varying vec3 wp,wn;", "varying vec3 wp,wn;uniform vec4 snow;uniform vec2 downwind;uniform float clock;uniform sampler2D seenSnow,rain;uniform vec4 seenBox;uniform float raining;"); s.fragmentShader = s.fragmentShader.replace("#include <opaque_fragment>", "#include <opaque_fragment>\n" + RAINMAP); airy(s);
  s.fragmentShader = s.fragmentShader.replace("void main() {", SHADE + "\nvoid main() {").replace("#include <lights_fragment_end>", "#include <lights_fragment_end>\nif(beam>0.)reflectedLight.directDiffuse*=sunlit(wp);"); }, `
if(snow.z>0.){
  vec3 c=diffuseColor.rgb;float hi=max(c.r,max(c.g,c.b)),lo=min(c.r,min(c.g,c.b)),up=smoothstep(1250.,1550.,wp.y),wood=(1.-up)*smoothstep(.25,.5,(hi-lo)/max(hi,.01));
  c=mix(c,dot(c,vec3(.3,.6,.1))*vec3(1.06,.98,.84),.62*snow.z);
  float deep=mix(snow.x,snow.y,clamp((wp.y-350.)/1560.,0.,1.));
  deep*=1.+up*clamp(dot(wn.xz,downwind)*2.6,-.8,1.6);
  float rough=mix(.05,.36,up)*(.62*fbm(wp.xz/44.)+.38*fbm(wp.xz/8.)+.2*near*vn(wp.xz*1.6)+.12*near*vn(wp.xz*5.));
  float k=smoothstep(rough-.03,rough+.05,deep)*smoothstep(.48,.7,wn.y)*step(.004,deep);
  vec2 look=texture2D(seenSnow,at(wp.xz,seenBox)).rg*vec2(1.,inside(wp.xz,seenBox));
  float grainy=.12+.76*clamp(.5+1.5*(.6*fbm(wp.xz/13.)+.4*fbm(wp.xz/3.1)-.48),0.,1.),real=smoothstep(grainy-.1,grainy+.1,look.r*1.12)*smoothstep(.42,.62,wn.y);
  k=mix(k,mix(real,max(real,k*.35),near),look.g*(1.-wood));
  k*=1.-wood*mix(.5,.68-.5*look.r,look.g)*smoothstep(60.,240.,dist); // from away the crowns hide the floor
  c=mix(c,vec3(.80,.85,.92)*(.92+.14*fbm(wp.xz*.7)),k);
  if(snow.w>0.){vec2 a=vec2(dot(wp.xz,downwind),dot(wp.xz,vec2(-downwind.y,downwind.x)));
    c=mix(c,vec3(.92,.95,1.),snow.w*up*.7*smoothstep(.45,.75,fbm(vec2(a.x*.16-clock*3.2,a.y*1.1)))*(1.-smoothstep(25.,140.,dist)));}
  diffuseColor.rgb=c;
}`);
const empty = new THREE.DataTexture(new Uint8Array(4), 1, 1); empty.needsUpdate = true;
Object.assign(land, shade, { seenSnow: { value: empty }, seenBox: { value: new THREE.Vector4() }, rain: { value: empty }, raining: { value: 0 } });
land.snow = air.snow; land.downwind = air.downwind; land.clock = air.clock;

const middle = (g) => [g.reduce((a, p) => a + p[0], 0) / g.length, g.reduce((a, p) => a + p[1], 0) / g.length];
const inBox = (l, cx, cn, half) => l.some(([x, n]) => Math.max(Math.abs(x - cx), Math.abs(n - cn)) < half);

// What stands in the fine square, a meter a cell: 1 lake, 2 on a trail, 4 in a building, 8 beside one
function marks(grid, lakes, huts, lines) {
  const mask = new Uint8Array(N * N);
  const fill = (ring, pad, bit) => {
    const xs = ring.map((p) => p[0]), ns = ring.map((p) => p[1]);
    for (let n = Math.ceil(Math.min(...ns) - pad); n <= Math.max(...ns) + pad; n++) for (let x = Math.ceil(Math.min(...xs) - pad); x <= Math.max(...xs) + pad; x++) {
      if (!grid.has(x, n) || !(pad || inside(x, n, ring))) continue;
      mask[Math.round(NEAR - n + grid.cn) * N + Math.round(x - grid.cx + NEAR)] |= bit;
    }
  };
  lakes.forEach((l) => fill(l.ring, 0, 1)); huts.forEach((h) => { fill(h.ring, 2, 8); fill(h.ring, 0, 4); });
  for (const l of lines) for (const [x, n] of dense(l, 1)) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const i = Math.round(x - grid.cx + NEAR) + a, j = Math.round(NEAR - n + grid.cn) + b;
    if (i >= 0 && i < N && j >= 0 && j < N) mask[j * N + i] |= 2;
  }
  return mask;
}

// Fine ground, water, huts and lidar in a square around the person
let turn = 0, asked = null, trouble = 0, arrived, nearby = new Promise((ok) => { arrived = ok; });
const pointsOn = () => $("pts").getAttribute("aria-pressed") === "true";
async function loadDetail(cx, cn) {
  const id = ++turn;
  asked = [cx, cn]; arrived(); nearby = new Promise((ok) => { arrived = ok; });
  say("Reading the ground here");
  try {
    const [grid, img] = await Promise.all([heights(NEAR, N, cx, cn), photo(NEAR, LEVELS[3].px, cx, cn)]);
    if (id !== turn) return;
    fitTrails(img, cx, cn);
    const d = { grid, img, group: new THREE.Group(), clouds: new THREE.Group(), lift: new Float32Array(N * N) };
    d.lakes = features.filter((f) => f.tags.natural === "water" && f.geom.length > 3 && f.geom.every(([x, n]) => grid.has(x, n))).map((f) => {
      const shore = dense(f.geom, 1).map(([x, n]) => grid.at(x, n)).sort((a, b) => a - b);
      return { ring: f.geom, y: shore[Math.floor(shore.length * .15)] + .05 };
    });
    d.huts = features.filter((f) => f.tags.building && f.geom.length > 3 && f.geom.every(([x, n]) => grid.has(x, n))).map((f) => {
      const xs = f.geom.map((p) => p[0]), ns = f.geom.map((p) => p[1]);
      return { ring: f.geom.slice(0, -1), box: [Math.min(...xs) - 1, Math.max(...xs) + 1, Math.min(...ns) - 1, Math.max(...ns) + 1], points: [] };
    });
    const lines = net.edges.map((e) => e.pts).filter((l) => inBox(l, cx, cn, NEAR)), mask = marks(grid, d.lakes, d.huts, lines);
    for (const l of d.lakes) for (let o = 0; o < N * N; o++) if (mask[o] & 1) { const x = cx + o % N - NEAR, n = cn + NEAR - (o / N | 0); if (inside(x, n, l.ring)) d.lift[o] = -Math.max(0, grid.z[o] - l.y + .7); }
    d.lakes.forEach((l) => lake(l.ring, l.y, d.group));
    d.group.add(d.clouds); d.clouds.visible = pointsOn();
    const bare = grid.z.slice();
    const show = () => {
      if (detail === d) return;
      drop(detail?.group); detail = d; scene.add(d.group);
      setLevel(3, grid, img, scene, renderer, d.lift);
      const paint = strip(lines.map((l) => l.filter(([x, n]) => grid.has(x, n))).filter((l) => l.length > 1), 0xffe27a, .55, .06, GROUND, .35, 1);
      paint.drape((x, n) => grid.at(x, n)); d.group.add(paint);
      drapeAll();
    };
    // Keep the old square while the person is still on it; otherwise show the new ground bare, then fill it
    if (!detail?.grid.has(state.x, state.n)) show();
    const res = await lidar("near", { half: NEAR, cx, cn, grid: { ...grid, z: bare }, mask, deepest: 12 }, (done, total) => {
      say(`Reading lidar: ${done} of ${total} tiles`);
      if (!detail?.grid.has(state.x, state.n)) show();
    });
    if (id !== turn) return;
    // Low returns raise the smoothed bare ground, so boulders are part of it. Trails and shores stay clear.
    for (let o = 0; o < N * N; o++) if (res.low[o] && !mask[o]) d.lift[o] += res.low[o] * .8;
    for (let i = 0; i < res.huts.length; i += 3) { const [x, n, z] = res.huts.subarray(i, i + 3); d.huts.find((h) => x > h.box[0] && x < h.box[1] && n > h.box[2] && n < h.box[3])?.points.push([x, n, z]); }
    d.huts.forEach((h) => hut(h.ring, h.points, (x, n) => grid.at(x, n), d.group));
    d.clouds.add(foliage(res, "FINE", (x, n) => grid.at(x, n), GROUND));
    if (detail === d) relay(3); else show();
    arrived();
    say(res.failed ? `${res.failed} of ${res.total} lidar tiles did not load here.` : "");
    const count = res.chunks.reduce((s, c) => s + c.pos.length / 3, 0);
    Object.assign(document.body.dataset, { ready: +(document.body.dataset.ready || 0) + 1, points: count, trees: res.trees.length / 3, tiles: res.total, failed: res.failed });
  } catch (e) {
    if (id !== turn) return;
    console.error(e); say(`The fine ground here did not load (${e.message}). Trying again.`);
    asked = null; trouble = performance.now() + 5000;
  }
}
// Keep a trail at the water's edge `gap` meters from it. One that goes well into the water is a ford or a bridge, and stays.
function ashore(lakes, gap = 1.2) {
  return (p) => {
    for (const ring of [...lakes, ...lakes]) { // twice, for narrow corners
      let d = Infinity, q, w;
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = ring[i - 1], u = ring[i][0] - a, v = ring[i][1] - b, L = u * u + v * v;
        if (!L) continue;
        const t = Math.min(Math.max(((p[0] - a) * u + (p[1] - b) * v) / L, 0), 1), x = a + u * t, n = b + v * t, e = Math.hypot(p[0] - x, p[1] - n);
        if (e < d) { d = e; q = [x, n]; w = [-v / Math.sqrt(L), u / Math.sqrt(L)]; }
      }
      const within = inside(p[0], p[1], ring);
      if (!q || (within ? d > 4 : d >= gap)) continue;
      const out = d > .05 ? [(p[0] - q[0]) / d, (p[1] - q[1]) / d].map((c) => within ? -c : c) : inside(q[0] + w[0] * .2, q[1] + w[1] * .2, ring) ? [-w[0], -w[1]] : w;
      p = [q[0] + out[0] * gap, q[1] + out[1] * gap];
    }
    return p;
  };
}
// Hand-mapped trails move onto the path the photo shows, and the person with them
function fitTrails(img, cx, cn) {
  const size = img.width, c = new OffscreenCanvas(size, size).getContext("2d", { willReadFrequently: true });
  c.drawImage(img, 0, 0);
  const px = c.getImageData(0, 0, size, size).data, gray = new Float32Array(size * size), e = state.edge, part = e && state.s / e.len;
  for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3;
  const lakes = features.filter((f) => f.tags.natural === "water" && f.geom.length > 3 && inBox(f.geom, cx, cn, NEAR)).map((f) => f.geom);
  if (!net.fit({ gray, size, half: NEAR, cx, cn }, ashore(lakes))) return;
  if (e) { state.s = part * e.len; [state.x, state.n] = e.at(state.s); }
  drop(trailPaint); overStrips.add(trailPaint = paintTrails());
  tags.forEach((t) => { if (t.line) t.line = net.byName(t.el.textContent); });
  const q = e || (here && net.near(...here.at(0), 20)?.edge); here = null;
  if (q) setTrail(net.trail(q));
}
let trailPaint;
const paintTrails = () => { const m = strip(net.edges.map((e) => e.pts), 0xffe27a, 1, 0, OVER, .95, 4); m.drape(); return m; };
// The coarser squares follow too, each once the person nears the edge of the last. Whole steps, so the servers can reuse their work.
const REACH = [15000, 4500, 900], STEP = [15000, 3000, 300], wanted = [], wait = [0, 0, 0];
let woods; // tufts over the 3 km square, from the top of the lidar index
async function follow(k) {
  const { half, n: size, px } = LEVELS[k], cx = Math.round(state.x / STEP[k]) * STEP[k], cn = Math.round(state.n / STEP[k]) * STEP[k], key = wanted[k] = [cx, cn];
  try {
    const [g, img] = await Promise.all([heights(half, size, cx, cn), photo(half, px, cx, cn, k === 0)]);
    if (key !== wanted[k]) return;
    setLevel(k, g, img, scene, renderer); if (k === 0) paintCover();
    drapeAll(); document.body.dataset["level" + k] = "in";
    if (k !== 2) return;
    await nearby; // the ground at the person's feet first
    if (key !== wanted[k]) return;
    const res = await lidar("wide", { half: half - 1, cx, cn, grid: g, deepest: 9 });
    if (key !== wanted[k]) return;
    drop(woods); scene.add(woods = foliage(res, "WIDE")); woods.visible = pointsOn();
    document.body.dataset.woods = res.chunks.reduce((s, c) => s + c.pos.length / 3, 0);
  } catch (e) { console.error(e); if (key === wanted[k]) { wanted[k] = null; wait[k] = performance.now() + 8000; } }
}
// A thin ring of tufts beyond the 3 km square, two steps up the lidar index: an eighth of the tiles the same detail would take
const OUT = 4500;
let outer, ringed = null, rest = 0;
async function followRing() {
  const base = levelAt(1).grid, cx = Math.round(state.x / 2000) * 2000, cn = Math.round(state.n / 2000) * 2000, key = ringed = { cx, cn, base };
  try {
    const grid = await heights(OUT, 751, cx, cn);
    if (key !== ringed) return;
    const res = await lidar("ring", { half: OUT - 1, cx, cn, grid, base, deepest: 7 });
    if (key !== ringed) return;
    drop(outer); scene.add(outer = foliage(res, "OUTER")); outer.visible = pointsOn(); RING.value.set(cx, -cn, OUT, 900);
    document.body.dataset.ring = res.chunks.reduce((s, c) => s + c.pos.length / 3, 0); document.body.dataset.ringTiles = res.total;
  } catch (e) { console.error(e); if (key === ringed) { ringed = null; rest = performance.now() + 15000; } }
}
function followAll(now) {
  if (document.body.dataset.woods && now > rest && (!ringed || ringed.base !== levelAt(1).grid || Math.max(Math.abs(state.x - ringed.cx), Math.abs(state.n - ringed.cn)) > 1900)) followRing();
  for (let k = 0; k < 3; k++) if (now > wait[k] && (!wanted[k] || Math.max(Math.abs(state.x - wanted[k][0]), Math.abs(state.n - wanted[k][1])) > REACH[k])) follow(k);
}
function paintCover() {
  const S = 160, { cx, cn, half } = levelAt(0).grid, a = new Uint8Array(S * S * 4);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) a.fill(covered(cx - half + (i + .5) / S * 2 * half, cn + half - (j + .5) / S * 2 * half) ? 255 : 0, (j * S + i) * 4, (j * S + i) * 4 + 4);
  const t = new THREE.DataTexture(a, S, S); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  land.cover.value.dispose(); land.cover.value = t;
}
// More of the trail map as the person nears the edge of what is loaded
const boxes = [RANGE], known = new Map(); let fetching = false, later = 0;
async function moreTrails(now) {
  if (fetching || now < later || !document.body.dataset.range) return;
  const M = 2500, spots = [[0, 0], [M, 0], [-M, 0], [0, M], [0, -M]].map(([a, b]) => [state.x + a, state.n + b]);
  const has = ([x, n]) => boxes.some(([s, w, e, r]) => { const [a, b] = toLocal(s, w), [c, d] = toLocal(e, r); return x >= a && x <= c && n >= b && n <= d; });
  const spot = spots.find((p) => covered(...p) && !has(p));
  if (!spot) { later = now + 700; return; }
  fetching = true; const b = tileAt(...spot);
  try {
    say("Reading more trails"); merge(await osmBox(b)); boxes.push(b); say("");
    document.body.dataset.trails = net.names.length; document.body.dataset.boxes = boxes.length;
  } catch (e) { console.error(e); later = performance.now() + 30000; note("The trail map for this area did not load. It will try again."); }
  fetching = false;
}
function merge(list) {
  const fresh = list.filter((f) => !known.has(f.id)), at = detail?.grid; // does any of it lie on the fine ground?
  for (const f of list) known.set(f.id, f);
  const old = [state.yaw, state.eye]; useMap([...known.values()]); [state.yaw, state.eye] = old;
  if (!at || fresh.some((f) => inBox(f.geom, at.cx, at.cn, NEAR))) asked = null; // redo the fine ground with every trail and lake on it
  else fitTrails(detail.img, at.cx, at.cn);
}

const overStrips = new THREE.Group();
let chosen;
scene.add(overStrips);
function drapeAll() { if (!levelAt(1)) return; overStrips.children.forEach((m) => m.drape()); drapeTags(); }

// Everything that comes from the map: trails, streams, the railway and names
function useMap(list) {
  features = list;
  const of = (k) => list.filter((f) => f.tags[k] && f.geom.length > 1);
  net = network(of("highway")); here = null; state.edge = null;
  [...overStrips.children].forEach(drop); chosen = null;
  overStrips.add(strip(of("waterway").map((f) => f.geom), 0x2f86c9, 1, 0, OVER, .8, 12), strip(of("railway").map((f) => f.geom), 0xe6e9ec, 1, 0, OVER, .8, 8), trailPaint = paintTrails());
  tags.forEach((t) => t.el.remove()); tags = [];
  for (const f of list) if (f.tags.name) {
    const [x, n] = middle(f.geom);
    if (f.tags.natural === "peak") tag(f.tags.name, x, n, 12, "peak", ["over", "ground"]);
    else if (f.tags.natural === "water") tag(f.tags.name, x, n, 1, "water", ["over", "ground"]);
    else if (f.tags.building) tag(f.tags.name, x, n, 9, "hut", ["over", "ground"]);
  }
  for (const name of net.names) tag(name, 0, 0, 3, "trail", ["over"], net.byName(name));
  drapeAll(); snap(6);
}

function layout() {
  const v = state.view, w = innerWidth, h = innerHeight, tallScreen = h > w;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.setSize(w, h, false);
  const set = (id, x, y, a, b) => Object.assign($(id).style, { left: x + "px", top: y + "px", width: a + "px", height: b + "px", display: a && b ? "" : "none" });
  if (v === "both") tallScreen ? (set("over", 0, 0, w, h / 2), set("ground", 0, h / 2, w, h / 2)) : (set("over", 0, 0, w / 2, h), set("ground", w / 2, 0, w / 2, h));
  else { set("over", 0, 0, v === "over" ? w : 0, h); set("ground", 0, 0, v === "ground" ? w : 0, h); }
  document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.view === v));
  document.body.classList.toggle("paired", v === "both" && !tallScreen);
}

const RAD = Math.PI / 180;
function setTrail(line) {
  if (here === line) return;
  here = line; drop(chosen);
  overStrips.add(chosen = strip([line.pts], 0xff9d1e, 1.6, 0, OVER, 1, 3)); chosen.renderOrder = 3; chosen.drape();
}
// Step onto a trail within r meters
function snap(r, facing) {
  const q = net.near(state.x, state.n, r);
  if (!q) return false;
  const dir = Math.abs(angle(q.edge.yaw(q.s, 1), facing ?? state.yaw)) < Math.PI / 2 ? 1 : -1;
  if (facing !== undefined && Math.abs(angle(q.edge.yaw(q.s, dir), facing)) > 40 * RAD) return false;
  Object.assign(state, { edge: q.edge, s: q.s, dir }); [state.x, state.n] = q.edge.at(q.s);
  setTrail(net.trail(q.edge));
  return true;
}
function jump(x, n, look) {
  if (!covered(x, n)) { note("No lidar there"); return; }
  Object.assign(state, { x, n, edge: null, free: 0, lean: undefined });
  if (snap(12)) state.yaw = state.edge.yaw(state.s, state.dir);
  if (look !== undefined) state.yaw = look;
  state.eye = state.yaw;
}
const wet = (x, n) => detail?.lakes.some((l) => inside(x, n, l.ring));

// Move `d` meters toward `heading`. On a trail that heads that way, follow it; at a junction take the
// branch that heads that way. `hold` (the Walk button) stays on the trail whichever way the eyes look.
function advance(d, heading, hold) {
  if (state.edge && !hold) {
    state.dir = Math.abs(angle(state.edge.yaw(state.s, 1), heading)) < Math.PI / 2 ? 1 : -1;
    if (Math.abs(angle(state.edge.yaw(state.s, state.dir), heading)) > 55 * RAD) { state.edge = null; state.free = 4; }
  }
  if (!state.edge) {
    const x = state.x - Math.sin(heading) * d, n = state.n + Math.cos(heading) * d;
    if (wet(x, n) || !covered(x, n)) return false;
    state.x = x; state.n = n; state.free -= d;
    if (state.free <= 0) snap(1.5 + d, heading);
    return true;
  }
  if (!covered(...state.edge.at(state.s + state.dir * d))) return false;
  let turned = 0;
  for (let guard = 0; d > 0 && guard < 20; guard++) {
    const e = state.edge, left = state.dir > 0 ? e.len - state.s : state.s, before = e.yaw(state.s, state.dir);
    if (d <= left) { state.s += state.dir * d; d = 0; turned += angle(e.yaw(state.s, state.dir), before); break; }
    d -= left; state.s = state.dir > 0 ? e.len : 0;
    const out = e.yaw(state.s, state.dir), want = hold ? out : heading + turned + angle(out, before);
    turned += angle(out, before);
    let best = null;
    for (const [q, dir] of (state.dir > 0 ? e.b : e.a).out) {
      if (q === e && dir === -state.dir) continue; // not straight back
      const s = dir > 0 ? 0 : q.len, off = Math.abs(angle(q.yaw(s, dir), want)) - (hold && q.name === e.name ? 2 : 0);
      if (!best || off < best.off) best = { q, dir, s, off };
    }
    if (!best || best.off > (hold ? 130 : 75) * RAD) {
      [state.x, state.n] = e.at(state.s);
      if (hold) return false;
      state.edge = null; state.free = 4; // the trail ends or turns away: keep going on open ground
      break;
    }
    if (hold) turned += angle(best.q.yaw(best.s, best.dir), out);
    Object.assign(state, { edge: best.q, dir: best.dir, s: best.s });
    setTrail(net.trail(best.q));
  }
  if (state.edge) {
    [state.x, state.n] = state.edge.at(state.s);
    state.yaw += turned;
  }
  return true;
}

const tmp = new THREE.Vector3();
function hidden(from, to) { // is the straight line blocked by near ground, scrub or huts?
  const L = from.distanceTo(to), dir = tmp.subVectors(to, from).normalize();
  for (let t = 3; t < L - 4 - L * .03; t += 2 + t * .02) if (ground(from.x + dir.x * t, -(from.z + dir.z * t)) > from.y + dir.y * t) return true;
  return false;
}
// Each trail's name sits where the trail passes nearest the middle of the overhead view
let looked = 0, listed = false;
function placeNames(now) {
  if (now - looked < 300) return;
  looked = now;
  for (const t of tags) {
    if (t.line && $("over").offsetWidth) {
      let best = 3; const step = Math.max(1, Math.round(t.line.pts.length / 60));
      for (let i = 0; i < t.line.pts.length; i += step) {
        const [x, n] = t.line.pts[i], q = tmp.set(x, ground(x, n), -n).project(overCam);
        if (q.z > 1 || Math.abs(q.x) > .85 || Math.abs(q.y) > .85) continue;
        const d = Math.hypot(q.x, q.y) - (t.x === x && t.n === n ? .25 : 0); // stay put unless clearly better
        if (Math.abs(d) < best && Math.hypot(q.x, q.y) > .18) { best = Math.abs(d); t.next = [x, n]; }
      }
      t.off = best === 3;
      if (!t.off) { [t.x, t.n] = t.next; t.p.set(t.x, ground(t.x, t.n) + t.lift, -t.n); }
    }
    if (t.id === "ground") t.off = $("ground").offsetWidth ? hidden(eyeCam.position, t.p) : true;
  }
}
function drawPane(id, cam) {
  const r = $(id).getBoundingClientRect();
  if (!r.width || !r.height) return;
  cam.aspect = r.width / r.height;
  if (cam === eyeCam) cam.fov = 2 * Math.atan(Math.tan(36 * Math.PI / 180) / Math.max(cam.aspect, .8)) * 180 / Math.PI;
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  sky.position.copy(cam.position);
  const from = cam === overCam; scene.fog.density = from ? 1.1e-5 : murk;
  dome.intensity = from ? Math.max(lamp.dome, 1.15) : lamp.dome; // the map stays readable at night
  air.shine.value.copy(from ? lamp.map : lamp.shine); land.above.value = from ? 1 : 0;
  prepare(r.height * renderer.getPixelRatio() * cam.projectionMatrix.elements[5] / 2, HAZE, scene.fog.density, SUN);
  renderer.setViewport(r.left, innerHeight - r.bottom, r.width, r.height);
  renderer.setScissor(r.left, innerHeight - r.bottom, r.width, r.height);
  renderer.render(scene, cam);
  for (const t of tags) if (t.id === id && t.off) t.el.style.visibility = "hidden";
  const used = [];
  for (const t of tags) if (t.id === id && !t.off) {
    const q = t.p.clone().project(cam), w = t.w ||= t.el.offsetWidth, x = (q.x + 1) / 2 * r.width - w / 2, y = (1 - q.y) / 2 * r.height - 30;
    const clash = used.some((u) => Math.abs(u[0] + u[2] / 2 - x - w / 2) < (u[2] + w) / 2 + 4 && Math.abs(u[1] - y) < 24);
    const show = q.z < 1 && x > 0 && x + w < r.width && y > 8 && y < r.height - 40 && !clash;
    t.el.style.visibility = show ? "" : "hidden";
    if (show) { used.push([x, y, w]); t.el.style.transform = `translate(${x}px,${y}px)`; }
  }
}

let picked = "ground";
function pickPane(id) { picked = id; for (const p of ["over", "ground"]) $(p).classList.toggle("picked", p === id); }
function slide(right, ahead, dt) {
  if (right || ahead) {
    const a = orbit.getAzimuthalAngle(), d = overCam.position.distanceTo(orbit.target) * .8 * dt / Math.hypot(right, ahead);
    const v = new THREE.Vector3((right * Math.cos(a) - ahead * Math.sin(a)) * d, 0, (-right * Math.sin(a) - ahead * Math.cos(a)) * d), t = orbit.target;
    if (Math.max(Math.abs(t.x + v.x - me.position.x), Math.abs(t.z + v.z - me.position.z)) > 45000) return;
    v.y = ground(t.x + v.x, -(t.z + v.z)) - t.y; t.add(v); overCam.position.add(v);
  }
}
function center() { const v = me.position.clone().sub(orbit.target); orbit.target.add(v); overCam.position.add(v); }
let last = 0, slid = 0, quiet = 0, me;
// Drawing is most of what the page costs, so it stops when nobody has touched it for a while. Any input starts it again.
const REST = 5 * 6e4;
let used = 0, still = false, queued;
const draw = () => { cancelAnimationFrame(queued); queued = requestAnimationFrame(frame); }; // never two loops at once
function wake() { used = performance.now(); if (still) { still = false; draw(); } }
function frame(now) {
  if (state.walking || state.keys.size) used = now;
  if (now - used > REST) still = true;
  if (!still) draw();
  const dt = still ? 0 : Math.min((now - last) / 1000, .1);
  last = now; time.value += dt; // the sky picks up where it stopped
  const k = state.keys, on = (a, b) => k.has(a) || k.has(b) ? 1 : 0;
  // The arrows work on the map last clicked: they slide the overhead one, and walk in the other. W A S D always walks.
  const mine = picked === "ground" ? (a, b) => on(a, b) : (a) => on(a, a), go = mine("w", "arrowup") - mine("s", "arrowdown"), turnBy = (mine("a", "arrowleft") - mine("d", "arrowright")) * dt * 1.6;
  if (picked === "over") slide(on("arrowright", "arrowright") - on("arrowleft", "arrowleft"), on("arrowup", "arrowup") - on("arrowdown", "arrowdown"), dt);
  state.yaw += turnBy; state.eye += turnBy;
  if (go || state.walking) {
    const hold = state.walking && !go, back = go < 0 ? Math.PI : 0;
    const way = hold && state.edge ? state.edge.yaw(state.s, state.dir) : state.yaw + back;
    const slope = (ground(state.x - Math.sin(way) * 3, state.n + Math.cos(way) * 3) - ground(state.x, state.n)) / 3;
    const mps = 6 * Math.exp(-3.5 * Math.abs(slope + .05)) / 3.6 * (state.edge ? 1 : .6); // Tobler's hiking pace, slower off trail
    const moved = advance(Math.max(mps, .25) * state.pace * dt, state.yaw + back, hold);
    if (!moved && state.walking) { walk(false); note(!covered(state.x - Math.sin(way) * 60, state.n + Math.cos(way) * 60) ? "The lidar ends here" : state.edge ? "The trail ends here" : "Water ahead"); }
    // with the arrows, the eyes settle toward the trail
    if (go && state.edge && !turnBy) state.yaw += angle(state.edge.yaw(state.s, state.dir) + back, state.yaw) * Math.min(dt * 2, 1);
  }
  state.eye += angle(state.yaw, state.eye) * Math.min(dt * 9, 1);
  const { x, n } = state, y = ground(x, n);
  // fine ground follows, once a jump or a drag has settled
  if (now - quiet > 250 && now > trouble && (!asked || Math.max(Math.abs(x - asked[0]), Math.abs(n - asked[1])) > 170)) loadDetail(Math.round(x), Math.round(n));
  if (now - quiet > 250) { followAll(now); moreTrails(now); }
  tmp.set(x, y, -n).sub(me.position); overCam.position.add(tmp); orbit.target.add(tmp); // overhead follows
  me.position.set(x, y, -n);
  eyeCam.position.set(x, y + EYE, -n);
  // Eyes follow the slope ahead, part way
  const look = Math.atan2(ground(x - Math.sin(state.eye) * 12, n + Math.cos(state.eye) * 12) - y, 12) * .8;
  state.lean = (state.lean ?? look) + (look - (state.lean ?? look)) * Math.min(dt * 2.5, 1);
  eyeCam.rotation.set(Math.min(Math.max(state.pitch + state.lean, -1.4), 1.4), state.eye, 0);
  orbit.update();
  const above = ground(overCam.position.x, -overCam.position.z) + 15;
  if (overCam.position.y < above) overCam.position.y = above;
  const away = overCam.position.distanceTo(orbit.target), size = away * .011;
  me.children.forEach((c) => c.scale.setScalar(size));
  me.cone.rotation.y = state.eye;
  overStrips.children.forEach((m) => { m.grow.value = away * (m === chosen ? .0024 : .0013); });
  $("back").hidden = Math.hypot(orbit.target.x - me.position.x, orbit.target.z - me.position.z) < away * .12;
  const az = orbit.getAzimuthalAngle() / RAD;
  if (Math.abs(az - (state.az ?? 999)) > .1) {
    state.az = az; $("dial").setAttribute("transform", `rotate(${az})`);
    document.querySelectorAll("#dial text").forEach((t) => t.setAttribute("transform", `rotate(${-az})`)); // letters stay upright
  }
  $("gaze").setAttribute("transform", `rotate(${-state.eye / RAD})`);
  weatherFrame(dt, x, n, y);
  placeNames(now);
  drawPane("over", overCam); drawPane("ground", eyeCam);
  const deg = Math.round(((-state.eye / RAD) % 360 + 360) % 360) % 360;
  const text = `<b>${Math.round(y * 3.28084).toLocaleString("en-US")}</b><span>feet up, facing<br>${compass(state.eye)}, ${deg}°</span>`;
  if (text !== state.text) $("info").innerHTML = state.text = text;
  if (now - slid > 150 && here) {
    slid = now;
    const q = here.nearest(x, n);
    if (document.activeElement !== $("pos") || !$("pos").matches(":active")) $("pos").value = q.s / here.len * 1000;
    showFork(now);
    $("trail").textContent = state.edge ? here.name : "Off trail";
    $("far").textContent = state.edge ? `${mi(q.s)} of ${mi(here.len)} mi` : `${q.d > 300 ? mi(q.d) + " mi" : Math.round(q.d * 3.28) + " ft"} from ${here.name}`;
  }
}
// Where trails meet: a card with every way on from there. It comes up ahead of the junction and stays a moment after.
let fork = null;
function forkAhead(reach) {
  let { edge: e, dir } = state, d = dir > 0 ? e.len - state.s : state.s;
  for (let i = 0; i < 12 && d <= reach; i++) {
    const ways = net.waysOn(dir > 0 ? e.b : e.a, e, dir);
    if (ways.length > 1) return { ways, d };
    if (ways.length !== 1) return null;
    ({ edge: e, dir } = ways[0]); d += e.len; // the same trail, mapped in pieces
  }
  return null;
}
const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
const compass = (yaw) => COMPASS[Math.round(((-yaw / RAD) % 360 + 360) % 360 / 45) % 8];
function showFork(now) {
  const f = state.edge && forkAhead(Math.max(30, state.pace * 5));
  if (f) {
    const id = f.ways.map((w) => w.id).sort().join();
    if (fork?.id !== id) {
      fork = { id, ways: f.ways, name: here.name };
      $("ways").replaceChildren(...f.ways.map((w, i) => {
        const b = document.createElement("button"), a = document.createElement("i"), t = document.createElement("span"), s = document.createElement("small"), k = document.createElement("kbd");
        a.textContent = "↑"; t.textContent = w.edge.name || "Unnamed path"; s.textContent = compass(w.yaw); t.append(s); k.textContent = i + 1;
        b.append(a, t, k); b.onclick = () => take(i); w.arrow = a; w.button = b;
        return b;
      }));
    }
    fork.at = now; fork.d = f.d;
  } else if (fork && now - fork.at > 4000) fork = null;
  $("fork").hidden = !fork;
  if (!fork) return;
  $("forkd").textContent = f && f.d > 3 ? `in ${Math.round(f.d * 3.28)} ft` : f ? "here" : "just behind you";
  for (const w of fork.ways) {
    w.arrow.style.transform = `rotate(${angle(state.eye, w.yaw)}rad)`; // up is the way you face
    w.button.setAttribute("aria-pressed", state.edge === w.edge && !f);
  }
}
function take(i) {
  const w = fork?.ways[i];
  if (!w) return;
  const s = Math.min(3, w.edge.len / 2);
  Object.assign(state, { edge: w.edge, dir: w.dir, s: w.dir > 0 ? s : w.edge.len - s });
  [state.x, state.n] = w.edge.at(state.s); state.yaw = w.yaw; state.lean = undefined;
  setTrail(net.trail(w.edge)); fork.at = performance.now();
  document.activeElement?.blur(); // so the arrow keys and space walk on
}
const mi = (m) => (m / 1609.344).toFixed(m < 16000 ? 2 : 1);
let noted;
const note = (t) => { say(t); clearTimeout(noted); noted = setTimeout(() => { if ($("status").textContent === t) say(""); }, 2500); };

// Click the overhead map: onto the trail there, or that spot
function pick(e) {
  const r = $("over").getBoundingClientRect();
  const dir = new THREE.Vector3((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2, .5).unproject(overCam).sub(overCam.position).normalize(), o = overCam.position;
  for (let t = 5; t < 90000; t += Math.max(1, t * .002)) {
    const x = o.x + dir.x * t, n = -(o.z + dir.z * t);
    if (ground(x, n) < o.y + dir.y * t) continue;
    const q = net.near(x, n, Math.min(t * .016, 150));
    if (q) jump(...q.edge.at(q.s)); else if (!wet(x, n)) jump(x, n);
    return;
  }
}

// Search: trails, summits and huts, nearest first
function search() {
  const box = $("find"), list = $("hits"); let hits = [], sel = 0;
  const all = () => [
    ...net.names.map((name) => { const l = net.byName(name), q = l.nearest(state.x, state.n); return { name, d: q.d, sub: `trail, ${mi(l.len)} mi long`, go: () => { jump(...l.at(q.s)); } }; }),
    ...features.filter((f) => f.tags.name && (f.tags.natural || f.tags.building)).map((f) => {
      const [x, n] = middle(f.geom), kind = f.tags.natural === "peak" ? "summit" : f.tags.natural ? "water" : "building";
      return { name: f.tags.name, x, n, d: Math.hypot(x - state.x, n - state.n), sub: kind, go: () => {
        let [a, b] = [x, n];
        if (kind !== "summit") { const q = net.near(x, n, 400); if (q) [a, b] = q.edge.at(q.s); } // stand on the trail beside it, looking at it
        jump(a, b, kind === "summit" ? undefined : Math.atan2(-(x - state.x || x - a), n - b));
        if (kind !== "summit") state.yaw = state.eye = Math.atan2(-(x - state.x), n - state.n);
      } };
    }).filter((h) => covered(h.x, h.n))];
  const close = () => { list.replaceChildren(); list.hidden = true; box.setAttribute("aria-expanded", false); };
  const mark = () => [...list.children].forEach((e, i) => { e.classList.toggle("sel", i === sel); e.setAttribute("aria-selected", i === sel); if (i === sel) e.scrollIntoView({ block: "nearest" }); });
  const choose = (h) => { if (!h) return; walk(false); h.go(); box.value = ""; close(); box.blur(); };
  const fill = () => {
    const q = box.value.trim().toLowerCase(), rank = (h) => { const m = h.name.toLowerCase(); return m === q ? 0 : m.startsWith(q) ? 1 : 2; };
    hits = all().filter((h) => h.name.toLowerCase().includes(q)).sort((a, b) => (q ? rank(a) - rank(b) : 0) || a.d - b.d).slice(0, 40); sel = 0;
    list.replaceChildren(...(hits.length ? hits : [{ name: "Nothing here by that name", sub: "Try part of a trail or summit name" }]).map((h) => {
      const e = document.createElement("div"), s = document.createElement("small");
      e.className = "hit"; e.setAttribute("role", "option"); e.textContent = h.name; s.textContent = h.go ? `${h.sub}, ${mi(h.d)} mi away` : h.sub; e.append(s);
      if (h.go) e.onpointerdown = (v) => { v.preventDefault(); }; e.onclick = () => choose(h.go && h);
      return e;
    }));
    list.hidden = false; box.setAttribute("aria-expanded", true); mark();
  };
  box.onfocus = box.oninput = fill; box.onblur = close;
  box.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { sel = Math.min(Math.max(sel + (e.key === "ArrowDown" ? 1 : -1), 0), hits.length - 1); mark(); e.preventDefault(); }
    else if (e.key === "Enter") choose(hits[sel]); else if (e.key === "Escape") { close(); box.blur(); }
  };
}

const walk = (on) => { state.walking = on; $("walk").setAttribute("aria-pressed", on); $("walk").firstElementChild.textContent = on ? "Stop" : "Walk"; };
const full = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
let single = "ground"; // the view P goes back to
const view = (v) => { state.view = v; if (v !== "both") { single = v; pickPane(v); } layout(); };
function controls() {
  const toggleWalk = () => {
    if (!state.walking && state.edge) state.dir = Math.abs(angle(state.edge.yaw(state.s, 1), state.yaw)) < Math.PI / 2 ? 1 : -1;
    walk(!state.walking);
  };
  const paces = document.querySelectorAll("[data-pace]"), pace = (n) => { state.pace = n; paces.forEach((b) => b.setAttribute("aria-pressed", +b.dataset.pace === n)); };
  paces.forEach((b) => { b.onclick = () => pace(+b.dataset.pace); }); pace(state.pace);
  $("labels").onclick = () => $("labels").setAttribute("aria-pressed", !document.body.classList.toggle("no-labels"));
  $("hide").onclick = () => $("hide").setAttribute("aria-pressed", document.body.classList.toggle("hide-cards"));
  $("fold").onclick = () => $("fold").setAttribute("aria-expanded", !$("card").classList.toggle("folded"));
  new ResizeObserver(() => document.documentElement.style.setProperty("--rcol", $("tools").offsetWidth + "px")).observe($("tools"));
  const press = { f: full, p: () => view(state.view === "both" ? single : "both"), l: $("labels").onclick, t: () => $("pts").click(), h: $("hide").onclick, b: center, " ": toggleWalk, "/": () => $("find").focus() };
  if (WEATHER) Object.assign(press, { c: () => setLive(!live), v: () => flip("wind"), r: () => flip("radar") });
  search();
  document.querySelectorAll("[data-view]").forEach((b) => { b.onclick = () => view(b.dataset.view); });
  $("walk").onclick = toggleWalk;
  $("pts").onclick = () => { const v = $("pts").getAttribute("aria-pressed") !== "true"; $("pts").setAttribute("aria-pressed", v); if (detail) detail.clouds.visible = v; for (const w of [woods, outer]) if (w) w.visible = v; };
  $("pos").oninput = () => { quiet = performance.now(); const l = here, s = $("pos").value / 1000 * l.len; jump(...l.at(s)); const q = net.near(state.x, state.n, 3); state.yaw = state.eye = l.yaw(s, 1); if (q) setTrail(l); };
  $("full").onclick = full;
  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (e.target === $("find")) return;
    if (key === " " && e.target.tagName === "BUTTON") return; // space already presses a focused button
    if (fork && +key > 0 && +key <= fork.ways.length) take(+key - 1);
    else if (press[key]) { if (!e.repeat) press[key](); } else state.keys.add(key);
    if (key.startsWith("arrow") || key === " " || key === "/") e.preventDefault();
  });
  addEventListener("keyup", (e) => state.keys.delete(e.key.toLowerCase()));
  addEventListener("blur", () => state.keys.clear());
  for (const id of ["over", "ground"]) $(id).addEventListener("pointerdown", () => pickPane(id), true);
  for (const id of ["over", "ground"]) $(id).addEventListener("focus", () => pickPane(id));
  for (const e of ["pointermove", "pointerdown", "wheel", "keydown", "input", "focus", "resize"]) addEventListener(e, wake, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
  renderer.domElement.addEventListener("webglcontextrestored", wake);
  pickPane(state.view === "over" ? "over" : "ground");
  $("back").onpointerdown = (e) => e.stopPropagation(); $("back").onclick = () => { center(); $("back").blur(); };
  const g = $("ground");
  g.onpointerdown = (e) => g.setPointerCapture(e.pointerId);
  g.onpointermove = (e) => { if (!g.hasPointerCapture(e.pointerId)) return; state.yaw += e.movementX * .0032; state.eye = state.yaw; state.pitch = Math.min(Math.max(state.pitch + e.movementY * .0032, -1.3), 1.3); };
  $("rose").onpointerdown = (e) => e.stopPropagation();
  $("rose").onclick = () => { orbit.enableDamping = false; orbit.update(); orbit.enableDamping = true; /* stop any leftover spin */ overCam.position.sub(orbit.target).applyAxisAngle(new THREE.Vector3(0, 1, 0), -orbit.getAzimuthalAngle()).add(orbit.target); $("rose").blur(); };
  let down;
  $("over").addEventListener("pointerdown", (e) => { down = e.button ? null : [e.clientX, e.clientY]; });
  $("over").addEventListener("pointerup", (e) => { if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) pick(e); down = null; });
  $("pos").addEventListener("pointerup", () => $("pos").blur()); // so the arrow keys walk again
  addEventListener("resize", layout); document.addEventListener("fullscreenchange", layout);
}

// Live conditions, or the clear summer day the photo shows
const lamp = { dome: 1.7, shine: new THREE.Color(1, 1, 1), map: new THREE.Color(1, 1, 1) }, NOON = SUN.clone();
// Off for now: always the clear summer day, and no weather is read. To bring it back, set this to true and
// uncomment the weather card and the wind and radar buttons in index.html.
const WEATHER = false;
let murk = 5e-5, live = false, seen = null, when = null, reads = null, lastRead = 0, flakes; // when: null is now
const mixed = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), Math.min(Math.max(t, 0), 1)), ramp = (a, b, v) => { const t = Math.min(Math.max((v - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
function applyWeather() {
  const t = when ?? Date.now(), c = seen = live && reads ? conditions(reads, t) : null, U = sky.material.uniforms;
  let up = 40;
  if (c) { const s = sunAt(t, CENTER.lat, CENTER.lon); up = s.up / RAD; SUN.set(Math.sin(s.bearing) * Math.cos(s.up), Math.max(Math.sin(s.up), .02), -Math.cos(s.bearing) * Math.cos(s.up)).normalize(); }
  else SUN.copy(NOON);
  sun.position.copy(SUN);
  const day = ramp(-7, 9, up), low = 1 - ramp(3, 16, up), d = c?.deck;
  HAZE.copy(mixed(mixed(0x141c2b, 0xc3d3df, day), 0xe3b58c, low * day * (1 - ramp(0, 9, up)) * 1.6)); U.blue.value.copy(mixed(0x070d1c, new THREE.Color(.10, .27, .56), day));
  U.part.value = c ? c.high : .45;
  if (d) air.deck.value.set(d.base, d.top, d.part, 3 / d.sight); else air.deck.value.set(0, 0, 0, 0);
  const blow = c && c.summit.dir != null ? (c.summit.dir + 180) * RAD : 0; // the way the wind goes
  air.downwind.value.set(Math.sin(blow), -Math.cos(blow));
  air.snow.value.set(c?.snowLow ?? 0, c?.snowTop ?? 0, c && Math.max(c.snowLow, c.snowTop) > .02 ? 1 : 0, c?.summit.blow ?? 0);
  air.ice.value = c?.ice ? 1 : 0;
  lamp.up = up; lamp.day = day;
  if (c && up > .4) cast(levelAt(1)?.grid, levelAt(2)?.grid, SUN, [LEVELS[1].band, LEVELS[2].band]);
  clearTimeout(settle); settle = setTimeout(() => readMaps(t), 350); // the slider passes many hours on the way
  showWeather(t);
}
function weatherFrame(dt, x, n, y) { // what depends on where the person stands
  air.clock.value = time.value;
  const c = seen, d = c?.deck, day = lamp.day ?? 1, up = lamp.up ?? 40, under = d ? d.part * (1 - ramp(d.top - 60, d.top + 20, y)) : 0;
  const direct = ramp(-1, 7, up) * (1 - .9 * under) * (1 - .55 * (c?.high ?? 0) ** 2);
  sun.intensity = 2.4 * direct; sun.color.copy(mixed(0xffa860, 0xfff3dd, ramp(0, 14, up)));
  sky.material.uniforms.disk.value = direct; shade.beam.value = c && up > .4 ? direct : 0;
  lamp.dome = .3 + 1.4 * day; const v = .13 + .87 * (day * .55 + direct * .45);
  lamp.shine.setRGB(v, v, v).lerp(new THREE.Color(v * .8, v * .92, v * 1.2), 1 - day); lamp.map.setScalar(Math.max(v, .62));
  air.cloud.value.copy(mixed(0x1b2434, 0xe9eef3, day)).multiplyScalar(.72 + .28 * direct);
  blowRibbons(dt, x, n);
  murk = 5e-5;
  if (!c) { if (flakes) flakes.visible = false; return; }
  // Above treeline the summit's report speaks for the person; in the valleys the airport's does
  const high = y > 1150, o = high || !c.valley ? c.summit : c.valley, wind = o.mph * .447;
  if (!c.inside || !high) if (o.miles && o.miles < 10) murk = Math.max(murk, 1.73 / (o.miles * 1609));
  air.drift.value.addScaledVector(air.downwind.value, -Math.max(c.summit.mph, 5) * .447 * dt);
  if (!flakes) scene.add(flakes = weatherfall(GROUND));
  const spot = rainAt(x, n), shown = maps.rain && spot?.rate > .05 ? Math.min(.25 + spot.rate / 6, 1) : 0;
  const u = flakes.u, snows = Math.max(o.snow, spot?.snow ? shown : 0), rains = Math.max(o.rain, spot?.snow ? 0 : shown), low = high ? o.blow : 0;
  flakes.visible = snows + rains + low > 0; u.amount.value = Math.max(snows, rains) * .9; u.low.value = low * .55; u.rain.value = rains > snows ? 1 : 0; u.floor.value = y;
  u.speed.value.set(air.downwind.value.x * wind, rains > snows ? -8 : -1.3, air.downwind.value.y * wind); u.moved.value.addScaledVector(u.speed.value, dt);
}
// Radar, wind and the satellite's snow, for the moment shown
const maps = { rain: null, wind: null, snow: null }, on = { wind: true, radar: true }, asking = {};
let settle, flows;
async function once(name, key, get, put) {
  if (asking[name] === key) return;
  asking[name] = key;
  try { const r = await get(); if (asking[name] === key) { put(r); showWeather(); } }
  catch (e) { console.error(name, e); if (asking[name] === key) { put(null); showWeather(); setTimeout(() => { if (asking[name] === key) asking[name] = null; }, 60000); } }
}
function readMaps(t) {
  if (!live) return;
  once("radar", Math.floor(t / 12e4), () => radar(t), (r) => { maps.rain = r; paintRain(); document.body.dataset.radar = r ? "in" : "out"; });
  once("wind", Math.floor(t / 9e5), () => windGrid(t), (r) => { maps.wind = r; document.body.dataset.wind = r ? "in" : "out"; });
  const g = levelAt(1)?.grid;
  if (g && document.body.dataset.ready && air.snow.value.z > 0) once("snow", `${g.cx},${g.cn}`, () => snowSeen(g, Date.now()), (r) => {
    if (!r) return;
    maps.snow = r; document.body.dataset.snowSeen = r.known.toFixed(2);
    const x = new THREE.DataTexture(r.out, r.size, r.size); x.minFilter = x.magFilter = THREE.LinearFilter; x.needsUpdate = true;
    if (land.seenSnow.value !== empty) land.seenSnow.value.dispose(); land.seenSnow.value = x; land.seenBox.value.set(g.cx, -g.cn, g.half, 1200);
  });
}
function paintRain() {
  land.raining.value = maps.rain && on.radar && live ? 1 : 0;
  if (!maps.rain) return;
  const { rate, kind, sees } = maps.rain, a = new Uint8Array(rate.length * 4);
  for (let i = 0; i < rate.length; i++) { a[i * 4] = rate[i] > 0 ? 255 * Math.min(Math.max(Math.log10(rate[i] / .08) / 2.7, .09), 1) : 0; a[i * 4 + 1] = kind[i] === 3 ? 255 : 0; a[i * 4 + 2] = 255 * Math.max(sees[i], 0); a[i * 4 + 3] = 255; }
  const x = new THREE.DataTexture(a, RADAR.w, RADAR.h); x.minFilter = x.magFilter = THREE.LinearFilter; x.needsUpdate = true;
  if (land.rain.value !== empty) land.rain.value.dispose(); land.rain.value = x;
}
function rainAt(x, n) {
  const r = maps.rain, i = Math.floor((toLon(x) - RADAR.west) / RADAR.step), j = Math.floor((RADAR.north - toLat(n)) / RADAR.step), o = j * RADAR.w + i;
  return !r || i < 0 || j < 0 || i >= RADAR.w || j >= RADAR.h ? null : { rate: Math.max(r.rate[o], 0), snow: r.kind[o] === 3, sees: Math.max(r.sees[o], 0) };
}
// Wind over a spot, meters a second east and north. NOAA's grid flattens these mountains and has the summit nearly calm, so it
// speaks for the valleys only; the summit's own instruments speak for the heights. Ridges speed the wind and hollows slow it.
function windAt(x, n) {
  const s = seen?.summit, z = ground(x, n), f = ramp(750, 1700, z), low = maps.wind ? maps.wind.at(toLat(n), toLon(x)) : null;
  const a = s?.dir != null ? (s.dir + 180) * RAD : 0, v = s?.dir != null ? s.mph * .447 : 0, hi = [Math.sin(a) * v, Math.cos(a) * v], lo = low || hi.map((q) => q * .15);
  const near = (d) => [ground(x + d, n), ground(x - d, n), ground(x, n + d), ground(x, n - d)], q = near(700), w = near(120), rise = Math.min(Math.max((z - (q[0] + q[1] + q[2] + q[3]) / 4) / 220, -.6), .45), k = 1 + ((1 + rise) / 1.45 - 1) * f;
  let e = (lo[0] + (hi[0] - lo[0]) * f) * k, m = (lo[1] + (hi[1] - lo[1]) * f) * k;
  const gx = (w[0] - w[1]) / 240, gn = (w[2] - w[3]) / 240, g = Math.hypot(gx, gn);
  if (g > .05) { const c = (e * gx + m * gn) / g, turn = c > 0 ? Math.min(g * 1.1, .7) * (1 - Math.max(rise, 0) / .45) : 0; e -= gx / g * c * turn; m -= gn / g * c * turn; } // air bends around a steep face
  return [e, m];
}
function blowRibbons(dt, x, n) {
  const show = on.wind && live && seen?.summit.dir != null;
  if (!flows) { if (!show) return; flows = [new Flow(1000, 12, .06, OVER, 4), new Flow(150, 10, .03, GROUND, 7)]; flows.forEach((f) => scene.add(f.mesh)); }
  flows.forEach((f) => { f.mesh.visible = show; });
  if (!show) return;
  const v = state.view, night = (lamp.day ?? 1) < .35, away = overCam.position.distanceTo(orbit.target), white = air.snow.value.z > 0;
  flows[0].u.color.value.set(night || !white ? 0xcfe6ff : 0x123f86); flows[1].u.color.value.set(night ? 0xa9cdf5 : 0x2a5c9c);
  flows[0].u.wide.value = .0017; flows[1].u.wide.value = .0016; flows[0].u.strength.value = .85; flows[1].u.strength.value = .5;
  if (v !== "ground") flows[0].step(dt, { x: orbit.target.x, n: -orbit.target.z, reach: away * .95, pace: Math.max(away * .0075, 1), low: away * .004 + 2, high: away * .012 + 6 }, windAt, ground);
  if (v !== "over") flows[1].step(dt, { x, n, reach: 45, pace: 1, low: .3, high: 9 }, windAt, ground);
}
const ft = (m) => (Math.round(m * 3.28084 / 50) * 50).toLocaleString("en-US"), FROM = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
const clock = (t) => new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" });
const clockOnly = (t) => new Date(t).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const zone = (t) => new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", timeZoneName: "short" }).split(" ").at(-1);
function showWeather() {
  if (!WEATHER) return;
  $("season").setAttribute("aria-pressed", !live);
  $("sky").classList.toggle("clear", !live); if (!live) $("mark").style.display = "none"; paintOn();
  const c = seen;
  if (!live) { $("skyt").textContent = "Summer"; return; }
  if (!c) { $("skyt").textContent = reads ? "No summit report then" : "Reading the summit report"; $("now").innerHTML = ""; $("facts").replaceChildren(); return; }
  const o = c.summit, d = c.deck, F = Math.round(o.temp * 9 / 5 + 32), me = ground(state.x, state.n);
  $("skyt").textContent = `Summit ${[o.temp !== undefined && F + "°", o.mph !== undefined && (o.mph < 1 ? "calm" : `${Math.round(o.mph)} mph`)].filter(Boolean).join(", ")}`;
  $("now").textContent = `${!d ? "Clear of cloud" : me > d.top ? "Cloud below you" : me < d.base ? "Cloud above you" : "You are in cloud"}, ${clockOnly(o.time)}`;
  const facts = [], say = (k, v) => facts.push([k, v]);
  if (o.dir != null && o.mph >= 1) say("Wind", `From the ${FROM[Math.round(o.dir / 45) % 8]}${o.gust ? `, gusts ${Math.round(o.gust)}` : ""}`);
  if (d) say("Cloud", d.knownBase && d.knownTop ? `${ft(d.base)} to ${ft(d.top)} ft` : d.knownTop ? `Up to ${ft(d.top)} ft` : d.knownBase ? `From ${ft(d.base)} ft, over the summit` : "Over the summit");
  else if (c.high) say("Cloud", "High up");
  if (o.miles !== undefined) say("Sight", o.miles < .1 ? "Near zero" : `${o.miles} mi`);
  const falls = [o.snow && (o.snow < .5 ? "light snow" : o.snow > .9 ? "heavy snow" : "snow"), o.rain && (o.rain < .5 ? "light rain" : o.rain > .9 ? "heavy rain" : "rain"), o.blow && "blowing snow"].filter(Boolean).join(", ");
  if (falls) say("Falling", falls[0].toUpperCase() + falls.slice(1));
  say("Snow", `${Math.round(c.snowTop / .0254)} in at the summit${maps.snow?.dates.length ? `. Pattern seen ${new Date(maps.snow.dates[0].day).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}` : ""}`);
  const r = maps.rain, spot = rainAt(state.x, state.n), wet = r?.rate.some((q) => q > 0);
  if (r) say("Radar", `${spot?.rate > 0 ? `${(spot.rate / 25.4).toFixed(2)} in an hour here` : wet ? "Dry here" : "Dry all around"}, ${clockOnly(r.time)}`);
  $("key").hidden = !(on.radar && wet);
  $("mark").style.display = o.dir != null && o.mph >= 1 ? "" : "none"; $("mark").setAttribute("transform", `rotate(${o.dir ?? 0})`);
  $("facts").replaceChildren(...facts.flatMap(([k, v]) => { const a = document.createElement("dt"), b = document.createElement("dd"); a.textContent = k; b.textContent = v; return [a, b]; }));
}
async function readWeather() {
  lastRead = Date.now();
  try { reads = await readings(); document.body.dataset.weather = reads.summit.length; }
  catch (e) { console.error(e); if (!reads) note("The summit report did not load. It will try again."); lastRead -= 9 * 6e4; }
  applyWeather();
}
function setLive(v) { live = v; if (v && !reads) readWeather(); applyWeather(); }
const paintOn = () => { land.raining.value = maps.rain && on.radar && live ? 1 : 0; document.querySelectorAll("[data-show]").forEach((b) => b.setAttribute("aria-pressed", on[b.dataset.show])); };
const flip = (k) => { on[k] = !on[k]; showWeather(); };
function weatherControls() {
  document.querySelectorAll("[data-show]").forEach((b) => { b.onclick = () => flip(b.dataset.show); });
  $("season").onclick = () => { setLive(!live); $("season").blur(); };
  $("skyfold").onclick = () => $("skyfold").setAttribute("aria-expanded", !$("sky").classList.toggle("folded"));
  $("when").oninput = () => { const h = +$("when").value; when = h > -.1 ? null : Date.now() + h * 36e5; $("ago").textContent = when ? clockOnly(when) : "Now"; applyWeather(); };
  $("when").addEventListener("pointerup", () => $("when").blur());
  setInterval(() => { if (!live) return; if (Date.now() - lastRead > 10 * 6e4) readWeather(); else applyWeather(); }, 20000);
}

async function start() {
  const t0 = performance.now(), mark = (k) => { document.body.dataset[k] = ((performance.now() - t0) / 1000).toFixed(1); };
  say("Reading the range");
  const range = osmBox(); coverage().then((f) => { covered = f; if (levelAt(0)) paintCover(); }).catch(console.error); range.catch(() => {});
  const [g, img, map] = await Promise.all([heights(LEVELS[1].half, LEVELS[1].n), photo(LEVELS[1].half, LEVELS[1].px), Promise.any([range, osmNear()])]);
  setLevel(1, g, img, scene, renderer); wanted[1] = [0, 0];
  me = person();
  const fan = [0, 0, 0], ix = [];
  for (let i = 0; i <= 16; i++) { const a = (i / 16 - .5) * 72 * RAD; fan.push(Math.sin(a) * 9, 0, -Math.cos(a) * 9); if (i) ix.push(0, i, i + 1); }
  me.cone.geometry.setAttribute("position", new THREE.Float32BufferAttribute(fan, 3)); me.cone.geometry.setIndex(ix);
  for (const f of map) known.set(f.id, f);
  useMap(map);
  // Begin on Crawford Path by the lower lake, facing Mount Washington across the water, with the range laid out ahead from above
  const at = net.names.includes("Crawford Path") ? net.byName("Crawford Path") : net.trail(net.edges[0]), look = -45 * RAD;
  state.yaw = look; state.pitch = -.34; jump(...at.at(at.nearest(64.5, 3.3).s), look);
  me.position.set(state.x, ground(state.x, state.n), -state.n);
  overCam.position.copy(me.position).add(new THREE.Vector3(-860, 666, 1370));
  orbit.target.copy(overCam.position).sub(new THREE.Vector3().setFromSphericalCoords(2100, 1.25, -33.6 * RAD));
  controls(); if (WEATHER) weatherControls(); setLive(WEATHER); layout();
  setInterval(() => { if (still) draw(); }, 20000); // one frame, to show what has come in
  wake(); draw(); mark("drawn");
  range.then((all) => {
    if (all !== map) merge(all);
    mark("range"); document.body.dataset.trails = net.names.length;
    fetching = true; // one at a time: these servers are shared
    osmBox(AROUND).then((more) => { boxes.push(AROUND); merge(more); mark("around"); document.body.dataset.trails = net.names.length; }).catch(console.error).finally(() => { fetching = false; });
  }).catch((e) => { console.error(e); note("Only the trails near the lakes loaded. Reload to try for the rest."); });
}
start().catch((e) => { console.error(e); say(`Could not load the scene. ${e.message}. Reload to try again.`); });
