import { createPlayer } from './player.mjs';
import { createDynamics, expressions } from './motion.mjs';
import { shower, surfaceLevel } from './shower.mjs';
import * as T from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { style, dressedFile, humanLayers, spiritLayers } from './wardrobe.mjs';
const $ = (s) => document.querySelector(s);
const host = $('main'),
  scene = new T.Scene(),
  renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFSoftShadowMap;
host.prepend(renderer.domElement);
const camera = new T.OrthographicCamera(-3, 3, 2.5, -2.5, 0.01, 100);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.minZoom = 0.36;
orbit.maxZoom = 8;
orbit.enableDamping = true;
orbit.autoRotateSpeed = 2.5;
const sky = new T.HemisphereLight(0xfff7ed, 0xf2d7de, 1.81);
scene.add(sky);
function light(intensity, hex, x, y, z) {
  const l = new T.DirectionalLight(hex, intensity);
  l.position.set(x, y, z);
  scene.add(l);
  return l;
}
const key = light(2.11, 0xfff1db, -4, 7, 4);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -5, right: 5, bottom: -4, top: 5, near: 0.1, far: 21 });
key.shadow.camera.updateProjectionMatrix();
key.shadow.normalBias = 0.012;
key.shadow.bias = -0.00019;
const rim = light(2.71, 0xffddad, 3, 4, -4);
const fill = light(0.41, 0xb8e0ff, 2, 2, 4);
let raining = false,
  wind = 0.42,
  night = false;
const rainScene = shower(scene);
function relight() {
  const button = $('#evening');
  host.classList.toggle('evening', night);
  host.classList.toggle('rain', raining);
  sky.intensity = night ? 0.63 : 1.81;
  key.intensity = night ? 0.91 : 2.11;
  fill.intensity = night ? 0.17 : 0.41;
  key.color.set(night ? 0xbde2ff : 0xfff1db);
  rim.color.set(night ? 0x92adff : 0xffddad);
  rim.intensity = night ? 3.3 : 2.71;
  if (raining) {
    key.color.set(night ? 0xa4ccff : 0xe1efff);
    rim.color.set(night ? 0x80adff : 0xd0f5ff);
    key.intensity *= 0.88;
    sky.intensity *= 0.93;
  }
  button.classList.toggle('active', night);
  button.setAttribute('aria-pressed', String(night));
}
$('#evening').onclick = () => {
  night = !night;
  relight();
};
$('#wind').oninput = ({ target }) => {
  const n = +target.value;
  wind = n * 0.014;
  $('#force').value = n < 0 ? '← ' + -n + '%' : n > 0 ? n + '% →' : '静风';
};
function setRain(on) {
  raining = on;
  const button = $('#rain');
  button.classList.toggle('active', on);
  button.setAttribute('aria-pressed', String(on));
  button.textContent = on ? '停雨' : '淋雨';
  relight();
}
$('#rain').onclick = () => setRain(!raining);
const floor = new T.Mesh(
  new T.PlaneGeometry(100, 100),
  new T.ShadowMaterial({ color: 0x614a36, opacity: 0.185 }),
);
floor.rotation.x = -Math.PI / 2;
floor.position.y = 0;
floor.receiveShadow = true;
scene.add(floor);
// Contact is local to each foot. Use the pad centre in paw space so
// a curled paw loses its shadow independently of the other three.
const padCanvas = document.createElement('canvas');
padCanvas.width = padCanvas.height = 128;
const padBrush = padCanvas.getContext('2d');
const grad = padBrush.createRadialGradient(64, 64, 2, 64, 64, 64);
for (const [r, a] of [
  [0, 0.93],
  [0.39, 0.76],
  [0.63, 0.43],
  [0.84, 0.108],
  [1, 0],
])
  grad.addColorStop(r, 'rgba(255,255,255,' + a + ')');
