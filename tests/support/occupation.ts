import type { Wilderness } from '@/world/wilderness/generator';
import { chunkMinglanInfluence, wildMonstersInChunk } from '@/world/wilderness/wild-monsters';

export function findOccupationPack(w: Wilderness, progress: (id: string) => number) {
  for (let cx = -7; cx <= 7; cx++)
    for (let cz = -7; cz <= 7; cz++) {
      const sat = chunkMinglanInfluence(w, cx, cz, progress);
      const pack = wildMonstersInChunk(w, cx, cz, sat).filter((m) => Number(m.id.split(':')[1]) >= 100);
      if (
        pack.length >= 3 &&
        !w.townAt(pack[0]!.x, pack[0]!.z, 40) &&
        Math.max(...pack.map((m) => m.y)) - Math.min(...pack.map((m) => m.y)) < 1.5
      )
        return pack;
    }
  throw new Error('No test pack found');
}
