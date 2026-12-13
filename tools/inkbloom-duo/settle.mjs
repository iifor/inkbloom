import { writeFileSync } from 'node:fs';
import { AnimationMixer, LoopOnce, Texture, Vector3, Quaternion } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// The source's fall correction was sampled on a different body and boots.
// During the fall, contact moves from the soles to the knees and torso.
// Refit the existing root channel after all garment keys have been baked.
export async function saveFitted({ out, targetFile, nodes, animations, views, accessors, binaryOffset }) {
  const src = animations.find((c) => c.name === 'Death');
  const target = src.channels.find(
    (c) => nodes[c.target.node].name === 'FallGroundContact' && c.target.path === 'translation',
  );
  const sampler = src.samplers[target.sampler];
  const keys = accessors[sampler.output];
  const offset = binaryOffset + views[keys.bufferView].byteOffset;
  const loader = new GLTFLoader().register(() => ({
    name: 'pose-only',
    loadTexture: async () => new Texture(),
  }));
  const data = await loader.parseAsync(out.buffer.slice(out.byteOffset, out.byteOffset + out.length), '');
  const mixer = new AnimationMixer(data.scene);
  const clip = data.animations.find((c) => c.name === src.name);
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
  action.clampWhenFinished = true;
  let skin;
  data.scene.traverse((o) => {
    if (o.isSkinnedMesh) skin = o;
  });
  const tmp = new Vector3(),
    y = [];
  for (let i = 0; i < keys.count; i++) {
    const phase = i / (keys.count - 1);
    action.time = clip.duration * phase;
    mixer.update(0);
    data.scene.updateMatrixWorld(true);
    let lo = Infinity;
    for (let k = 0; k < skin.geometry.attributes.position.count; k++) {
      lo = Math.min(lo, skin.getVertexPosition(k, tmp).applyMatrix4(skin.matrixWorld).y);
    }
    // Preserve the brief airborne interval before the first impact.
    const delta = phase < 0.49 ? Math.max(0, -0.003 - lo) : -0.003 - lo;
    y.push(out.readFloatLE(offset + 12 * i + 4) + delta);
  }
  for (let i = 0; i < keys.count; i++) {
    const filtered = 0.25 * (y[i - 1] ?? y[i]) + 0.5 * y[i] + 0.25 * (y[i + 1] ?? y[i]);
    out.writeFloatLE(Math.max(y[i], filtered), offset + 12 * i + 4);
  }
  action.stop();
  // Sweep the free tips behind the heels as the pelvis approaches
  // the floor. Fit each side after the baked wind rotation. A short
  // look-ahead lets the cloth lift before the lowest frame.
  const attr = skin.geometry.attributes;
  const tail = skin.userData.parts.indexOf('Coattails');
  const xAxis = new Vector3(1, 0, 0);
  for (const side of [-1, 1]) {
    const name = side > 0 ? 'Train_L' : 'Train_R';
    const joint = data.scene.getObjectByName(name);
    const indices = [];
    for (let i = 0; i < attr.position.count; i++) {
      if (attr._inkpart.getX(i) === tail && side * attr.position.getX(i) > 0 && attr.position.getY(i) < 1.53)
        indices.push(i);
    }
    for (const key of ['Sit_Down', 'Stand_Up']) {
      const raw = animations.find((c) => c.name === key);
      const channel = raw.channels.find(
        (c) => nodes[c.target.node].name === name && c.target.path === 'rotation',
      );
      const acc = accessors[raw.samplers[channel.sampler].output];
      const base = binaryOffset + views[acc.bufferView].byteOffset;
      const take = data.animations.find((c) => c.name === key);
      const a = mixer.clipAction(take).reset().setLoop(LoopOnce, 1).play();
      a.clampWhenFinished = true;
      const angles = [],
        rot = [];
      for (let i = 0; i < acc.count; i++) {
        a.time = (take.duration * i) / (acc.count - 1);
        mixer.update(0);
        data.scene.updateMatrixWorld(true);
        const q = joint.quaternion.clone();
        rot.push(q);
        const lowAt = (angle) => {
          joint.quaternion.copy(q).multiply(new Quaternion().setFromAxisAngle(xAxis, angle));
          joint.updateMatrixWorld(true);
          let y = Infinity;
          for (const k of indices)
            y = Math.min(y, skin.getVertexPosition(k, tmp).applyMatrix4(skin.matrixWorld).y);
          return y;
        };
        const minY = 0.136;
        let angle = 0;
        if (lowAt(0) < minY) {
          let upper = 0.98;
          for (let j = 0; j < 8; j++) {
            const mid = (angle + upper) / 2;
            if (lowAt(mid) < minY) angle = mid;
            else upper = mid;
          }
          angle = upper;
        }
        angles.push(angle);
        joint.quaternion.copy(q);
      }
      a.stop();
      // Bound angular velocity on approach and ease back into the
      // ordinary free swing. Preserve the current frame's clearance.
      const ramp = angles.map((v, i) => Math.max(v, ...angles.map((a, j) => a - 0.071 * Math.abs(i - j))));
      rot.forEach((q, i) => {
        const smooth = (ramp[Math.max(0, i - 1)] + 2 * ramp[i] + ramp[Math.min(ramp.length - 1, i + 1)]) / 4;
        const angle = Math.max(angles[i], smooth);
        q.multiply(new Quaternion().setFromAxisAngle(xAxis, angle)).normalize();
        q.toArray().forEach((v, k) => out.writeFloatLE(v, base + 16 * i + 4 * k));
      });
    }
  }
  writeFileSync(targetFile, out);
}
