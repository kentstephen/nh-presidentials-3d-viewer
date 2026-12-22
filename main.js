import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Reflector } from "three/addons/objects/Reflector.js";
import { heights, photo, osmNear, osmRange, lidar } from "./data.js";
import { network, dense, smooth, angle, Line } from "./trails.js";

const $ = (id) => document.getElementById(id);
const EYE = 1.7, NEAR = 384, MID = 1536, FAR = 12288, N = 769;
const AOI = { w: -6550, e: 7000, s: -6530, n: 9560 }; // the mapped area, meters from the lakes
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
scene.add(sun, new THREE.HemisphereLight(0xdcebfa, 0x8a8470, 1.7));
const time = { value: 0 };

const NOISE = `
float h21(vec2 p){uvec2 q=uvec2(ivec2(p))*uvec2(1597334673u,3812015801u);return float((q.x^q.y)*1597334673u)/4294967295.;}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*vn(p);p=p*2.03+17.1;a*=.5;}return s;}`;

const sky = new THREE.Mesh(new THREE.SphereGeometry(40000, 48, 24), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, depthTest: false, uniforms: { sun: { value: SUN }, haze: { value: HAZE }, time },
  vertexShader: `varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader: `varying vec3 d;uniform vec3 sun,haze;uniform float time;${NOISE}
  void main(){vec3 v=normalize(d);float u=max(v.y,0.);vec3 c=mix(haze,vec3(.10,.27,.56),pow(u,.55));
  float k=smoothstep(.48,.78,fbm(v.xz/(u+.12)*1.3+time*.004))*smoothstep(.02,.22,u);c=mix(c,vec3(.95),k*.85);
  c+=vec3(1.,.85,.6)*pow(max(dot(v,sun),0.),400.)*.8;gl_FragColor=vec4(c,1.);
  #include <colorspace_fragment>
  }` }));
sky.renderOrder = -10; sky.frustumCulled = false;
scene.add(sky);

const overCam = new THREE.PerspectiveCamera(42, 1, 5, 90000);
overCam.layers.enable(OVER);
const eyeCam = new THREE.PerspectiveCamera(60, 1, 0.3, 90000);
eyeCam.layers.enable(GROUND); eyeCam.rotation.order = "YXZ";
const orbit = new OrbitControls(overCam, $("over"));
Object.assign(orbit, { maxPolarAngle: 1.25, minDistance: 60, maxDistance: 9000, enableDamping: true });

// Coarser ground steps aside where finer ground is showing: holes are (x, z, half size, cell)
const holes = { far: [new THREE.Vector4(), new THREE.Vector4()], mid: [new THREE.Vector4(), new THREE.Vector4()] };
function terrain(g, img, hole, drop) {
  const { n, half, step, z, cx, cn } = g, pos = new Float32Array(n * n * 3), uv = new Float32Array(n * n * 2), idx = new Uint32Array((n - 1) * (n - 1) * 6);
  for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++, o++) {
    const x = cx + i * step - half, q = j * step - half - cn;
    pos[o * 3] = x; pos[o * 3 + 1] = z[o] - (drop ? drop(x, -q) : 0); pos[o * 3 + 2] = q;
    uv[o * 2] = i / (n - 1); uv[o * 2 + 1] = 1 - j / (n - 1);
  }
  for (let j = 0, k = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const a = j * n + i;
    idx[k++] = a; idx[k++] = a + n; idx[k++] = a + 1; idx[k++] = a + 1; idx[k++] = a + n; idx[k++] = a + n + 1;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1)); geo.computeVertexNormals();
  // ImageBitmaps ignore flipY, so flip through the texture transform
  const tex = new THREE.Texture(img);
  tex.flipY = false; tex.repeat.y = -1; tex.offset.y = 1;
  tex.wrapT = THREE.ClampToEdgeWrapping; tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy(); tex.needsUpdate = true;
  const mat = new THREE.MeshLambertMaterial({ map: tex });
  mat.customProgramCacheKey = () => hole ? "coarse" : "fine";
  mat.onBeforeCompile = (s) => { // rock and grass grain close to the eye, where the photo runs out
    if (hole) s.uniforms.hole = { value: hole };
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 wp;" + (hole ? "uniform vec4 hole[2];" : ""))
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nwp=position;" + (hole ? "for(int i=0;i<2;i++){vec2 h=abs(wp.xz-hole[i].xy);if(max(h.x,h.y)<hole[i].z)transformed.y-=hole[i].w*.6;}" : ""));
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 wp;" + (hole ? "uniform vec4 hole[2];" : "") + NOISE)
      .replace("#include <map_fragment>", `${hole ? "for(int i=0;i<2;i++){vec2 h=abs(wp.xz-hole[i].xy);if(max(h.x,h.y)<hole[i].z-hole[i].w*1.5)discard;}" : ""}
      #include <map_fragment>
      float dist=length(wp-cameraPosition),near=1.-smoothstep(15.,90.,dist);
      if(near>0.){vec2 q=wp.xz+wp.y*vec2(.7,.5);
      float g=fbm(q*2.3),f=fbm(q*13.),c=smoothstep(.0,.09,abs(fbm(q*1.6+9.)-.5));
      float fine=1.-smoothstep(4.,28.,dist);
      diffuseColor.rgb*=mix(1.,(.5+1.*g)*mix(1.,.35+1.35*f,.75)*mix(.72,1.,c),near)*mix(1.,.72+.56*vn(q*70.),fine);}`);
  };
  const m = new THREE.Mesh(geo, mat);
  m.frustumCulled = false;
  return m;
}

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
      name: "Lake", uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, time: { value: 0 }, mirror: { value: 0 } },
      vertexShader: `uniform mat4 textureMatrix;varying vec4 r;varying vec3 w;
      #include <common>
      void main(){r=textureMatrix*vec4(position,1.);w=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
      fragmentShader: `uniform sampler2D tDiffuse;uniform float time,mirror;varying vec4 r;varying vec3 w;${NOISE}
      void main(){
      vec3 v=cameraPosition-w;float d=length(v);v/=d;vec2 p=w.xz*1.7;
      vec2 rip=vec2(fbm(p+time*.35)-.5,fbm(p.yx*1.2-time*.3)-.5)*(1.-smoothstep(10.,110.,d));
      vec3 n=normalize(vec3(rip.x*.16,1.,rip.y*.16));
      vec3 ref=mirror>.5?texture2D(tDiffuse,r.xy/r.w+rip*vec2(.03,.07)).rgb:vec3(.16,.30,.48);
      float f=.03+.97*pow(1.-max(dot(n,v),0.),4.);
      gl_FragColor=vec4(mix(vec3(.018,.045,.05),ref,clamp(f+.12,0.,1.)),1.);
      #include <colorspace_fragment>
      }`,
    },
  });
  water.rotation.x = -Math.PI / 2; water.position.y = y;
  const draw = water.onBeforeRender;
  water.onBeforeRender = (...a) => {
    // From above a lake mirrors open sky, so only the ground view needs the second drawing
    water.material.uniforms.mirror.value = a[2] === eyeCam ? 1 : 0;
    if (a[2] !== eyeCam) return;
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
    s.uniforms.grow = grow;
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
const drop = (m) => { if (!m) return; m.removeFromParent(); m.traverse((o) => { o.geometry?.dispose(); if (o.material && o.material !== splat) { o.material.map?.dispose(); o.material.dispose(); } o.getRenderTarget?.().dispose(); }); };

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

let net, features = [], here, far, mid, detail; // here: the named trail the slider covers
const ground = (x, n) => (detail?.grid.has(x, n) ? detail.grid : mid?.has(x, n) ? mid : far).at(x, n);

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
  const top = (x, n) => { let s = 0, w = 0; for (const p of pts) { const q = 1 / ((p[0] - x) ** 2 + (p[1] - n) ** 2 + .15) ** 2; s += q * p[2]; w += q; } return s / w; };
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
    group.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide })));
  }
}