padBrush.fillStyle = grad;
padBrush.fillRect(0, 0, 128, 128);
const softShadow = new T.CanvasTexture(padCanvas);
const padPlane = new T.PlaneGeometry(0.468, 0.635).rotateX(-Math.PI / 2);
function pawContacts(obj, spirit) {
  const marks = ['ForeL', 'ForeR', 'HindL', 'HindR'].map((name) => {
    const joint = obj.getObjectByName('Ink_' + name + 'Paw');
    const patch = new T.Mesh(
      padPlane,
      new T.MeshBasicMaterial({ map: softShadow, color: 0x171322, transparent: true, depthWrite: false }),
    );
    obj.add(patch);
    return { joint, patch };
  });
  return (dry) => {
    for (const { joint, patch } of marks) {
      patch.visible = dry && spirit.scale.x > 0.85;
      if (!patch.visible) continue;
      const point = patch.position.set(0, -0.144, 0.082);
      obj.worldToLocal(joint.localToWorld(point));
      const fade = 1 - T.MathUtils.smoothstep(point.y, 0, 0.175);
      patch.material.opacity = 0.42 * fade * T.MathUtils.smoothstep(spirit.scale.x, 0.85, 1);
      patch.visible = fade > 0;
      point.y = 0.0001;
    }
  };
}
const loader = new GLTFLoader();
const actors = await Promise.all(
  JSON.parse($('#data').textContent).map(async (encoded, i) => {
    const buf = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer;
    const gltf = await loader.parseAsync(buf, '');
    const obj = gltf.scene;
    const skins = [];
    obj.traverse((m) => {
      if (m.isMesh) {
        m.frustumCulled = false;
        if (m.isSkinnedMesh) {
          m.castShadow = true;
          m.receiveShadow = true;
          m.material.map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
          skins.push(style(m));
        }
      }
    });
    const player = createPlayer(obj, gltf.animations);
    const forms = ['HumanForm', 'SpiritForm'].map((n) => obj.getObjectByName(n));
    const spray = [];
    obj.traverse((n) => {
      if (/^Wash_/.test(n.name)) spray.push(n);
    });
    scene.add(obj);
    return {
      obj,
      i,
      buf,
      player,
      forms,
      contacts: pawContacts(obj, forms[1]),
      spray,
      expression: 'Auto',
      get action() {
        return player.action;
      },
      dynamics: createDynamics(obj, { seed: i + 1 }),
      skins,
      clips: gltf.animations,
      hide: new Set(),
      choice: {},
      name: i ? 'Zhutang' : 'Yanzhou',
    };
  }),
);
$('#data').remove();
$('#status').remove();
let focus = 0,
  ink = false,
  closeup = false,
  paused = false,
  busy = false,
  timer = 0;
const progress = () => {
  const t = T.MathUtils.smoothstep(timer, 0.02, 1.35);
  return busy ? (ink ? 1 - t : t) : +ink;
};
const active = () => actors.filter((a) => !focus || a.i === focus - 1);
const title = () =>
  focus === 0
    ? ink
      ? '涌潮与绯翎'
      : '砚舟与朱棠'
    : ['砚舟', '朱棠', '涌潮', '绯翎'][2 * Number(ink) + focus - 1];
$('#dry').onclick = () => {
  setRain(false);
  for (const a of actors) a.dynamics.dry();
  $('#wet').value = '0%';
};
const water = () => /TreadWater|Swim/.test(motion.value) && !busy;
const weight = (fn) => actors[0].player.byWeight(fn);
const swimWeight = () => weight((n) => (/TreadWater|Swim/.test(n) ? 1 : 0));
const focusPoint = new T.Vector3();
function middle() {
  if (closeup) {
    const visible = active();
    if (!actors[0].action) return ink ? 1.894 : 3.181;
    return (
      visible.reduce(
        (y, a) => y + a.obj.getObjectByName(ink ? 'Ink_Eyes' : 'Lids').getWorldPosition(focusPoint).y,
        0,
      ) /
        visible.length +
      (ink ? 0.013 : 0.018)
    );
  }
  return (
    1.978 -
    0.506 * progress() +
    weight((n, p) =>
      n === 'Human_TreadWater'
        ? 0.47
        : n === 'Human_Jump'
          ? 1.399 * T.MathUtils.smoothstep(p, 0.133, 0.392) * (1 - T.MathUtils.smoothstep(p, 0.484, 0.749))
          : 0,
    )
  );
}
let followY = 0,
  waterBlend = 0;
