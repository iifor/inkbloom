import { AnimationMixer, LoopOnce, LoopRepeat, MathUtils } from 'three';

const loops =
  /^(?:Human_|Ink_)?(?:Idle|Walk|Run|Sprint|Walk_Carry|Run_Carry|Swim|TreadWater|Hover|Flying|Jump_Loop)$/;
const strides = /^(?:Human_|Ink_)?(?:(?:Walk|Run)(?:_Carry)?|Sprint)$/;
const shift = /^To(Human|Ink)$/;
const hold = /Death|Sit_Down|Jump_Start$/;

// A small mixing layer for the two-form assets. A new choice takes over
// from the current weighted pose, including an unfinished transition.
export function createPlayer(scene, clips) {
  const mixer = new AnimationMixer(scene);
  const actions = new Map(clips.map((c) => [c.name, mixer.clipAction(c)]));
  const live = new Map();
  let current = null,
    tempo = 0,
    from = 0,
    span = 0;
  const byWeight = (fn) => {
    let sum = 0;
    for (const [a] of live)
      sum += a.getEffectiveWeight() * fn(a.getClip().name, a.time / a.getClip().duration);
    return sum;
  };
  function play(name, { seconds, restart = false } = {}) {
    const next = actions.get(name);
    if (!next) throw Error('Missing clip ' + name);
    if (next === current && !restart) return next;
    const prev = current?.getClip().name ?? '';
    const gait = strides.test(prev) && strides.test(name);
    const phase = gait ? (current.time / current.getClip().duration) % 1 : 0;
    tempo = gait ? current.getEffectiveTimeScale() / current.getClip().duration : 0;
    const duration = next.getClip().duration;
    const loop = loops.test(name);
    span = current
      ? (seconds ??
        (shift.test(name) || shift.test(prev)
          ? 0.17
          : /Hit|Punch/.test(name)
            ? 0.104
            : /Jump/.test(name)
              ? 0.122
              : /Swim|TreadWater|Sit_Down|Death/.test(name + prev)
                ? 0.39
                : gait
                  ? 0.245
                  : 0.225))
      : 0;
    from = 0;
    for (const [a] of live) live.set(a, a.getEffectiveWeight());
    if (!live.has(next) || restart) {
      const initial = live.get(next) ?? 0;
      next
        .reset()
        .setEffectiveTimeScale(1)
        .setLoop(loop ? LoopRepeat : LoopOnce, loop ? Infinity : 1);
      next.time = phase * duration;
      next.clampWhenFinished = !loop;
      next.setEffectiveWeight(initial).play();
      live.set(next, initial);
    }
    current = next;
    if (span === 0) update(0);
    return current;
  }
  function update(dt) {
    if (!current) return;
    const clip = current.getClip(),
      name = clip.name;
    // Keep the seated and fallen poses. For short gestures, begin easing
    // back before the last frame instead of snapping back to the first.
    const fade = Math.min(0.19, clip.duration * 0.205);
    if (
      !loops.test(name) &&
      !shift.test(name) &&
      !hold.test(name) &&
      current.time >= clip.duration - fade &&
      from >= span
    ) {
      const prefix = name.startsWith('Ink_') ? 'Ink_' : name.startsWith('Human_') ? 'Human_' : '';
      play(prefix + 'Idle', { seconds: fade });
    }
    from += dt;
    const alpha = span > 0 ? MathUtils.smoothstep(from, 0, span) : 1;
    for (const [a, base] of live) {
      const w = base * (1 - alpha) + (a === current ? alpha : 0);
      if (a !== current && w <= 1e-7) {
        a.stop();
        live.delete(a);
      } else {
        if (tempo && strides.test(a.getClip().name)) {
          const cadence = tempo * (1 - alpha) + alpha / current.getClip().duration;
          a.setEffectiveTimeScale(cadence * a.getClip().duration);
        } else a.setEffectiveTimeScale(1);
        a.setEffectiveWeight(w);
      }
    }
    mixer.update(dt);
  }
  return {
    play,
    update,
    byWeight,
    mixer,
    get action() {
      return current;
    },
  };
}
