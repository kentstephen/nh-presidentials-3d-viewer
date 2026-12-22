// Wind drawn as ribbons that ride it. Each keeps its last few positions, so a longer ribbon is a faster wind.
import * as THREE from "three";

export class Flow {
  // count ribbons, points in each, seconds between points, and the layer that sees them
  constructor(count, points, every, layer, order) {
    Object.assign(this, { count, points, every, since: 0, tick: 0, reach: 0 });
    this.past = new Float32Array(count * points * 3); this.vel = new Float32Array(count * 2); this.age = new Float32Array(count); this.span = new Float32Array(count); this.up = new Float32Array(count);
    const V = count * points * 2, g = this.geo = new THREE.BufferGeometry(), idx = [];
    for (const [k, n] of [["position", 3], ["along", 3], ["edge", 2]]) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(V * n), n).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i < count; i++) for (let j = 0; j < points - 1; j++) { const o = (i * points + j) * 2; idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); }
    g.setIndex(idx);
    this.u = { color: { value: new THREE.Color() }, wide: { value: .002 }, strength: { value: .8 } };
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: this.u,
      vertexShader: `attribute vec3 along;attribute vec2 edge;uniform float wide;varying float a;void main(){vec3 e=cameraPosition-position;float d=length(e);
      vec3 s=cross(along,e);s/=max(length(s),1e-5);a=edge.y;gl_Position=projectionMatrix*viewMatrix*vec4(position+s*edge.x*d*wide*(.35+.65*edge.y),1.);}`,
      fragmentShader: `uniform vec3 color;uniform float strength;varying float a;void main(){gl_FragColor=vec4(color,a*strength);
      #include <colorspace_fragment>
      }` }));
    this.mesh.layers.set(layer); this.mesh.frustumCulled = false; this.mesh.renderOrder = order;
    this.age.fill(1); // all begin anew
  }
  // place: { x, n, reach, pace, low, high }; wind(x, n) gives meters a second east and north; ground(x, n) a height
  step(dt, place, wind, ground) {
    const { count: C, points: P, past, vel, age, span, up } = this, { x, n, reach, pace, low, high } = place, keep = (this.since += dt) >= this.every;
    if (keep) this.since = 0; this.tick++;
    const anew = !this.reach || reach > this.reach * 1.5 || reach < this.reach * .6; // zoomed: begin again at the new size
    if (anew) { this.reach = reach; age.fill(1e9); }
    for (let i = 0; i < C; i++) {
      const o = i * P * 3; age[i] += dt;
      if (age[i] >= span[i] || Math.abs(past[o] - x) > reach * 1.25 || Math.abs(past[o + 1] - n) > reach * 1.25) {
        const a = x + (Math.random() * 2 - 1) * reach, b = n + (Math.random() * 2 - 1) * reach, h = ground(a, b), v = wind(a, b);
        up[i] = low + Math.random() ** 1.7 * (high - low); span[i] = 1.6 + Math.random() * 3.2; age[i] = 0; if (anew) span[i] *= .3 + .7 * Math.random(); vel[i * 2] = v[0]; vel[i * 2 + 1] = v[1];
        for (let j = 0; j < P; j++) { past[o + j * 3] = a; past[o + j * 3 + 1] = b; past[o + j * 3 + 2] = h + up[i]; }
        continue;
      }
      if ((this.tick + i) % 6 === 0) { const v = wind(past[o], past[o + 1]); vel[i * 2] = v[0]; vel[i * 2 + 1] = v[1]; }
      if (keep) past.copyWithin(o + 3, o, o + (P - 1) * 3);
      past[o] += vel[i * 2] * pace * dt; past[o + 1] += vel[i * 2 + 1] * pace * dt;
      const h = ground(past[o], past[o + 1]) + up[i]; past[o + 2] += (h - past[o + 2]) * Math.min(dt * 12, 1);
    }
    const pos = this.geo.attributes.position, al = this.geo.attributes.along, ed = this.geo.attributes.edge;
    for (let i = 0, q = 0; i < C; i++) {
      const o = i * P * 3, life = Math.min(age[i] / .4, (span[i] - age[i]) / .5, 1);
      for (let j = 0; j < P; j++) {
        const k = o + j * 3, a = o + Math.max(j - 1, 0) * 3, b = o + Math.min(j + 1, P - 1) * 3, f = (1 - j / (P - 1)) * Math.max(life, 0);
        for (const s of [-1, 1]) {
          pos.array[q * 3] = past[k]; pos.array[q * 3 + 1] = past[k + 2]; pos.array[q * 3 + 2] = -past[k + 1];
          al.array[q * 3] = past[a] - past[b]; al.array[q * 3 + 1] = past[a + 2] - past[b + 2]; al.array[q * 3 + 2] = past[b + 1] - past[a + 1];
          ed.array[q * 2] = s; ed.array[q * 2 + 1] = f; q++;
        }
      }
    }
    pos.needsUpdate = al.needsUpdate = ed.needsUpdate = true;
  }
}