function fit() {
  const w = host.clientWidth,
    h = host.clientHeight;
  const r = w / h;
  const k = progress(),
    v = closeup
      ? Math.max(ink ? 1.27 : focus ? 0.591 : 0.713, (focus ? (ink ? 1.215 : 0.528) : ink ? 2.31 : 1.083) / r)
      : Math.max(
          2.421 - 0.191 * k,
          (focus ? 1.75 + 0.78 * k : 2.297 + 1.383 * k + (ink ? 0 : 0.7 * waterBlend)) / r,
        );
  Object.assign(camera, { left: -v * r, right: v * r, top: v, bottom: -v });
  camera.updateProjectionMatrix();
  const pixelRatio = renderer.getPixelRatio();
  if (
    renderer.domElement.width !== Math.floor(w * pixelRatio) ||
    renderer.domElement.height !== Math.floor(h * pixelRatio)
  )
    renderer.setSize(w, h);
}
function frame() {
  const y = (followY = middle());
  waterBlend = swimWeight();
  const z = closeup ? (ink ? 0.93 : 0.167) : 0;
  camera.zoom = 1;
  camera.position.set(0, y + (closeup ? 0.21 + 2.07 * waterBlend : 0.93 + 3.975 * waterBlend), 12);
  orbit.target.set(0, y, z);
  orbit.update();
  fit();
}
new ResizeObserver(fit).observe(host);
function setCloseup(on) {
  closeup = on;
  host.classList.toggle('zoomed', on);
  $('#closeup').classList.toggle('active', on);
  $('#closeup').setAttribute('aria-pressed', String(on));
  $('#closeup').textContent = on ? '返回全身' : '面部特写';
  layout();
  frame();
}
$('#reset').onclick = () => setCloseup(false);
$('#closeup').onclick = () => setCloseup(!closeup);
const labels = {
  Idle: '待机',
  Walk: '行走',
  Run: '奔跑',
  Sprint: '冲刺',
  Jump: '跳跃',
  Attack: '扑击',
  Hit: '受击',
  Death: '倒地',
  TreadWater: '浮水',
  Swim: '游泳',
  Hover: '悬停',
  Flying: '飞行',
  Jump_Start: '起跳',
  Jump_Loop: '腾空',
  Jump_End: '落地',
  Punch: '出拳',
  Sword_Slash: '挥击',
  Hit_React: '受击',
  Pickup: '拾取',
  Roll: '翻滚',
  Run_Carry: '负重跑',
  Walk_Carry: '负重走',
  Shoot_1_Hand: '瞄准',
  Sit_Down: '坐下',
  Stand_Up: '起身',
  Victory: '欢呼',
  Defeat: '落败',
};
const motion = $('#motion'),
  shift = $('#shift'),
  pause = $('#pause');