let splat;
function addPoints(a, { grid, surface, lakes, huts, mesh, clouds }) {
  const pos = [], tall = [];
  for (let i = 0; i < a.length; i += 4) {
    const x = a[i], n = a[i + 1], z = a[i + 2], c = a[i + 3], h = z - grid.at(x, n);
    if (c === 7 || c === 18 || h > 25) continue;
    const hit = huts.find((r) => x > r.box[0] - 1 && x < r.box[1] + 1 && n > r.box[2] - 1 && n < r.box[3] + 1);
    if (hit) { hit.points.push([x, n, z]); if (inside(x, n, hit.ring)) continue; }
    if (h < .25 || lakes.some((l) => inside(x, n, l.ring))) continue;
    const o = Math.round(NEAR - n + grid.cn) * N + Math.round(x - grid.cx + NEAR);
    surface[o] = Math.max(surface[o], h);
    if (h < .6) continue; // low returns are rocks and turf: they shape the ground instead (see roughen)
    // One return stands for a tuft: fill around it and down toward the ground
    for (let k = 0; k < 4; k++) {
      const r = k ? .32 : 0, f = k ? 1 - k * .24 : 1;
      pos.push(x + (Math.random() - .5) * 2 * r, z - h * (1 - f), -n + (Math.random() - .5) * 2 * r); tall.push(h * f);
    }
  }
  if (!pos.length) return 0;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("tall", new THREE.Float32BufferAttribute(tall, 1));
  splat ||= new THREE.ShaderMaterial({
    uniforms: { map: { value: null }, mid: { value: new THREE.Vector2() }, px: { value: 1 }, extent: { value: NEAR }, haze: { value: HAZE } },
    vertexShader: `attribute float tall;uniform sampler2D map;uniform float px,extent;uniform vec2 mid;varying vec3 c;varying float d;
    #include <common>
    void main(){vec4 m=modelViewMatrix*vec4(position,1.);d=-m.z;
    c=texture2D(map,(position.xz-mid+extent)/(2.*extent)).rgb*(.42+.6*smoothstep(0.,2.,tall));
    gl_Position=projectionMatrix*m;gl_PointSize=distance(position,cameraPosition)<1.6?0.:clamp(px*.42/max(d,.1),1.5,110.);
    }`,
    fragmentShader: `varying vec3 c;varying float d;uniform vec3 haze;${NOISE}
    void main(){vec2 q=gl_PointCoord*2.-1.;float r=length(q);
    if(r>.25+.75*vn(q*7.+c.xy*90.+50.))discard;
    gl_FragColor=vec4(mix(c*(1.18-.4*q.y-.25*r),haze,1.-exp(-d*d*2.5e-9)),1.);
    #include <colorspace_fragment>
    }`,
  });
  clouds.add(new THREE.Points(g, splat));
  return tall.length / 4;
}

