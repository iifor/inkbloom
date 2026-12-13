import { Euler, Quaternion, Vector2, Vector3, MathUtils } from 'three';

const { sin, cos, PI, abs, min, max } = Math;
const sat = (n) => MathUtils.clamp(n, 0, 1);
const frequencies = {
  Bangs: 21,
  Nape: 18,
  Lock: 12,
  Pendant: 15,
  Crest: 15,
  Silk: 14,
  Streamer: 17,
  Bow: 15,
  Panel: 10,
  Skirt: 14,
  Charm: 13,
};
export function flow(spring, phase, step, clip, lateral, wet = 0, inertia = 0, pull = 0) {
  const { role, side: s, level: l } = spring;
  const p = phase - 0.63 * l + 0.28 * s;
  const gust = 0.79 + 0.258 * sin(p) + 0.202 * sin(2 * p + 0.737) + 0.136 * cos(3 * p - 0.2 * s);
  const running = /Run|Sprint|Roll|Jump|Flying/.test(clip),
    walk = /Walk/.test(clip),
    water = /Swim|TreadWater/.test(clip);
  const pace = running ? 1 : walk ? 0.52 : water ? 0.42 : 0.087;
  const sweep = sin(step - 0.48 * l + 0.34 * s);
  const strength = (1 - 0.52 * wet) * (/Death/.test(clip) ? 0.22 : 1);
  const wind = gust * lateral * strength;
  const sideForce = wind + inertia * 0.51 + 0.22 * sweep * pace;
  const drag = (running ? 0.99 : walk ? 0.43 : water ? 0.42 : 0.019) + abs(wind) * 0.33 + pull;
  const flap = (cos(2 * p + 0.3) + sin(3 * p + 0.8)) * 0.5 * abs(lateral) * strength + sweep * pace * 0.48;
  const lift = drag + flap * 0.4;
  // x bends hanging pieces away from the face, z sweeps across the body.
  switch (role) {
    case 'Bangs':
      return [-0.019 * abs(wind), 0.026 * sideForce, 0.109 * sideForce + 0.022 * s * flap];
    case 'Nape':
      return [0.056 * lift, 0.022 * sideForce, 0.106 * sideForce + 0.016 * s * flap];
    case 'Crest':
      return [0.164 * lift, 0.192 * sideForce, -0.214 * flap + 0.14 * wet];
    case 'Lock':
      return [
        0.113 * drag + 0.054 * flap - 0.026 * wet + (/Death/.test(clip) ? 0.108 : 0),
        0.022 * sideForce,
        0.069 * sideForce + 0.029 * s * flap,
      ];
    case 'Pendant':
      return [-0.043 * abs(wind), 0.026 * flap, 0.217 * sideForce];
    case 'Bow':
      return [
        -0.097 * abs(wind) - 0.054 * (flap + pace),
        -0.107 * flap,
        0.318 * sideForce + 0.068 * s * flap,
      ];
    case 'Silk':
    case 'Streamer': {
      const high = role === 'Streamer';
      const wave = flap + 0.41 * sin(2 * p + (high ? 1.45 : 0)) * abs(lateral) * strength;
      return [
        0.12 * wave,
        0.254 * drag - 0.169 * wind + 0.076 * wave + (water ? 0.64 / (1 + l) : 0),
        0.23 * wave + 0.11 * (abs(wind) + pace) - (high ? 0.24 : 0.157) * wet,
      ];
    }
    case 'Panel':
      return [
        0.165 * drag + 0.092 * flap - 0.035 * wet,
        0.037 * sideForce,
        0.092 * sideForce + 0.035 * s * flap,
      ];
    case 'Skirt':
      return [0.011 * lift, 0.019 * sideForce, 0.027 * sideForce];
    case 'Charm':
      return [-0.051 * abs(wind) - 0.032 * abs(flap), 0.056 * sideForce, 0.167 * sideForce];
  }
  throw Error('Unknown spring ' + role);
}

// Match the split used by locomotion(). The 1/24 s apex clip can repeat
// indefinitely, so ease secondary motion to rest there on the full timeline.
export function jumpPhase(clip, t) {
  const apex = 0.48;
  let p;
  switch (clip.replace(/^Human_/, '')) {
    case 'Jump_Start':
      p = apex * sat(t);
      break;
    case 'Jump_Loop':
      return apex;
    case 'Jump_End':
      p = apex + (1 - apex) * sat(t);
      break;
    case 'Jump':
      p = sat(t);
      break;
    default:
      return null;
  }
  const d = p - apex;
  if (abs(d) >= 0.09) return p;
  const k = abs(d) / 0.09;
  return apex + d * k * (2 - k);
}

