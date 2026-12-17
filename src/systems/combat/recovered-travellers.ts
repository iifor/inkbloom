import { Vector3, type Object3D } from 'three';
import type { GameContext } from '@/game/types';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { loadResident, modelForResident, residentMotions } from '@/systems/figures/resident-models';
import { recoveryMelt } from '@/systems/figures/ink-transition';
import { hashString, hashInts } from '@/world/math/hash';
import { inkFighter, npcBattles, type NpcFighter } from './npc-combat';

// Outside streamed villages, keep the recovered resident visible on the road.
// The village takes ownership as soon as its normal resident controller arrives.
export class RecoveredTravellers {
  private readonly walking = new Map<
    string,
    { fighter: NpcFighter; model?: ResidentFigure; goal: { x: number; z: number } }
  >();
  constructor(
    private readonly ctx: GameContext,
    private readonly root: Object3D,
  ) {}

  sync(): void {
    if (typeof window === 'undefined') return;
    const { state, player, scenes, wilderness } = this.ctx;
    const people = npcBattles(this.ctx).people;
    const near = new Set<string>();
    for (const [id, record] of state.infectedPeople) {
      const p = record.returnFrom;
      if (
        !p ||
        record.lost ||
        !record.defeated ||
        Math.hypot(player.position.x - p.x, player.position.z - p.z) > 100
      )
        continue;
      const current = this.walking.get(id);
      if (Array.from(people).some((f) => f !== current?.fighter && f.person === id)) continue;
      near.add(id);
      if (current) continue;
      const key = id.replace(/^resident:rescued:/, '');
      const home = state.rescueHomes.get(key);
      const towns = wilderness.entrancesNear(p.x, p.z, 1);
      const town =
        towns.find((t) => t.cityId === home?.city) ??
        towns.sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
      const seed =
        home && town
          ? hashInts(this.ctx.cities.byId(home.city)?.seed ?? town.seed, hashString(key))
          : Number(id.slice(9)) || hashString(id);
      const variant = modelForResident(seed, wilderness.planet?.region(p.x, p.z)?.name);
      const fighter = inkFighter(this.ctx, scenes.active.physics, new Vector3(p.x, p.y, p.z), id, undefined, variant);
      this.walking.set(id, { fighter, goal: town ?? p });
      void loadResident(variant)
        .then((source) => {
          const current = this.walking.get(id);
          if (current?.fighter !== fighter) return;
          current.model = new ResidentFigure(source, 0, residentMotions(variant), seed, (x, z) =>
            wilderness.heightAt(x, z),
          );
          current.model.root.position.copy(fighter.position);
          this.root.add(current.model.root);
        })
        .catch(() => this.remove(id, fighter));
    }
    for (const [id, entry] of this.walking) if (!near.has(id)) this.remove(id, entry.fighter);
  }

  update(dt: number): void {
    for (const [id, { fighter, model, goal }] of this.walking) {
      const record = this.ctx.state.infectedPeople.get(id);
      if (!record?.returnFrom || !model) continue;
      const melt = recoveryMelt(this.ctx, id);
      if (melt <= 0) fighter.update(dt, (x, z) => this.ctx.wilderness.heightAt(x, z));
      if (melt <= 0 && fighter.busy) {
        model.root.position.copy(fighter.position);
        if (fighter.target || fighter.approachHeading !== undefined) model.root.rotation.y = fighter.approachHeading ??
          Math.atan2(fighter.target!.position.x - fighter.position.x, fighter.target!.position.z - fighter.position.z);
        model.showInfection(melt);
        model.combatPose(dt, fighter);
        continue;
      }
      const heading =
        melt > 0
          ? undefined
          : fighter.battles.alarms.resumeRoutine(
              fighter,
              goal,
              dt,
              (x, z) => this.ctx.wilderness.heightAt(x, z),
              [],
            );
      model.root.position.copy(fighter.position);
      if (heading !== undefined) model.root.rotation.y = heading;
      model.showInfection(melt);
      model.update(dt, false, heading === undefined ? 'idle' : 'walk');
      if (heading !== undefined) {
        const { x, y, z } = fighter.position;
        this.ctx.state.infectedPeople.set(id, {
          ...record,
          returnFrom: { scene: record.returnFrom.scene, x, y, z },
        });
      }
    }
  }

  private remove(id: string, fighter: NpcFighter): void {
    const entry = this.walking.get(id);
    if (entry?.fighter !== fighter) return;
    fighter.dispose();
    entry.model?.dispose();
    this.walking.delete(id);
  }
  dispose(): void {
    for (const [id, entry] of this.walking) this.remove(id, entry.fighter);
  }
}