// Lift the smoothed bare ground by the low lidar returns, so boulders are part of it. Trails stay clear.
function roughen({ mesh, surface, grid, lakes }, lines) {
  const p = mesh.geometry.attributes.position, clear = new Uint8Array(N * N);
  for (const l of [...lines, ...lakes.map((q) => q.ring)]) for (const [x, n] of dense(l, 1)) {
    const i = Math.round(x - grid.cx + NEAR), j = Math.round(NEAR - n + grid.cn);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (i + a >= 0 && i + a < N && j + b >= 0 && j + b < N) clear[(j + b) * N + i + a] = 1;
  }
  for (let o = 0; o < N * N; o++) if (surface[o] && !clear[o]) p.array[o * 3 + 1] += Math.min(surface[o], .9) * .8;
  p.needsUpdate = true; mesh.geometry.computeVertexNormals();
}

const middle = (g) => [g.reduce((a, p) => a + p[0], 0) / g.length, g.reduce((a, p) => a + p[1], 0) / g.length];
const inBox = (l, cx, cn, half) => l.some(([x, n]) => Math.max(Math.abs(x - cx), Math.abs(n - cn)) < half);

// Fine ground, water, huts and lidar in a square around the person
let turn = 0, asked = null, midAsked = null, trouble = 0;
async function loadDetail(cx, cn) {
  const id = ++turn;
  asked = [cx, cn];
  say("Reading the ground here");
  try {
    if (!mid || Math.max(Math.abs(cx - mid.cx), Math.abs(cn - mid.cn)) > MID - NEAR - 200) loadMid(cx, cn);
    const [grid, img] = await Promise.all([heights(NEAR, N, cx, cn), photo(NEAR, 2560, cx, cn)]);
    if (id !== turn) return;
    fitTrails(img, cx, cn);
    const d = { grid, group: new THREE.Group(), clouds: new THREE.Group(), surface: new Float32Array(N * N), points: 0 };
    d.lakes = features.filter((f) => f.tags.natural === "water" && f.geom.length > 3 && f.geom.every(([x, n]) => grid.has(x, n))).map((f) => {
      const shore = dense(f.geom, 1).map(([x, n]) => grid.at(x, n)).sort((a, b) => a - b);
      return { ring: f.geom, y: shore[Math.floor(shore.length * .15)] + .05 };
    });
    d.huts = features.filter((f) => f.tags.building && f.geom.length > 3 && f.geom.every(([x, n]) => grid.has(x, n))).map((f) => {
      const xs = f.geom.map((p) => p[0]), ns = f.geom.map((p) => p[1]);
      return { ring: f.geom.slice(0, -1), box: [Math.min(...xs), Math.max(...xs), Math.min(...ns), Math.max(...ns)], points: [] };
    });
    d.mesh = terrain(grid, img, null, d.lakes.length ? (x, n) => { const l = d.lakes.find((q) => inside(x, n, q.ring)); return l ? Math.max(0, grid.at(x, n) - l.y + .7) : 0; } : null);
    d.group.add(d.mesh, d.clouds);
    d.lakes.forEach((l) => lake(l.ring, l.y, d.group));
    d.clouds.visible = $("pts").getAttribute("aria-pressed") === "true";
    const lines = net.edges.map((e) => e.pts).filter((l) => inBox(l, cx, cn, NEAR));
    const show = () => {
      if (detail === d) return;
      drop(detail?.group); detail = d; scene.add(d.group);
      holes.mid[0].set(cx, -cn, NEAR, 1.5); holes.far[1].set(cx, -cn, NEAR, 1.5);
      const paint = strip(lines.map((l) => l.filter(([x, n]) => grid.has(x, n))).filter((l) => l.length > 1), 0xffe27a, .55, .06, GROUND, .35, 1);
      paint.drape((x, n) => grid.at(x, n)); d.group.add(paint);
      drapeAll();
    };
    // Keep the old square while the person is still on it; otherwise show the new ground bare, then fill it
    if (!detail?.grid.has(state.x, state.n)) show();
    const res = await lidar(NEAR - 1, cx, cn, (pts, done, total) => {
      if (id !== turn) return;
      if (pts) d.points += addPoints(pts, d);
      say(`Reading lidar: ${done} of ${total} tiles`);
      if (!detail?.grid.has(state.x, state.n)) show();
    });
    if (id !== turn) return;
    roughen(d, lines);
    d.huts.forEach((h) => hut(h.ring, h.points, (x, n) => grid.at(x, n), d.group));
    show();
    say(res.failed ? `${res.failed} of ${res.total} lidar tiles did not load here.` : "");
    Object.assign(document.body.dataset, { ready: +(document.body.dataset.ready || 0) + 1, points: d.points, tiles: res.total, failed: res.failed });
  } catch (e) {
    if (id !== turn) return;
    console.error(e); say(`The fine ground here did not load (${e.message}). Trying again.`);
    asked = null; trouble = performance.now() + 5000;
  }
}
// Hand-mapped trails move onto the path the photo shows, and the person with them
function fitTrails(img, cx, cn) {
  const size = img.width, c = new OffscreenCanvas(size, size).getContext("2d", { willReadFrequently: true });
  c.drawImage(img, 0, 0);
  const px = c.getImageData(0, 0, size, size).data, gray = new Float32Array(size * size), e = state.edge, part = e && state.s / e.len;
  for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3;
  if (!net.fit({ gray, size, half: NEAR, cx, cn })) return;
  if (e) { state.s = part * e.len; [state.x, state.n] = e.at(state.s); }
  drop(trailPaint); overStrips.add(trailPaint = paintTrails());
  tags.forEach((t) => { if (t.line) t.line = net.byName(t.el.textContent); });
  const q = e || (here && net.near(...here.at(0), 20)?.edge); here = null;
  if (q) setTrail(net.trail(q));
}
let trailPaint;
const paintTrails = () => { const m = strip(net.edges.map((e) => e.pts), 0xffe27a, 1, 0, OVER, .95, 4); m.drape(); return m; };
let midMesh;
async function loadMid(cx, cn) {
  if (midAsked && midAsked[0] === cx && midAsked[1] === cn) return;
  const key = midAsked = [cx, cn];
  try {
    const [g, img] = await Promise.all([heights(MID, 513, cx, cn), photo(MID, 2560, cx, cn)]);
    if (key !== midAsked) return;
    drop(midMesh); mid = g; scene.add(midMesh = terrain(g, img, holes.mid));
    holes.far[0].set(cx, -cn, MID, 25);
    drapeAll();
  } catch (e) { console.error(e); if (key === midAsked) midAsked = null; }
}