// One seamless, lightly breezy pass for ordinary GLB players and Blender.
export function bakeFlow(spring, rest, clip, duration, female) {
  const frames = clip === 'Jump_Loop' ? 1 : max(2, Math.ceil(duration * 60)),
    cycles = max(1, Math.round(duration * 0.67));
  const times = [],
    values = [],
    phase = female ? 0.93 : 0;
  for (let i = 0; i <= frames; i++) {
    times.push((i * duration) / frames);
    const jump = jumpPhase(clip, i / frames);
    const t = jump ?? i / frames,
      a = t === 1 ? 0 : 2 * PI * t;
    const gain = jump === null ? min(1, duration * 1.45) : 1;
    const step = phase + a * (/Run|Sprint|Walk/.test(clip) ? 2 : 1);
    const offset = flow(spring, phase + a * cycles, step, clip, 0.5);
    const rot = new Quaternion().setFromEuler(new Euler(...offset.map((v) => v * gain)));
    values.push(...rest.clone().multiply(rot).normalize().toArray());
  }
  return { times, values };
}

// Per-vertex wet/dry response: fraction of light absorbed, target roughness,
// size of the bead highlights and class (porous, smooth, eye). Values are
// also used to paint the static wet material for non-interactive viewers.
export function surface(kind) {
  switch (kind) {
    case 'lagoon':
    case 'citrine':
      return [0, 0.73, 0, 1];
    case 'spiritEye':
      return [0, 0.46, 0, 0.86];
    case 'liner':
      return [0, 0.65, 0, 0.68];
    case 'skin':
    case 'throat':
    case 'muscle':
    case 'portrait':
      return [0.109, 0.436, 0.58, 0.66];
    case 'gilt':
    case 'anklet':
    case 'claw':
    case 'crystal':
    case 'lacquer':
      return [0.053, 0.21, 0.85, 0.57];
    case 'hair':
      return [0.421, 0.31, 0.98, 0.34];
    case 'paw':
    case 'pelt':
    case 'plume':
    case 'ink':
    case 'muzzle':
      return [0.33, 0.328, 0.83, 0.3];
    case 'hide':
      return [0.431, 0.313, 0.75, 0.249];
    case 'silk':
    case 'sash':
    case 'brocade':
      return [0.562, 0.414, 0.56, 0.128];
    default:
      return [0.489, 0.469, 0.42, 0.113];
  }
}

