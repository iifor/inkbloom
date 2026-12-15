import { describe, expect, it } from 'vitest';
import { recommendFaction } from '@/world/faction-hint';
import { createWorldState, cityStates } from '@/world/state';
import { createWilderness } from '@/world/wilderness/generator';
import { layoutCache } from '@/world/net/patch-context';

describe('recommendFaction', () => {
  it('recommends villager when closer to an occupied village, and ink when closer to a peaceful/restored village', () => {
    const state = createWorldState('hint-test', 7);
    const land = createWilderness(7);
    const town = land.entranceInCell(0, 0)!;
    cityStates(state, town.cityId, layoutCache(land)(town.cityId)!);
    const village = state.cities.get(town.cityId)!;
    const nearPos = { x: town.x + town.size / 2 + 25, z: town.z };

    village.peaceful = false;
    village.completed = false;
    const nearOccupied = recommendFaction(land, state, { kind: 'wild' }, nearPos);
    expect(nearOccupied.recommended).toBe('villager');
    expect(nearOccupied.ink?.label).toBe('玄墨聚落');

    village.peaceful = true;
    const nearPeaceful = recommendFaction(land, state, { kind: 'wild' }, nearPos);
    expect(nearPeaceful.recommended).toBe('ink');
    expect(nearPeaceful.human?.label).toBe('明澜村落');
  });

  it('uses the current city status immediately when observing inside a village', () => {
    const state = createWorldState('hint-city', 7);
    const land = createWilderness(7);
    const town = land.entranceInCell(0, 0)!;
    cityStates(state, town.cityId, layoutCache(land)(town.cityId)!);
    const village = state.cities.get(town.cityId)!;

    village.peaceful = false;
    village.completed = false;
    const inOccupied = recommendFaction(
      land,
      state,
      { kind: 'city', id: town.cityId },
      { x: town.x, z: town.z },
    );
    expect(inOccupied.recommended).toBe('villager');

    village.completed = true;
    const inRestored = recommendFaction(
      land,
      state,
      { kind: 'city', id: town.cityId },
      { x: town.x, z: town.z },
    );
    expect(inRestored.recommended).toBe('ink');
    expect(inRestored.human?.label).toBe('明澜村落（祭坛修过）');
  });

  it('accounts for nearby online peers and counts both factions', () => {
    const state = createWorldState('hint-peers', 7);
    const land = createWilderness(7);
    const origin = { x: 100, z: 100 };

    const nearHumanPeer = recommendFaction(land, state, { kind: 'wild' }, origin, [
      { faction: 'villager', x: 112, z: 100 },
      { faction: 'villager', x: 180, z: 100 },
      { faction: 'ink', x: 240, z: 100 },
    ]);
    expect(nearHumanPeer.recommended).toBe('ink');
    expect(nearHumanPeer.human?.label).toBe('明澜玩家');
    expect(nearHumanPeer.counts).toEqual({ villagers: 2, inks: 1 });

    const nearInkPeer = recommendFaction(land, state, { kind: 'wild' }, origin, [
      { faction: 'villager', x: 240, z: 100 },
      { faction: 'ink', x: 110, z: 100 },
    ]);
    expect(nearInkPeer.recommended).toBe('villager');
    expect(nearInkPeer.ink?.label).toBe('玄墨玩家');
    expect(nearInkPeer.counts).toEqual({ villagers: 1, inks: 1 });
  });

  it('recommends villager when standing next to an active wild ink occupation', () => {
    const state = createWorldState('hint-occ', 7);
    const land = createWilderness(7);
    const town = land.entranceInCell(0, 0)!;
    cityStates(state, town.cityId, layoutCache(land)(town.cityId)!);
    state.cities.get(town.cityId)!.peaceful = true;
    const pos = { x: town.x + town.size / 2 + 60, z: town.z };
    state.clock = 60;
    state.wildOccupations.set('occ-1', {
      x: pos.x + 15,
      z: pos.z,
      radius: 12,
      startedAt: 0,
      members: ['occ-1'],
    });

    const hint = recommendFaction(land, state, { kind: 'wild' }, pos);
    expect(hint.recommended).toBe('villager');
    expect(hint.ink?.label).toBe('墨怪聚集处');
  });
});
