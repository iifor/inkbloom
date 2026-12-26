import * as T from 'three';

// A fixed pool for rain and drops falling from the moving, visible garment
// edges. Only the few attachment vertices needed this frame are skinned here.
export function surfaceLevel(clip) {
  if (!/Swim|TreadWater/.test(clip)) return -1000;
  return clip.startsWith('Ink_') ? 1.306 : clip.endsWith('Swim') ? 1.723 : 2.613;
}
export function shower(scene) {
  const count = 573,
    maxDrips = 40;
  const positions = new T.BufferAttribute(new Float32Array(count * 6), 3).setUsage(T.DynamicDrawUsage);
  const rain = new T.LineSegments(
    new T.BufferGeometry().setAttribute('position', positions),
    new T.LineBasicMaterial({ color: 0xd3f3ff, transparent: true, opacity: 0.33, depthWrite: false }),
  );
  rain.frustumCulled = false;
  rain.renderOrder = 2;
  const drops = new T.InstancedMesh(
    new T.SphereGeometry(1, 7, 5),
    new T.MeshBasicMaterial({ color: 0xd8faff, opacity: 0.86, transparent: true, depthWrite: false }),
    maxDrips,
  );
  drops.frustumCulled = false;
  drops.renderOrder = 3;
  const drips = Array.from({ length: maxDrips }, () => ({ p: new T.Vector3(), speed: 0 }));
  const streaks = Array.from({ length: count }, () => ({
    x: Math.random() * 10 - 5,
    y: Math.random() * 6,
    z: Math.random() * 7 - 3.5,
    speed: 5.5 + 3 * Math.random(),
    size: 0.044 + 0.17 * Math.random(),
  }));
  const rings = new T.InstancedMesh(
    new T.RingGeometry(0.955, 1, 24),
    new T.MeshBasicMaterial({
      color: 0xd9faff,
      opacity: 0.77,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
    }),
    70,
  );
  rings.frustumCulled = false;
  rings.renderOrder = 1;
  const ripples = Array.from({ length: 70 }, () => ({ x: 0, z: 0, age: 1 }));
  let ring = 0,
    drip = 0,
    cursor = 0,
    elapsed = 0,
    next = 0;
  const splash = (x, z) => {
    const r = ripples[ring++ % ripples.length];
    r.x = x;
    r.z = z;
    r.age = 0;
  };
  const place = new T.Object3D();
  const pool = new T.Mesh(
    new T.PlaneGeometry(28, 22),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      uniforms: { time: { value: 0 }, pair: { value: 0 }, night: { value: 0 }, swim: { value: 0 } },
      vertexShader: `varying vec2 place;
    void main(){place=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `uniform float time, pair, swim, night;
    varying vec2 place;
    void main(){
      vec2 p=place;
      float grain=sin(12.*p.y+1.5*sin(p.x*2.+time)-time*2.)+.51*sin(27.*p.y-3.*time+sin(4.*p.x+time));
      float r=length(vec2(abs(p.x)-pair,p.y*.76-.08))+.039*grain;
      float pulse=.5+.5*cos(r*13.2-time*(4.+swim*3.));
      float foam=smoothstep(.93,1.,pulse)*(1.-smoothstep(.48,1.43,r))*smoothstep(.1,.46,r);
      vec3 water=mix(vec3(.064,.344,.428),vec3(.018,.118,.208),night);
      water+=.025*grain+vec3(.53,.63,.63)*foam+.13*smoothstep(1.06,1.49,grain);
      gl_FragColor=vec4(water,(.38+.5*foam+.19*smoothstep(1.,6.,-p.y))*(1.-smoothstep(4.7,8.5,p.y)));
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
    }),
  );
  pool.rotation.x = -Math.PI / 2;
  scene.add(rain, drops, rings, pool);
  const emitters = new WeakMap();
  function dripFrom(a, ink) {
    const { mesh } = a.skins[Number(ink)];
    if (!emitters.has(mesh)) {
      const { position, _inkpart } = mesh.geometry.attributes;
      const tips = new Map();
      for (let i = 0; i < position.count; i++) {
        const tag = mesh.userData.parts[_inkpart.getX(i)],
          x = position.getX(i),
          y = position.getY(i);
        if (!/^(Locks|Hem|Fringe|Mantle|Coattails|Cuffs|Hands|Ears|Ruff|BrushTail|TwinPlumes)$/.test(tag))
          continue;
        const key = tag + Math.round(x * 5);
        if (!tips.has(key) || y < position.getY(tips.get(key).i)) tips.set(key, { i, tag });
      }
      emitters.set(mesh, Array.from(tips.values()));
    }
    const tips = emitters.get(mesh);
    if (!tips.length) return;
    const { i, tag } = tips[cursor++ % tips.length];
    if (a.hide.has(tag)) return;
    a.obj.updateMatrixWorld(true);
    const d = drips[drip++ % drips.length];
    mesh.getVertexPosition(i, d.p).applyMatrix4(mesh.matrixWorld);
    d.speed = 0.14;
  }
  return function tick(
    dt,
    { actors, clip, night, wind, raining, transforming, waterY = surfaceLevel(clip) },
  ) {
    elapsed += dt;
    const ink = clip.startsWith('Ink_'),
      water = waterY > 0,
      swim = clip.endsWith('Swim');
    const y = water ? waterY : -0.021;
    pool.visible = water;
    pool.position.y = y;
    const u = pool.material.uniforms;
    u.time.value = elapsed;
    u.pair.value = actors.length > 1 ? Math.abs(actors[0].obj.position.x) : 0;
    u.night.value = Number(night);
    u.swim.value = Number(swim);
    rain.visible = raining;
    if (raining) {
      const slope = 0.286 * wind;
      for (const [i, p] of streaks.entries()) {
        p.y -= dt * p.speed;
        p.x += dt * p.speed * slope;
        if (p.y < y) {
          if (i % 5 === 0) splash(p.x, p.z);
          p.y += 6 - y;
          p.x = Math.random() * 10 - 5 - slope * 2;
        }
        positions.setXYZ(2 * i, p.x, p.y, p.z);
        positions.setXYZ(2 * i + 1, p.x - slope * p.size, p.y + p.size, p.z);
      }
      positions.needsUpdate = true;
    }
    if (!transforming && !water && elapsed > next) {
      for (const a of actors) if (a.dynamics.wetness > 0.47) dripFrom(a, ink);
      next = elapsed + (raining ? 0.094 : 0.18) + Math.random() * 0.123;
    }
    drops.count = 0;
    for (const d of drips) {
      if (!d.speed) continue;
      d.speed += dt * 10;
      d.p.y -= dt * d.speed;
      d.p.x += dt * 0.31 * wind;
      if (d.p.y <= y) {
        if (!water || d.p.y > y - 0.43) splash(d.p.x, d.p.z);
        d.speed = 0;
        continue;
      }
      place.position.copy(d.p);
      place.rotation.set(0, 0, 0.088 * wind);
      place.scale.set(0.008, 0.011 + d.speed * 0.0026, 0.008);
      place.updateMatrix();
      drops.setMatrixAt(drops.count++, place.matrix);
    }
    drops.instanceMatrix.needsUpdate = true;
    rings.count = 0;
    for (const r of ripples) {
      r.age += dt * 2.49;
      if (r.age >= 1) continue;
      place.position.set(r.x, y + 0.007, r.z);
      place.rotation.set(-Math.PI / 2, 0, 0);
      place.scale.setScalar(0.018 + 0.149 * r.age);
      place.updateMatrix();
      rings.setMatrixAt(rings.count++, place.matrix);
    }
    rings.instanceMatrix.needsUpdate = true;
  };
}