// Rest-space coordinates make beads stick to skinned surfaces and keep
// continuous wet patches across atlas seams. Eyes use the same shifted UV
// for albedo and emissive catchlights. No additional draw calls per skin.
const vertexHeader = `
attribute vec4 _inkweather;
uniform vec2 inkLook;
uniform float inkIris;
varying vec3 inkBind;
varying vec3 inkWorld;
varying vec4 inkSurface;
`;
const vertexBody = `
inkBind=position;
inkSurface=_inkweather;
if (_inkweather.w > 0.94) {
  #ifdef USE_MAP
    vMapUv += inkLook;
  #endif
  #ifdef USE_EMISSIVEMAP
    vEmissiveMapUv += inkLook;
  #endif
}
`;
// Project the iris vertically onto the new aperture, so a frown or squint
// moves the lash across the eye without flattening the pupil.
const eyeProjection = `
if(_inkweather.w>.94){
 float dy=clamp((position.y-transformed.y)*inkIris,-.033,.033);
 #ifdef USE_MAP
   vMapUv.y+=dy;
 #endif
 #ifdef USE_EMISSIVEMAP
   vEmissiveMapUv.y+=dy;
 #endif
}
`;
const rainHeader = `
uniform vec2 inkCheek;
uniform float inkFlush;
uniform float inkTime;
uniform float inkWaterY;
uniform float inkWet;
uniform float inkRain;
varying vec3 inkBind;
varying vec3 inkWorld;
varying vec4 inkSurface;

float inkHash(vec2 p) {
  vec3 p3 = fract(p.xyx * vec3(.1031,.11369,.13787));
  p3 += dot(p3, p3.yzx + 19.19);
  return fract((p3.x+p3.y)*p3.z);
}
// Each rivulet has a still phase, a slip, then it beads again lower down.
vec2 inkBead(vec2 uv, float time, float rate) {
  vec2 p=uv*vec2(16.0,8.0);
  float seed=inkHash(vec2(floor(p.x),29.));
  float clock=time*(.23+.27*seed)+seed*6.;
  p.y+=seed*17.+floor(clock)+smoothstep(.42,1.,fract(clock));
  vec2 cell=floor(p);
  float id=inkHash(cell);
  vec2 d=(fract(p)-vec2(.23+.54*inkHash(cell+8.4),.23+.54*inkHash(cell-2.11)));
  d*=vec2(1.,1.7-.48*seed);
  d.x+=.18*d.y*sin(cell.y+time*.85);
  float r=.042+.093*id;
  float a=length(d)/r;
  float aa=clamp(length(fwidth(uv))*9./r,.09,1.6);
  float edge=1.-smoothstep(.82-aa,1.05+aa,a);
  float glint=1.-smoothstep(.19,.37+aa,length(d/r-vec2(-.26,.34)));
  float back=1.-smoothstep(.04,.78+aa,length(d/r-vec2(.2,-.7)));
  float amount=smoothstep(.21,.61,rate)*smoothstep(1.-rate*.333,1.046,id);
  return edge*amount*vec2(glint+.45*back,.23+.09*id);
}
`;
const wetAlbedo = `
if(inkSurface.w>.63&&inkSurface.w<.7&&inkBind.z>.135){
  vec2 cheek=(vec2(abs(inkBind.x),inkBind.y)-inkCheek)/vec2(.042,.024);
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(1.,.133,.112),inkFlush*exp(-dot(cheek,cheek)));
}
float inkPorous=1.-smoothstep(.14,.61,inkSurface.w);
float inkNoise=.47*sin(dot(inkBind,vec3(8.2,17.,-6.3)))+.29*sin(dot(inkBind,vec3(32.,12.,18.)))+
  .24*sin(dot(inkBind,vec3(-57.6,46.7,51.1)));
float inkCoverage=clamp(inkWet+inkWet*(1.-inkWet)*(1.54*inkNoise+.54*(inkBind.y-1.95)*inkRain+.67*inkPorous-.31),0.,1.);
vec2 inkFilm=vec2(0.);
float inkBelow=max(0.,inkWaterY-inkWorld.y);
if(inkWet>.01 && inkBelow==0.) {
  vec2 uv1=vec2(inkBind.x+.63*inkBind.z,inkBind.y);
  vec2 uv2=vec2(inkBind.z-.77*inkBind.x,inkBind.y);
  float rate=inkCoverage*(.78+.22*inkRain);
  inkFilm=inkBead(uv1*.92,inkTime,rate)+.55*inkBead(uv2*1.33,inkTime*.84,rate);
  inkFilm*=inkSurface.z*(.74-.32*inkPorous);
}
diffuseColor.rgb *= (1.-inkCoverage*inkSurface.x)*(1.-inkFilm.y);
`;
const wetLight = `
float inkFresnel=pow(1.-clamp(dot(normal,normalize(vViewPosition)),0.,1.),3.);
// A soft two-tone terminator, cool bounce on the underside and a fine
// silhouette accent. Eyes and polished metal retain their own highlights.
if(inkCheek.y>0. && inkSurface.w<.69){
 float facing=dot(normal, normalize(vec3(-.53,.76,.52)));
 #if NUM_DIR_LIGHTS > 0
   facing=dot(normal,directionalLights[0].direction);
 #endif
 float skin=smoothstep(.619,.66,inkSurface.w);
 float polished=smoothstep(.496,.55,inkSurface.w)*(1.-skin);
 float shade=1.-mix(smoothstep(.036,.148,facing),smoothstep(-.21,.36,facing),skin);
 float soft=1.-mix(.39,.79,skin)*polished;
 vec3 bounce=mix(vec3(.69,.72,.86),vec3(.982,.869,.883),skin);
 outgoingLight*=mix(vec3(1.052,1.027,1.018),bounce,shade*soft);
 outgoingLight+=skin*diffuseColor.rgb*vec3(.066,.043,.039)*(.8+.5*shade);
 float edge=smoothstep(.027,.197,inkFresnel)*(1.-smoothstep(.29,.58,inkFresnel));
 float glimmer=smoothstep(.12,.74,normal.y+.48*normal.x);
 outgoingLight+=vec3(1.,.852,.58)*(.072*edge*glimmer*soft*(1.-.72*skin))*(1.-.57*inkWet);
 // Directional satin reflection, with weaker fibre sheen after soaking.
 float fabric=1.-smoothstep(.14,.21,inkSurface.w);
 float hairBand=1.-smoothstep(.011,.026,abs(inkSurface.w-.34));
 float diffuseWrap=smoothstep(-.16,.47,facing);
 float silkGlint=pow(max(0.,1.-abs(normal.y-.256)),7.)*diffuseWrap;
 outgoingLight+=mix(diffuseColor.rgb,vec3(.88,.67,.51),.26)*fabric*
   (.137*silkGlint+.161*edge)*(1.-.78*inkCoverage);
 float lockGloss=smoothstep(.16,.43,normal.y)*(1.-smoothstep(.46,.572,normal.y));
 outgoingLight+=mix(diffuseColor.rgb,vec3(.73,.73,1.),.29)*hairBand*
  (.076*lockGloss*diffuseWrap+.097*edge)*(1.-.48*inkCoverage);
 outgoingLight*=1.-.29*smoothstep(.448,.823,inkFresnel)*(1.-.56*skin);
}
vec3 inkSky=vec3(.64,.82,1.);
outgoingLight+=inkSky*(inkFilm.x*.82+inkFilm.y*.16+inkCoverage*inkSurface.z*(.005+.117*inkFresnel));
if(inkBelow>0.) {
  float caustic=sin(31.*inkWorld.y+sin(12.*inkWorld.x+inkTime)+2.*inkTime);
  float depth=1.-exp(-inkBelow*1.32);
  outgoingLight*=vec3(.53,.83,.94)+.17*smoothstep(.7,1.,caustic);
  outgoingLight=mix(outgoingLight,vec3(.051,.245,.279),depth*.87);
}
`;
function weatherMaterial(mesh, uniforms) {
  const original = mesh.material;
  const iris = mesh.userData.atlas.find((t) => t.kind === 'lagoon' || t.kind === 'citrine');
  const mat = original.clone();
  mesh.material = mat;
  mat.customProgramCacheKey = () => 'inkbloom-gouache-v5';
  mat.onBeforeCompile = (program) => {
    Object.assign(program.uniforms, uniforms, {
      inkCheek: { value: mesh.userData.cheek ?? [0, 0] },
      inkIris: { value: iris ? ((iris.h * 0.796) / (mesh.userData.eyeHeight ?? 0.619 * 0.249)) * 0.982 : 0 },
    });
    program.vertexShader =
      vertexHeader +
      program.vertexShader
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\n inkWorld=(modelMatrix*vec4(transformed,1.)).xyz;',
        )
        .replace('#include <morphtarget_vertex>', '#include <morphtarget_vertex>\n' + eyeProjection)
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n' + vertexBody);
    program.fragmentShader =
      rainHeader +
      program.fragmentShader
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + wetAlbedo)
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
        roughnessFactor=mix(roughnessFactor,min(roughnessFactor,inkSurface.y),inkCoverage);`,
        )
        .replace('#include <opaque_fragment>', wetLight + '\n#include <opaque_fragment>');
  };
  return () => {
    mesh.material = original;
    mat.dispose();
  };
}

export const expressions = {
  Auto: '自动',
  Neutral: '自然',
  Joy: '开怀',
  Smirk: '得意',
  Focus: '专注',
  Angry: '生气',
  Surprise: '惊讶',
  Sad: '难过',
  Shy: '害羞',
  Sleepy: '困倦',
};

function autoExpression(clip, phase, time, seed) {
  const action = clip.replace(/^(Human|Ink)_/, '');
  const pulse = Math.sin(Math.PI * sat(phase));
  switch (action) {
    case 'Victory':
      return ['Joy', 0.66 + 0.34 * pulse];
    case 'Defeat':
    case 'Death':
      return ['Sad', 0.91];
    case 'Hit_React':
    case 'Hit':
      return [phase < 0.42 ? 'Surprise' : 'Sad', 1];
    case 'Jump':
    case 'Jump_Start':
    case 'Jump_Loop':
    case 'Jump_End':
      return ['Surprise', 0.24 + 0.49 * sin(PI * (jumpPhase(clip, phase) ?? sat(phase)))];
    case 'Punch':
    case 'Attack':
    case 'Sword_Slash':
      return ['Angry', 0.52 + 0.46 * pulse];
    case 'Sit_Down':
      return ['Sleepy', 0.6 * phase];
    case 'Pickup':
      return ['Smirk', 0.56];
    case 'Walk':
      return ['Smirk', 0.24 + 0.14 * sin(time * 1.864 + seed)];
    case 'Flying':
    case 'Hover':
      return ['Joy', 0.32];
    case 'Idle': {
      const n = (time + 1.87 * seed) % 19;
      const key = n < 6 ? 'Smirk' : n < 11 ? 'Joy' : n < 16 ? 'Shy' : 'Sleepy';
      const t = n < 6 ? n / 6 : n < 11 ? (n - 6) / 5 : n < 16 ? (n - 11) / 5 : (n - 16) / 3;
      return [key, Math.sin(PI * t) ** 4 * (key === 'Joy' ? 0.54 : 0.63)];
    }
    default:
      return ['Focus', 0.58];
  }
}
// Create after loading, before playing any clip. Call restore before the
// mixer writes its pose, then update after it. This also handles mixers that
// skip repeated keys and prevents additive offsets accumulating over time.
export function createDynamics(root, { seed = 1 } = {}) {
  const nodes = {},
    faces = [],
    originals = [],
    springs = [],
    animal = [],
    cleanup = [];
  const gaze = new Vector2(),
    look = new Vector2();
  const uniforms = {
    inkWaterY: { value: -1000 },
    inkWet: { value: 0 },
    inkFlush: { value: 0 },
    inkRain: { value: 0 },
    inkTime: { value: 0 },
    inkLook: { value: gaze },
  };
  const pose = (n) => ({ n, p: n.position.clone(), q: n.quaternion.clone(), s: n.scale.clone() });
  root.traverse((n) => {
    if (n.isSkinnedMesh && n.morphTargetDictionary?.Joy != null) faces.push(n);
    if (n.isSkinnedMesh && n.geometry.attributes._inkweather && !n.material.name.endsWith('-Rain')) {
      cleanup.push(weatherMaterial(n, uniforms));
    }
    if (!n.isBone) return;
    nodes[n.name] = n;
    const key = n.name.replace(/^Ink_/, '');
    const spec = n.userData.inkSpring;
    if (spec) springs.push({ n, spec, rest: n.quaternion.clone(), angle: [0, 0, 0], v: [0, 0, 0] });
    else if (/^(Ear[LR]|Tail\d+)$/.test(key)) animal.push({ n, key });
    else if (!['Lids', 'Blink', 'Eyes', 'Torso', 'Head'].includes(key)) return;
    originals.push(pose(n));
  });
  const lockBases = new Map(
    [nodes.Comb_L, nodes.Comb_R].filter(Boolean).map((n) => [n, n.quaternion.clone()]),
  );
  const safePose = new Quaternion();
  const handPoint = new Vector3();
  const open = nodes.Lids?.position.clone(),
    closed = nodes.Blink?.position.clone();
  const eyes = nodes.Ink_Eyes ?? nodes.Eyes,
    head = nodes.Head ?? nodes.Ink_Head;
  const level = new Vector3(),
    forward = new Vector3();
  const rot = new Quaternion(),
    offset = new Quaternion(),
    angles = new Euler();
  const blend = Object.fromEntries(
    Object.keys(expressions)
      .slice(2)
      .map((k) => [k, 0]),
  );
  let lastMood = 'Auto',
    duration = 0;
  const previous = { ...blend };
  function poseFace(choice, clip, step, dt, instant = false) {
    const [mood, weight] = choice === 'Auto' ? autoExpression(clip, step, elapsed, seed) : [choice, 1];
    if (lastMood !== mood) {
      Object.assign(previous, blend);
      duration = 0;
      lastMood = mood;
    }
    duration = instant ? 1 : duration + dt;
    const k = MathUtils.smoothstep(duration, 0, /Hit|Punch|Attack/.test(clip) ? 0.12 : 0.265);
    for (const key in blend) {
      blend[key] = previous[key] * (1 - k) + (key === mood ? weight : 0) * k;
      for (const mesh of faces) mesh.morphTargetInfluences[mesh.morphTargetDictionary[key]] = blend[key];
    }
    uniforms.inkFlush.value = 0.48 * blend.Shy + 0.16 * blend.Joy + 0.1 * blend.Angry;
  }
  let saved = false,
    elapsed = 0,
    wet = 0,
    rng = (seed * 317 + 3377) >>> 0;
  const rand = () => {
    rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  let nextBlink = 1.2 + 0.76 * (seed % 3),
    blinkLeft = 0,
    twice = false,
    lookAt = 0.51 + 0.27 * seed;
  let lastClip = '',
    yaw = 0,
    lag = 0;
  const restore = () => {
    if (!saved) return;
    for (const { n, p, q, s } of originals) {
      n.position.copy(p);
      n.quaternion.copy(q);
      n.scale.copy(s);
    }
    saved = false;
  };
  const update = (
    dt,
    {
      clip = '',
      wind = 0.42,
      rain = 0,
      immersed = false,
      waterY = -1000,
      stepTime = elapsed,
      cycle = 1,
      expression = 'Auto',
    } = {},
  ) => {
    if (saved) throw Error('Restore the animated pose before advancing dynamics');
    for (const { n, p, q, s } of originals) {
      p.copy(n.position);
      q.copy(n.quaternion);
      s.copy(n.scale);
    }
    saved = true;
    const water = immersed || /Swim|TreadWater/.test(clip);
    const forced = /Death|Hit/.test(clip);
    const beast = clip.startsWith('Ink_') || !open;
    const phase = elapsed * 3.09 + 0.43 * seed + 0.481 * sin(elapsed * 1.17);
    const stepPhase = jumpPhase(clip, stepTime / cycle) ?? stepTime / max(cycle, 0.33);
    const step = 2 * PI * stepPhase * (/Run|Sprint|Walk/.test(clip) ? 2 : 1);
    elapsed += dt;
    poseFace(expression, clip, stepTime / cycle, dt);
    const activeHead = beast ? (nodes.Ink_Head ?? head) : head;
    const pitch =
      blend.Shy * 0.101 +
      blend.Sad * 0.09 +
      blend.Sleepy * 0.084 -
      blend.Surprise * 0.064 -
      blend.Smirk * 0.041;
    const roll =
      (seed % 2 ? 1 : -1) * (0.111 * blend.Smirk + 0.076 * blend.Shy + 0.051 * blend.Joy - 0.088 * blend.Sad);
    activeHead.quaternion.multiply(offset.setFromEuler(angles.set(pitch, 0.068 * blend.Shy, roll)));
    const windSpeed = MathUtils.clamp(wind, -1.5, 1.5);
    const rainRate = sat(+rain);
    wet = sat(wet + dt * (water ? 1.42 : rainRate > 0 ? 0.259 * rainRate : -0.034 - 0.022 * abs(windSpeed)));
    uniforms.inkWaterY.value = waterY;
    uniforms.inkWet.value = wet;
    uniforms.inkRain.value = rainRate;
    uniforms.inkTime.value = elapsed;
    if (!forced) {
      nextBlink -= dt;
      if (nextBlink <= 0) {
        blinkLeft = 0.221;
        twice = !twice && rand() < 0.158;
        nextBlink = twice ? 0.316 : ((water ? 1.68 : 2.39) + 2.43 * rand()) * (1 - 0.22 * rainRate);
      }
      const age = 0.221 - blinkLeft;
      const blink = MathUtils.smoothstep(age, 0, 0.069) * (1 - MathUtils.smoothstep(age, 0.121, 0.221));
      blinkLeft = max(0, blinkLeft - dt);
      const squint = 0.052 * rainRate + 0.054 * max(0, abs(windSpeed) - 0.78) + 0.072 * Number(water);
      if (open) {
        const t = 1 - (1 - blink) * (1 - squint);
        nodes.Lids.scale.y = 1 - 0.994 * t;
        nodes.Lids.position.lerpVectors(open, closed, 0.42 * sat((t - 0.82) / 0.18));
        nodes.Blink.position.lerpVectors(closed, open, t);
      }
      if (eyes) eyes.scale.y = 1 - 0.977 * blink - 0.052 * rainRate * (1 - blink);
      if (elapsed > lookAt) {
        const a = rand() > 0.46 ? rand() - 0.5 : 0;
        look.set(0.0096 * a, 0.0033 * (rand() - 0.5));
        lookAt = elapsed + 0.885 + 1.693 * rand();
      }
      const ease = 1 - Math.exp(-dt * 22);
      gaze.x += ease * (look.x + (seed % 2 ? 1 : -1) * blend.Shy * 0.005 - gaze.x);
      gaze.y += ease * (look.y - 0.0056 * blend.Shy - 0.0031 * blend.Sad - gaze.y);
      if (nodes.Torso && /Idle|Sit_Down/.test(clip)) {
        const breathing = sin(elapsed * 1.945 + 0.79 * seed);
        nodes.Torso.scale.x *= 1 + 0.006 * breathing;
        nodes.Torso.scale.z *= 1 + 0.019 * breathing;
        nodes.Torso.scale.y *= 1 + 0.006 * breathing;
      }
    } else {
      gaze.set(0, 0);
      blinkLeft = 0;
    }
    // Track root and head yaw in world space so turning lags the locks.
    root.getWorldQuaternion(rot);
    level.set(1, 0, 0).applyQuaternion(rot);
    const lateral = level.x * windSpeed;
    const pull = -level.z * windSpeed * 0.29;
    (beast ? (nodes.Ink_Head ?? head) : head).getWorldQuaternion(rot);
    forward.set(0, 0, 1).applyQuaternion(rot);
    const facing = Math.atan2(forward.x, forward.z);
    const speed = lastClip === clip && dt > 0 ? sin(facing - yaw) / dt : 0;
    yaw = facing;
    lastClip = clip;
    lag = MathUtils.damp(lag, MathUtils.clamp(speed * 0.294, -1, 1), 10, dt);
    const simTime = min(dt, 0.12),
      nSteps = max(1, Math.ceil(simTime * 110)),
      h = simTime / nSteps;
    if (!beast)
      for (const { n, spec, rest, angle, v } of springs) {
        const goal = flow(spec, phase, step, clip, lateral, wet, lag, pull);
        const w = (frequencies[spec.role] * (1 - 0.25 * wet)) / (1 + 0.081 * spec.level);
        const drag = 2 * w * (0.636 + wet * 0.24);
        for (let j = 0; j < nSteps; j++)
          for (let k = 0; k < 3; k++) {
            v[k] += h * ((goal[k] - angle[k]) * w * w - drag * v[k]);
            angle[k] += h * v[k];
          }
        // In a tight arm sweep, ease the lock back to its baked, shoulder-
        // clearing arc. This is the mixed local pose, not the rest pose.
        // Keep integrating the spring meanwhile so the return is continuous.
        let guard = 0;
        if (spec.role === 'Lock') {
          for (const [bone, base] of lockBases)
            guard = max(guard, MathUtils.smoothstep(bone.quaternion.angleTo(base), 0.267, 0.522));
          // Keep the free tips responsive even while the shoulder is guarded.
          if (spec.level === 2) guard *= 0.52;
        } else if (spec.role === 'Charm') {
          // Measure in the apron frame so actor scale and world position
          // do not change the reach of the hand near the hanging cord.
          const wrist = spec.side > 0 ? nodes.Fist_L : nodes.Fist_R;
          if (wrist) {
            n.parent.worldToLocal(wrist.getWorldPosition(handPoint)).sub(n.position);
            handPoint.y -= MathUtils.clamp(handPoint.y, -0.79, 0);
            guard = 1 - MathUtils.smoothstep(handPoint.length(), 0.54, 0.78);
          }
        }
        if (guard > 0) safePose.copy(n.quaternion);
        offset.setFromEuler(angles.set(...angle));
        n.quaternion.copy(rest).multiply(offset);
        if (guard > 0) n.quaternion.slerp(safePose, guard);
      }
    if (beast && !forced)
      for (const { n, key } of animal) {
        const s = key.endsWith('L') ? 1 : -1;
        const l = Number(key.slice(-1));
        const breeze = lateral * (0.77 + 0.33 * sin(phase - 0.61 * (l || s))) * (1 - 0.6 * wet);
        if (key.startsWith('Ear')) {
          const flick = Math.pow(max(0, cos(elapsed * 2.06 + seed + 3 * s)), 32) * sin(22 * elapsed);
          angles.set(-0.075 * wet, 0.088 * flick, -0.106 * breeze - 0.087 * s * wet + 0.088 * s * flick);
        } else angles.set(-0.026 * wet, -0.081 * breeze + 0.017 * lag, 0.041 * breeze);
        n.quaternion.multiply(offset.setFromEuler(angles));
      }
  };
  return {
    restore,
    update,
    poseFace,
    get wetness() {
      return wet;
    },
    dry() {
      wet = uniforms.inkWet.value = 0;
    },
    dispose() {
      restore();
      for (const release of cleanup) release();
    },
  };
}
