// What is between the eye and the ground: a layer of cloud at its real height, light by the hour, and falling or blowing snow.
import * as THREE from "three";
import { NOISE, uniforms as land } from "./ground.js";

export const air = {
  deck: { value: new THREE.Vector4() }, // underside, top, how much of the sky it covers, thickness per meter
  cloud: { value: new THREE.Color(1, 1, 1) }, shine: { value: new THREE.Color(1, 1, 1) }, // color of cloud; light on things drawn without lamps
  drift: { value: new THREE.Vector2() }, downwind: { value: new THREE.Vector2(1, 0) },
  snow: { value: new THREE.Vector4() }, // depth in the valley and at the summit, winter color 0 to 1, blowing 0 to 1
  ice: { value: 0 }, clock: { value: 0 }, above: land.above,
};
export const AIR = `
uniform vec4 deck;uniform vec3 cloud;uniform vec2 drift;
// Color and share of cloud between the eye and a point: the length of the line inside the layer
vec4 veil(vec3 p,float over){
  if(deck.z<=0.)return vec4(0.);
  if(over>0.){ // from overhead the map stays readable: ground inside the cloud turns pale, ground under it a little
    float w=(fbm((p.xz+drift)/420.)-.5)*90.,in_=smoothstep(deck.x-25.,deck.x+45.,p.y+w)*(1.-smoothstep(deck.y-45.,deck.y+25.,p.y+w));
    return vec4(cloud,deck.z*max(in_*.62,.2*(1.-smoothstep(deck.x-60.,deck.x+20.,p.y+w))));
  }
  vec3 c=cameraPosition,r=p-c;float dy=abs(r.y)<.01?.01:r.y,d=length(r);
  float a=(deck.x-c.y)/dy,b=(deck.y-c.y)/dy,t=clamp(min(a,b),0.,1.);
  vec2 q=(c+r*t).xz+drift;
  float far=smoothstep(9000.,42000.,d*t),heave=t>0.?(fbm(q/620.)-.5)*min((deck.y-deck.x)*.8,190.)*(1.-far):0.;
  b=(deck.y+heave-c.y)/dy;a=(deck.x+heave*.4-c.y)/dy;
  float t0=clamp(min(a,b),0.,1.),t1=clamp(max(a,b),0.,1.),gap=deck.z>.95||t<=0.?1.:smoothstep(.93-deck.z,1.2-deck.z,fbm(q/1500.)+.12*far);
  float k=1.-exp(-(t1-t0)*d*deck.w*gap);
  float puff=t>0.?mix(.72+.5*fbm(q/260.+7.),1.,far):1.;
  return vec4(cloud*puff,k);
}`;
// Add the cloud to one of three.js's own materials
export function airy(s) {
  Object.assign(s.uniforms, air);
  s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 airAt;").replace("#include <project_vertex>", `#include <project_vertex>
    vec4 airW=vec4(transformed,1.);
    #ifdef USE_INSTANCING
    airW=instanceMatrix*airW;
    #endif
    airAt=(modelMatrix*airW).xyz;`);
  const f = s.fragmentShader, own = f.includes(NOISE), head = "\nvarying vec3 airAt;"; // the ground brings its own noise
  s.fragmentShader = (own ? f.replace(NOISE, NOISE + head + AIR) : f.replace("#include <common>", `#include <common>${head}uniform float above;${NOISE}${AIR}`))
    .replace("#include <opaque_fragment>", "#include <opaque_fragment>\n{vec4 v=veil(airAt,above);gl_FragColor.rgb=mix(gl_FragColor.rgb,v.rgb,v.a);}");
}

// Flakes or drops around the eye, each a short streak along its path so wind shows as slant and speed
const N = 7000, SIZE = 26;
export function weatherfall(layer) {
  const seed = new Float32Array(N * 6), end = new Float32Array(N * 2);
  for (let i = 0; i < N; i++) { const s = [Math.random(), Math.random(), Math.random()]; seed.set(s, i * 6); seed.set(s, i * 6 + 3); end[i * 2 + 1] = 1; }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(seed, 3)); g.setAttribute("end", new THREE.BufferAttribute(end, 1));
  const u = { moved: { value: new THREE.Vector3() }, speed: { value: new THREE.Vector3() }, amount: { value: 0 }, rain: { value: 0 }, low: { value: 0 }, floor: { value: 0 }, shine: air.shine };
  const m = new THREE.LineSegments(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: u,
    vertexShader: `attribute float end;uniform vec3 moved,speed;uniform float amount,low,floor;varying float a;
    void main(){float id=fract(position.x*91.7+position.z*37.1);vec3 S=vec3(${SIZE}.);
    vec3 p=mod(position*S+moved*(.8+.4*id)-cameraPosition,S)-S*.5;
    bool drift=id<low; // blowing snow hugs the ground
    if(drift)p.y=floor-cameraPosition.y+position.y*position.y*2.6;
    p+=cameraPosition;vec3 v=speed;if(drift)v.y*=.1;p-=v*end*.022;
    float d=distance(p,cameraPosition);a=(drift||fract(id*13.)<amount?1.:0.)*(1.-smoothstep(8.,13.,d))*smoothstep(.5,1.6,d)*(1.-.75*end);
    gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}`,
    fragmentShader: `uniform vec3 shine;uniform float rain;varying float a;void main(){if(a<=0.)discard;gl_FragColor=vec4(mix(vec3(.97),vec3(.55,.62,.7),rain)*shine,a*mix(.85,.4,rain));
    #include <colorspace_fragment>
    }` }));
  m.layers.set(layer); m.frustumCulled = false; m.renderOrder = 8; m.visible = false; m.u = u;
  return m;
}