function play(name) {
  for (const a of actors) {
    a.dynamics.restore();
    a.player.play(name);
  }
  paused = false;
  $('#dry').disabled = water();
  pause.textContent = '暂停';
}
function layout() {
  const k = progress();
  for (const a of actors) {
    a.obj.visible = !focus || a.i === focus - 1;
    const half = closeup ? (ink ? 1.391 : 0.557) : 0.983 + 0.687 * k + (ink ? 0 : 0.586 * waterBlend);
    a.obj.position.x = focus ? 0 : (a.i ? 1 : -1) * half;
    a.obj.rotation.y = (a.i ? -1 : 1) * (0.187 + 0.293 * k);
  }
}
function faceMenu() {
  const group = active();
  const selected = group.every((a) => a.expression === group[0].expression) ? group[0].expression : null;
  for (const b of $('#faces').children) {
    b.classList.toggle('active', b.dataset.face === selected);
    b.setAttribute('aria-pressed', String(b.dataset.face === selected));
  }
  $('#faceStatus').textContent = !selected
    ? '已分别设置'
    : selected === 'Auto'
      ? '随动作和待机变化'
      : (focus ? '当前角色' : '双人') + ' · ' + expressions[selected];
}
for (const [key, label] of Object.entries(expressions)) {
  const b = document.createElement('button');
  b.dataset.face = key;
  b.textContent = label;
  b.onclick = () => {
    for (const a of active()) {
      a.expression = key;
      if (paused) {
        const clip = a.action.getClip();
        a.dynamics.poseFace(key, clip.name, a.action.time / clip.duration, 0, true);
      }
    }
    faceMenu();
  };
  $('#faces').append(b);
}
function look() {
  faceMenu();
  layout();
  $('#title').textContent = title();
  $('#desc').textContent = !focus
    ? ink
      ? '枝角墨兽与三尾墨兽'
      : '绘图师与采色师'
    : focus === 1
      ? '绘图师 · 枝角与笔锋尾'
      : '采色师 · 花簪与三尾';
  $('#scope').textContent = focus ? '只调整当前角色' : '双人同时调整';
  $('#save').disabled = !focus;
  $('#help').textContent = focus
    ? '保留手选神态、两种形态和全部动作。湿度达到 50% 时默认使用雨后材质。'
    : '选择单个角色，可导出含双向变身和全部动作的 GLB。';
  shift.textContent = ink ? '还原人形' : '化为墨兽';
  document.querySelectorAll('nav button').forEach((b, i) => b.classList.toggle('active', focus === i));
  wardrobe();
}
function menu() {
  const prefix = ink ? 'Ink_' : 'Human_';
  const clips = actors[0].clips.filter((c) => c.name.startsWith(prefix) && !c.name.startsWith('Human_Jump_'));
  motion.replaceChildren(
    ...clips
      .sort(
        (a, b) =>
          Object.keys(labels).indexOf(a.name.slice(prefix.length)) -
          Object.keys(labels).indexOf(b.name.slice(prefix.length)),
      )
      .map((c) => new Option(labels[c.name.slice(prefix.length)], c.name)),
  );
  motion.value = prefix + 'Idle';
  play(motion.value);
}
function wardrobe() {
  const target = active(),
    first = target[0],
    s = first.skins[Number(ink)];
  const { washes, palette } = s.mesh.userData;
  const opts = $('#opts'),
    layers = $('#layers');
  opts.replaceChildren();
  layers.replaceChildren();
  const update = () => {
    for (const a of target) for (const k of a.skins) k.apply(a);
    wardrobe();
  };
  for (const [name, variants] of Object.entries(s.schemes)) {
    if (ink !== (name === '墨纹')) continue;
    const label = document.createElement('label'),
      span = document.createElement('span');
    span.textContent = name;
    label.append(span);
    opts.appendChild(label);
    variants.forEach((set, i) => {
      const col = set[name === '墨纹' ? 2 : 0];
      const btn = document.createElement('button');
      btn.style.setProperty('--pigment', '#' + palette[washes.indexOf(col)][0]);
      btn.title = name + ' ' + (i + 1);
      btn.setAttribute('aria-label', btn.title);
      btn.classList.toggle(
        'active',
        target.every((a) => a.choice[name] === i),
      );
      btn.onclick = () => {
        for (const a of target) {
          a.choice[name] = i;
        }
        update();
      };
      label.append(btn);
    });
  }
  for (const [group, label] of ink ? spiritLayers : humanLayers) {
    const tags = group.split('|');
    if (!target.some((a) => a.skins[Number(ink)].mesh.userData.parts.some((tag) => tags.includes(tag))))
      continue;
    const shown = target.every((a) => !tags.some((t) => a.hide.has(t)));
    const btn = document.createElement('button');
    btn.classList.toggle('active', shown);
    btn.setAttribute('aria-pressed', shown);
    btn.textContent = (shown ? '✓ ' : '') + label;
    btn.onclick = () => {
      for (const a of target) for (const tag of tags) shown ? a.hide.add(tag) : a.hide.delete(tag);
      update();
    };
    layers.append(btn);
  }
  $('#restore').onclick = () => {
    for (const a of target) {
      a.hide.clear();
      a.choice = {};
    }
    update();
  };
}
$('#save').onclick = () => {
  const a = active()[0],
    out = dressedFile(a.buf, a.skins, a.dynamics.wetness >= 0.5, a.expression);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([out], { type: 'model/gltf-binary' }));
  link.download = a.name + '-Look.glb';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};
