// Lidar returns drawn as foliage: a sprig facing the eye, lit by which side of the crown it is on, colored from the photo.
import * as THREE from "three";
import { uniforms as land, GLSL, NOISE } from "./ground.js";
import { air, airy, AIR } from "./air.js";
import { shade, SHADE } from "./shade.js";

// Four clumps of foliage drawn once: many small needled twigs, back ones darker. Red is brightness, alpha is shape.
function sprigs() {
  const S = 512, c = document.createElement("canvas"), g = c.getContext("2d");
  c.width = c.height = S * 2; g.lineCap = "round";
  let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let v = 0; v < 4; v++) {
    const ox = (v % 2 + .5) * S, oy = ((v >> 1) + .5) * S, twigs = 74;
    for (let k = 0; k < twigs; k++) {
      const r = Math.sqrt(rnd()) * S * .36, th = rnd() * 6.283, x0 = ox + Math.cos(th) * r, y0 = oy + Math.sin(th) * r;
      const a = th + (rnd() - .5) * 1.7, len = S * (.07 + rnd() * .06), bend = (rnd() - .5) * .9, tone = 70 + 130 * (k / twigs) + rnd() * 30;
      for (let t = 0; t < 1; t += .06) {
        const d = a + bend * t, x = x0 + Math.cos(d) * len * t, y = y0 + Math.sin(d) * len * t, l = S * .026 * (1.2 - t * .7);
        for (const s of [-1, 1]) {
          const e = d + s * (.6 + rnd() * .5), b = Math.min(255, Math.round(tone * (.8 + .3 * t) + rnd() * 25));
          g.strokeStyle = `rgb(${b},${b},${b})`; g.lineWidth = 1.7 + rnd() * 1.5;
          g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(e) * l, y + Math.sin(e) * l); g.stroke();
        }
      }
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}