const overStrips = new THREE.Group();
let chosen;
scene.add(overStrips);
function drapeAll() { if (!far) return; overStrips.children.forEach((m) => m.drape()); drapeTags(); }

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
  $("pair").setAttribute("aria-pressed", v === "both"); document.body.classList.toggle("paired", v === "both" && !tallScreen);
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
  Object.assign(state, { x: Math.min(Math.max(x, AOI.w), AOI.e), n: Math.min(Math.max(n, AOI.s), AOI.n), edge: null, free: 0, lean: undefined });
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
    if (wet(x, n) || x < AOI.w || x > AOI.e || n < AOI.s || n > AOI.n) return false;
    state.x = x; state.n = n; state.free -= d;
    if (state.free <= 0) snap(1.5 + d, heading);
    return true;
  }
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
  if (splat && detail) { splat.uniforms.map.value = detail.mesh.material.map; splat.uniforms.mid.value.set(detail.grid.cx, -detail.grid.cn); }
  if (splat) splat.uniforms.px.value = r.height * renderer.getPixelRatio() * cam.projectionMatrix.elements[5] / 2;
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

let last = 0, slid = 0, quiet = 0, me;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, .1);
  last = now; time.value = now / 1000;
  const k = state.keys, on = (a, b) => k.has(a) || k.has(b) ? 1 : 0;
  const go = on("w", "arrowup") - on("s", "arrowdown"), turnBy = (on("a", "arrowleft") - on("d", "arrowright")) * dt * 1.6;
  state.yaw += turnBy; state.eye += turnBy;
  if (go || state.walking) {
    const hold = state.walking && !go, back = go < 0 ? Math.PI : 0;
    const way = hold && state.edge ? state.edge.yaw(state.s, state.dir) : state.yaw + back;
    const slope = (ground(state.x - Math.sin(way) * 3, state.n + Math.cos(way) * 3) - ground(state.x, state.n)) / 3;
    const mps = 6 * Math.exp(-3.5 * Math.abs(slope + .05)) / 3.6 * (state.edge ? 1 : .6); // Tobler's hiking pace, slower off trail
    const moved = advance(Math.max(mps, .25) * state.pace * dt, state.yaw + back, hold);
    if (!moved && state.walking) { walk(false); note(state.edge ? "The trail ends here" : "Water ahead"); }
    // with the arrows, the eyes settle toward the trail
    if (go && state.edge && !turnBy) state.yaw += angle(state.edge.yaw(state.s, state.dir) + back, state.yaw) * Math.min(dt * 2, 1);
  }
  state.eye += angle(state.yaw, state.eye) * Math.min(dt * 9, 1);
  const { x, n } = state, y = ground(x, n);
  // fine ground follows, once a jump or a drag has settled
  if (now - quiet > 250 && now > trouble && (!asked || Math.max(Math.abs(x - asked[0]), Math.abs(n - asked[1])) > 170)) loadDetail(Math.round(x), Math.round(n));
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
  const away = overCam.position.distanceTo(me.position), size = away * .011;
  me.children.forEach((c) => c.scale.setScalar(size));
  me.cone.rotation.y = state.eye;
  overStrips.children.forEach((m) => { m.grow.value = away * (m === chosen ? .0024 : .0013); });
  const az = orbit.getAzimuthalAngle() / RAD;
  if (Math.abs(az - (state.az ?? 999)) > .1) {
    state.az = az; $("dial").setAttribute("transform", `rotate(${az})`);
    document.querySelectorAll("#dial text").forEach((t) => t.setAttribute("transform", `rotate(${-az})`)); // letters stay upright
  }
  $("gaze").setAttribute("transform", `rotate(${-state.eye / RAD})`);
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
  for (let t = 5; t < 25000; t += Math.max(1, t * .002)) {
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
    }).filter((h) => h.x > AOI.w && h.x < AOI.e && h.n > AOI.s && h.n < AOI.n)];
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
const view = (v) => { state.view = v; if (v !== "both") single = v; layout(); };
function controls() {
  const toggleWalk = () => {
    if (!state.walking && state.edge) state.dir = Math.abs(angle(state.edge.yaw(state.s, 1), state.yaw)) < Math.PI / 2 ? 1 : -1;
    walk(!state.walking);
  };
  const paces = document.querySelectorAll("[data-pace]"), pace = (n) => { state.pace = n; paces.forEach((b) => b.setAttribute("aria-pressed", +b.dataset.pace === n)); };
  paces.forEach((b) => { b.onclick = () => pace(+b.dataset.pace); }); pace(state.pace);
  $("pair").onclick = () => view(state.view === "both" ? single : "both");
  $("labels").onclick = () => $("labels").setAttribute("aria-pressed", !document.body.classList.toggle("no-labels"));
  $("hide").onclick = () => $("hide").setAttribute("aria-pressed", document.body.classList.toggle("hide-cards"));
  $("fold").onclick = () => $("fold").setAttribute("aria-expanded", !$("card").classList.toggle("folded"));
  new ResizeObserver(() => document.documentElement.style.setProperty("--rcol", $("tools").offsetWidth + "px")).observe($("tools"));
  const press = { f: full, p: $("pair").onclick, l: $("labels").onclick, t: () => $("pts").click(), h: $("hide").onclick, " ": toggleWalk, "/": () => $("find").focus() };
  search();
  document.querySelectorAll("[data-view]").forEach((b) => { b.onclick = () => view(b.dataset.view); });
  $("walk").onclick = toggleWalk;
  $("pts").onclick = () => { const v = $("pts").getAttribute("aria-pressed") !== "true"; $("pts").setAttribute("aria-pressed", v); if (detail) detail.clouds.visible = v; };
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

async function start() {
  const t0 = performance.now(), mark = (k) => { document.body.dataset[k] = ((performance.now() - t0) / 1000).toFixed(1); };
  say("Reading the range");
  const range = osmRange(); range.catch(() => {});
  const [g, img, map] = await Promise.all([heights(FAR, 513), photo(FAR, 2048, 0, 0, true), Promise.any([range, osmNear()])]);
  far = g; scene.add(terrain(g, img, holes.far));
  me = person();
  const fan = [0, 0, 0], ix = [];
  for (let i = 0; i <= 16; i++) { const a = (i / 16 - .5) * 72 * RAD; fan.push(Math.sin(a) * 9, 0, -Math.cos(a) * 9); if (i) ix.push(0, i, i + 1); }
  me.cone.geometry.setAttribute("position", new THREE.Float32BufferAttribute(fan, 3)); me.cone.geometry.setIndex(ix);
  useMap(map);
  // Begin on Crawford Path where it passes the upper lake
  const water = features.find((f) => f.tags.name === "Upper Lake of the Clouds"), path = net.names.includes("Crawford Path") ? net.byName("Crawford Path") : net.trail(net.edges[0]);
  const c = water ? middle(water.geom) : [0, 0], q = path.nearest(...c), p = path.at(q.s);
  state.yaw = Math.atan2(-(c[0] - p[0]), c[1] - p[1]); jump(...p);
  me.position.set(state.x, ground(state.x, state.n), -state.n);
  orbit.target.copy(me.position); overCam.position.copy(me.position).add(new THREE.Vector3(0, 430, 330));
  controls(); layout(); requestAnimationFrame(frame); mark("drawn");
  range.then((all) => {
    if (all !== map) {
      const old = [state.yaw, state.eye]; useMap(all); [state.yaw, state.eye] = old;
      asked = null; // redo the fine ground with every trail and lake on it
    }
    mark("range"); document.body.dataset.trails = net.names.length;
  }).catch((e) => { console.error(e); note("Only the trails near the lakes loaded. Reload to try for the rest."); });
}
start().catch((e) => { console.error(e); say(`Could not load the scene. ${e.message}. Reload to try again.`); });