document.querySelectorAll('nav button').forEach(
  (b, i) =>
    (b.onclick = () => {
      focus = i;
      look();
      frame();
    }),
);
shift.onclick = () => {
  if (closeup) setCloseup(false);

  $('#closeup').disabled = true;
  busy = true;
  shift.disabled = motion.disabled = true;
  play(ink ? 'ToHuman' : 'ToInk');
  timer = 0;
  document.querySelectorAll('nav button').forEach((b) => (b.disabled = true));
  shift.textContent = '化形中…';
};
motion.onchange = () => play(motion.value);
pause.onclick = () => {
  paused = !paused;
  pause.textContent = paused ? '播放' : '暂停';
};
$('#spin').onclick = () => {
  orbit.autoRotate = !orbit.autoRotate;
  $('#spin').classList.toggle('active', orbit.autoRotate);
};
look();
menu();
frame();
const clock = new T.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.08) * Number($('#speed').value);
  if (!paused) {
    let waterY = -1000;
    for (const a of actors) {
      a.dynamics.restore();
      a.player.update(dt);
      for (const form of a.forms) form.visible = form.scale.x > 0.0001;
      for (const mesh of a.spray) mesh.visible = busy;
      const clip = a.action.getClip();
      const level = a.player.byWeight((name) => Math.max(0, surfaceLevel(name)));
      waterY = level > 0.001 ? level : -1000;
      a.dynamics.update(dt, {
        expression: a.expression,
        clip: clip.name,
        waterY,
        stepTime: a.action.time,
        cycle: clip.duration,
        rain: raining,
        wind,
      });
    }
    floor.visible = waterY < 0;
    for (const a of actors) a.contacts(floor.visible);
    rainScene(dt, {
      waterY,
      actors: active(),
      clip: actors[0].action.getClip().name,
      night,
      wind,
      raining,
      transforming: busy,
    });
    const reading = Math.round(actors[0].dynamics.wetness * 100) + '%';
    if ($('#wet').value !== reading) $('#wet').value = reading;
    if (busy) timer += dt;
    else if (motion.value !== actors[0].action.getClip().name) motion.value = actors[0].action.getClip().name;
    const amount = swimWeight();
    if (busy || amount !== waterBlend) {
      camera.position.y += (closeup ? 2.07 : 3.975) * (amount - waterBlend);
      waterBlend = amount;
      layout();
      fit();
    }
    const delta = (middle() - followY) * (closeup ? 1 - Math.exp(-dt * 12) : 1);
    camera.position.y += delta;
    orbit.target.y += delta;
    followY += delta;
    if (busy && timer >= 1.4) {
      ink = !ink;
      busy = false;
      motion.disabled = shift.disabled = false;
      $('#closeup').disabled = false;
      document.querySelectorAll('nav button').forEach((b) => (b.disabled = false));
      menu();
      look();
      fit();
    }
  }
  orbit.update();
  renderer.render(scene, camera);
});