const shared = { px: { value: 1 }, haze: { value: new THREE.Color() }, thick: { value: 5e-5 }, sun: { value: new THREE.Vector3() }, ring: { value: new THREE.Vector4() }, grow: { value: 1 } };
export const RING = shared.ring; // the outer ring as (x, z, half, band)
let sprig;
const make = (kind) => new THREE.ShaderMaterial({
  alphaToCoverage: true, uniforms: { ...land, ...air, ...shade, ...shared, sprig: { value: sprig ||= sprigs() } }, defines: { [kind]: 1 },
  vertexShader: `attribute vec4 aux,nrm;uniform float px,above,grow;uniform vec4 ring;uniform vec3 sun;uniform vec3 shine;uniform vec4 snow;varying vec3 c;varying vec3 v;varying float d;varying vec4 fogged;${GLSL}${NOISE}${AIR}${SHADE}
  void main(){
  vec4 m=modelViewMatrix*vec4(position,1.);d=-m.z;vec2 p=position.xz;float in3=inside(p,b3),size=aux.x*6.;
  gl_Position=projectionMatrix*m;
  // The near and wide sets trade places tuft by tuft across the edge of the fine square
  #ifdef FINE
  bool show=aux.z<=in3&&distance(position,cameraPosition)>1.3+size*.5;
  #elif defined(OUTER)
  bool show=aux.z>inside(p,b2)&&aux.z<=inside(p,ring);size*=2.4;
  #else
  bool show=aux.z>in3&&aux.z<=inside(p,b2);
  #endif
  float tall=aux.w*42.5,hard=step(.995,aux.w),up=smoothstep(1250.,1550.,position.y);
  if(hard<.5&&tall<mix(snow.x,snow.y,clamp((position.y-350.)/1560.,0.,1.)))show=false; // under the snow
  if(!show){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;return;}
  #ifdef OUTER
  vec3 photo=textureLod(m1,at(p,b1),0.).rgb;
  #else
  vec3 photo=mix(textureLod(m2,at(p,b2),1.5).rgb,textureLod(m3,at(p,b3),3.5).rgb,in3);
  #endif
  float lit=.5+.5*dot(normalize(nrm.xyz),sun);
  c=photo*(.62+.62*lit*lit)*(.84+.32*fract(aux.z*37.));
  // From above the photo already holds the light and shade; from the ground the crown's depth has to show
  c*=mix(aux.y,mix(aux.y,1.,.6),above);
  float gray=dot(c,vec3(.3,.6,.1)),cap=snow.z*smoothstep(.35,.9,normalize(nrm.xyz).y+.25*(fract(aux.z*71.)-.5));
  float high=above*smoothstep(900.,3500.,d); // from high up the woods take the cool tone of the ground around them
  c=mix(c,gray*mix(vec3(1.06,.98,.84),vec3(.80,1.,1.22),high),mix(.6,.95,high)*snow.z*(1.-hard)); // summer greens go dull
  c=mix(c,vec3(.8,.85,.92)*(.55+.45*aux.y),cap*mix(mix(.38,.3,high),.8,up)*step(.02,max(snow.x,snow.y))); // snow and rime on the upper side
  if(hard>.5)c=mix(vec3(dot(photo,vec3(.33))),vec3(.32),.5)*(.5+.7*lit);
  float s=px*size*grow/max(d,.1);gl_PointSize=clamp(s,1.6,420.);v=vec3(aux.z,hard,s);c*=shine*(1.-.55*beam*(1.-sunlit(position)));fogged=veil(position,above);
  }`,
  fragmentShader: `uniform sampler2D sprig;uniform vec3 haze;uniform float thick;varying vec3 c;varying vec3 v;varying float d;varying vec4 fogged;
  void main(){
  vec2 q=gl_PointCoord-.5;float r=length(q),a,lum=1.;
  if(v.y>.5)a=1.-smoothstep(.4,.5,r);
  else{
    float t=v.x*91.,k=floor(fract(v.x*53.)*4.);vec2 u=mat2(cos(t),sin(t),-sin(t),cos(t))*q;
    vec4 s=texture2D(sprig,(clamp(u,-.49,.49)+.5+vec2(mod(k,2.),floor(k/2.)))*.5);
    float leaf=clamp((s.a-.38)/max(fwidth(s.a),.001)+.5,0.,1.),far=1.-smoothstep(5.,14.,v.z);
    a=mix(leaf,1.-smoothstep(.36,.5,r),far);lum=mix(s.r/max(s.a,.05)*1.7,1.,far)*(1.08-.4*q.y);
  }
  if(a<.06)discard;
  gl_FragColor=vec4(mix(mix(c*lum,fogged.rgb,fogged.a),haze,1.-exp(-d*d*thick*thick)),a);
  #include <colorspace_fragment>
  }`,
});
const mats = {};
// Far away, many returns land on one pixel. Draw only as many as can be told apart, a little larger; their order is already random.
const GAP = { FINE: .8, WIDE: 3.4, OUTER: 10 }, APART = 1.8; // meters between returns; pixels between the ones drawn
function thin(renderer, scene, cam, g, mat) {
  const { center, radius } = g.boundingSphere, d = Math.max(cam.position.distanceTo(center) - radius, 1), n = g.attributes.position.count;
  const part = Math.min(Math.max((shared.px.value * GAP[this.kind] / d / APART) ** 2, .06), 1);
  g.setDrawRange(0, Math.ceil(n * part)); mat.uniforms.grow.value = 1 / Math.sqrt(part); mat.uniformsNeedUpdate = true;
}
const bark = new THREE.MeshLambertMaterial({ color: 0x5d5248 }), trunk = new THREE.CylinderGeometry(.35, 1, 1, 6, 1, true).translate(0, .5, 0);
bark.onBeforeCompile = airy;
export const keep = new Set([bark]); // materials shared between squares

// kind: FINE at the person's feet, WIDE over the 3 km square, OUTER beyond it
export function foliage({ chunks, trees }, kind, height, layer) {
  const g = new THREE.Group(), mat = mats[kind] ||= make(kind);
  keep.add(mat);
  for (const c of chunks) {
    const b = new THREE.BufferGeometry();
    b.setAttribute("position", new THREE.BufferAttribute(c.pos, 3));
    b.setAttribute("aux", new THREE.BufferAttribute(c.aux, 4, true)); b.setAttribute("nrm", new THREE.BufferAttribute(c.nrm, 4, true));
    b.computeBoundingSphere();
    const p = new THREE.Points(b, mat); p.kind = kind; p.onBeforeRender = thin; g.add(p);
  }
  if (trees?.length) {
    const n = trees.length / 3, m = new THREE.InstancedMesh(trunk, bark, n), t = new THREE.Matrix4();
    for (let i = 0; i < n; i++) { const [x, y, h] = trees.subarray(i * 3, i * 3 + 3), r = .05 + h * .009; t.makeScale(r, h * .86, r).setPosition(x, height(x, y) - .2, -y); m.setMatrixAt(i, t); }
    m.layers.set(layer); m.frustumCulled = false; g.add(m);
  }
  return g;
}
export function prepare(px, haze, thick, sun) { shared.px.value = px; shared.haze.value.copy(haze); shared.thick.value = thick; shared.sun.value.copy(sun); }
