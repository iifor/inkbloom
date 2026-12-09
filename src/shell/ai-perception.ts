import { MathUtils, PerspectiveCamera, Vector3 } from 'three';
import { sceneKey, type GameContext } from '@/game/types';
import { npcBattles } from '@/systems/combat/npc-combat';

const round = (n: number) => Math.round(n * 10) / 10;
const coords = (p: Vector3) => [round(p.x), round(p.y), round(p.z)];
const ignoreTransparent = (box: { data: { seeThrough?: boolean } }) => box.data.seeThrough === true;

/** Sample the active camera and gameplay registries at decision time. */
export function engineView(ctx: GameContext) {
  const ids = new WeakMap<object, number>();
  const peerKeys = new Map<number, object>();
  const camera = new PerspectiveCamera();
  let nextId = 1;
  return (combatOnly = false) => {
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
      aimPosition: number[];
    }[] = [];
    function add(key: object, kind: string, pos: Vector3, height: number, name: () => string | null, ink?: boolean) {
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
      objects.push({
        id,
        kind,
        name: label.slice(0, 64),
        position: coords(pos),
        aimPosition: coords(aim),
        ...(ink === undefined ? {} : { hostile: ink !== !!ctx.combat.infected }),
        meters: round(distance),
        rightDeg: round(MathUtils.radToDeg(Math.atan2(Math.sin(angle), Math.cos(angle)))),
      });
    }
    const battles = npcBattles(ctx);
    for (const npc of battles.people) {
      if (npc.physics === scene.physics && npc.alive) add(npc, 'npc', npc.position, 1, () => npc.job.name, false);
    }
    for (const enemy of battles.enemies) {
      if (enemy.physics === scene.physics && !enemy.localPlayer && enemy.alive())
        add(enemy, 'enemy', enemy.position, (enemy.height ?? 1) * 0.5, () => '墨怪', true);
    }
    const peers = ctx.net?.visiblePeers?.() ?? [];
    for (const id of peerKeys.keys()) if (!peers.some(peer => peer.id === id)) peerKeys.delete(id);
    for (const peer of peers) {
      let key = peerKeys.get(peer.id);
      if (!key) { key = {}; peerKeys.set(peer.id, key); }
      add(key, 'player', new Vector3(peer.x, peer.y, peer.z), 1,
        () => `${peer.name} · ${peer.ink ? '玄墨' : '明澜'}`, peer.ink);
    }
    for (const item of combatOnly ? [] : interactions.registered ?? []) {
      if (
        item.scene !== sceneKey(scene.ref) ||
        (ctx.state.observing && !item.availableToObserver) ||
        (!item.observationName && item.requiresHuman && ctx.combat.infected)
      )
        continue;
      add(item, 'interactable', item.pos, 0.45, () => item.observationName ?? item.label());
    }
    objects.sort((a, b) => a.meters - b.meters || a.id - b.id);
    // Sample physical surfaces as well: an empty field still has terrain to navigate.
    const surfaces = (combatOnly ? [] : [-0.7, 0, 0.7]).map((x) => {
      ray.set(x, -0.45, 0.5).unproject(camera).sub(eye).normalize();
      const hit = scene.physics.raycast(eye, ray, 80, ignoreTransparent);
      return hit
        ? { name: hit.box.data.tag || hit.box.group, meters: round(hit.dist), position: coords(hit.point) }
        : null;
    });
    const focus = interactions.focused;
    return {
      scene: scene.name,
      objects: objects.slice(0, 18),
      surfaces,
      prompt: focus?.label() ?? '',
      secondaryPrompt: focus?.alt?.label() ?? '',
      talkPrompt: focus?.talk?.label() ?? '',
    };
  };
}
