import { MathUtils, PerspectiveCamera, Vector3 } from 'three';
import { sceneKey, type GameContext, type Interactable } from '@/game/types';
import { npcBattles, type NpcEnemy, type NpcFighter } from '@/systems/combat/npc-combat';

const round = (n: number) => Math.round(n * 10) / 10;
const coords = (p: Vector3) => [round(p.x), round(p.y), round(p.z)];
const ignoreTransparent = (box: { data: { seeThrough?: boolean } }) => box.data.seeThrough === true;

/** Sample the active camera and gameplay registries at decision time. */
export function engineView(ctx: GameContext) {
  const ids = new WeakMap<object, number>();
  const peerKeys = new Map<number, object>();
  const camera = new PerspectiveCamera();
  let nextId = 1;
  // Only the latest full observation owns strong references. Never reuse an
  // old position or bypass the current registry, field of view or occlusion.
  const index = new Map<number, { kind: string; key: object }>();
  function sample(combatOnly = false, preferred?: number, single = false) {
    if (!single && !combatOnly) index.clear();
    const tracked = single && preferred ? index.get(preferred) : undefined;
    const { player, scenes, renderer, interactions } = ctx;
    const scene = scenes.active;
    // The spectator can orbit independently. Sample the controlled character's eyes.
    camera.projectionMatrix.copy(renderer.camera.projectionMatrix);
    camera.projectionMatrixInverse.copy(renderer.camera.projectionMatrixInverse);
    camera.position.copy(player.eye);
    camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
    const eye = camera.getWorldPosition(new Vector3());
    const aim = new Vector3(),
      ray = new Vector3(),
      projected = new Vector3();
    const objects: {
      id: number;
      kind: string;
      name: string;
      position: number[];
      meters: number;
      rightDeg: number;
      hostile?: boolean;
      canTalk?: boolean;
      interaction?: { primary?: string; secondary?: string; talk?: string; holdSeconds?: number };
      aimPosition: number[];
    }[] = [];
    function add(
      key: object,
      kind: string,
      pos: Vector3,
      height: number,
      name: () => string | null,
      ink?: boolean,
    ) {
      // Recheck membership and visibility, but never project/raycast unrelated objects on a tracking tick.
      if (single && ids.get(key) !== preferred) return;
      const distance = pos.distanceTo(player.position);
      if (distance > (combatOnly ? 40 : 80)) return;
      aim.copy(pos).y += height;
      projected.copy(aim).project(camera);
      if (Math.max(Math.abs(projected.x), Math.abs(projected.y), Math.abs(projected.z)) > 1) return;
      ray.subVectors(aim, eye);
      const length = ray.length();
      if (
        length > 0.35 &&
        scene.physics.raycast(eye, ray.divideScalar(length), length - 0.35, ignoreTransparent)
      )
        return;
      const label = name();
      if (!label) return;
      let id = ids.get(key);
      if (id === undefined) {
        id = nextId++;
        ids.set(key, id);
      }
      const dx = pos.x - player.position.x,
        dz = pos.z - player.position.z;
      const angle = player.yaw - Math.atan2(-dx, -dz);
      if (!single && !combatOnly) index.set(id, { kind, key });
      const item = kind === 'interactable' ? (key as Interactable) : undefined;
      const interaction =
        item && !(item.requiresHuman && ctx.combat.infected)
          ? {
              primary: (item.observationName == null ? label : item.label())?.slice(0, 96),
              secondary: item.alt?.label()?.slice(0, 96),
              talk: item.talk?.label()?.slice(0, 96),
              holdSeconds: item.holdSeconds,
            }
          : undefined;
      objects.push({
        id,
        kind,
        name: label.slice(0, 64),
        ...(interaction ? { interaction, canTalk: !!interaction.talk } : {}),
        position: coords(pos),
        aimPosition: coords(aim),
        ...(ink === undefined ? {} : { hostile: ink !== !!ctx.combat.infected }),
        meters: round(distance),
        rightDeg: round(MathUtils.radToDeg(Math.atan2(Math.sin(angle), Math.cos(angle)))),
      });
    }
    const battles = npcBattles(ctx);
    const person = tracked?.kind === 'npc' ? (tracked.key as NpcFighter) : undefined;
    for (const npc of single ? (person && battles.people.has(person) ? [person] : []) : battles.people) {
      if (npc.physics === scene.physics && npc.alive)
        add(npc, 'npc', npc.position, 1, () => npc.job.name, false);
    }
    const monster = tracked?.kind === 'enemy' ? (tracked.key as NpcEnemy) : undefined;
    for (const enemy of single
      ? monster && battles.enemies.has(monster)
        ? [monster]
        : []
      : battles.enemies) {
      if (enemy.physics === scene.physics && !enemy.localPlayer && enemy.alive())
        add(enemy, 'enemy', enemy.position, (enemy.height ?? 1) * 0.5, () => '墨怪', true);
    }
    const scanPeers = !single || tracked?.kind === 'player';
    const peers = scanPeers ? (ctx.net?.visiblePeers?.() ?? []) : [];
    if (scanPeers) {
      const live = new Set(peers.map((p) => p.id));
      for (const id of peerKeys.keys()) if (!live.has(id)) peerKeys.delete(id);
    }
    for (const peer of peers) {
      let key = peerKeys.get(peer.id);
      if (!key) {
        key = {};
        peerKeys.set(peer.id, key);
      }
      add(
        key,
        'player',
        new Vector3(peer.x, peer.y, peer.z),
        1,
        () => `${peer.name} · ${peer.ink ? '玄墨' : '明澜'}`,
        peer.ink,
      );
    }
    const wanted = tracked?.kind === 'interactable' ? (tracked.key as Interactable) : undefined;
    const registry = interactions.registered;
    const registered =
      wanted &&
      registry &&
      (registry instanceof Set ? registry.has(wanted) : Array.from(registry).includes(wanted));
    for (const item of combatOnly ? [] : single ? (registered && wanted ? [wanted] : []) : (registry ?? [])) {
      if (
        item.scene !== sceneKey(scene.ref) ||
        (ctx.state.observing && !item.availableToObserver) ||
        (!item.observationName && item.requiresHuman && ctx.combat.infected)
      )
        continue;
      add(item, 'interactable', item.pos, 0.45, () => item.observationName ?? item.label());
    }
    const focus = interactions.focused;
    const focusId = focus ? ids.get(focus) : undefined;
    const visibleIds = objects.map((o) => o.id);
    const nearest = (a: (typeof objects)[number], b: (typeof objects)[number]) =>
      a.meters - b.meters || a.id - b.id;
    if (objects.length > 18) {
      const rank = (o: (typeof objects)[number]) =>
        o.id === preferred || o.id === focusId
          ? 0
          : o.hostile && o.meters <= 12
            ? 1
            : o.kind === 'player'
              ? 2
              : 3;
      objects.sort((a, b) => rank(a) - rank(b) || nearest(a, b));
      objects.length = 18;
    }
    objects.sort(nearest);
    // Sample physical surfaces as well: an empty field still has terrain to navigate.
    const surfaces = (combatOnly || single ? [] : [-0.7, 0, 0.7]).map((x) => {
      ray.set(x, -0.45, 0.5).unproject(camera).sub(eye).normalize();
      const hit = scene.physics.raycast(eye, ray, 80, ignoreTransparent);
      return hit
        ? { name: hit.box.data.tag || hit.box.group, meters: round(hit.dist), position: coords(hit.point) }
        : null;
    });
    return {
      scene: scene.name,
      objects,
      visibleIds,
      focusId: objects.some((o) => o.id === focusId) ? focusId : undefined,
      surfaces,
      prompt: focus?.label() ?? '',
      secondaryPrompt: focus?.alt?.label() ?? '',
      talkPrompt: focus?.talk?.label() ?? '',
    };
  }
  return Object.assign(sample, {
    target: (id: number) => sample(false, id, true).objects[0],
    focused: (id: number) => !!ctx.interactions.focused && ids.get(ctx.interactions.focused) === id,
  });
}
