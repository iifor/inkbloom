import type { ColliderData } from '@/engine/physics/world';
import type { CityCollider } from '@/game/types';

/** Six bounds, yaw and group index. Float64 keeps the original world-space precision. */
const STRIDE = 8;

export interface PackedCityColliders {
  readonly coordinates: Float64Array;
  readonly groups: readonly string[];
  readonly data: readonly ColliderData[];
}

/** Transfer numeric storage instead of cloning thousands of boxes and vector objects. */
export function packCityColliders(boxes: readonly CityCollider[]): PackedCityColliders {
  const coordinates = new Float64Array(boxes.length * STRIDE);
  const groups: string[] = [];
  const groupIds = new Map<string, number>();
  const data: ColliderData[] = [];
  const empty: ColliderData = {};
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    let group = groupIds.get(b.group);
    if (group === undefined) {
      group = groups.length;
      groupIds.set(b.group, group);
      groups.push(b.group);
    }
    const k = i * STRIDE;
    coordinates[k] = b.min.x;
    coordinates[k + 1] = b.min.y;
    coordinates[k + 2] = b.min.z;
    coordinates[k + 3] = b.max.x;
    coordinates[k + 4] = b.max.y;
    coordinates[k + 5] = b.max.z;
    coordinates[k + 6] = b.yaw;
    coordinates[k + 7] = group;
    // Most props have no extra hit information; let structured clone share one empty object.
    data.push(Object.keys(b.data).length ? b.data : empty);
  }
  return { coordinates, groups, data };
}

/** Do no decoding in the message callback. CityScene consumes these in its existing batches. */
export function cityColliders(packed: PackedCityColliders): Iterable<CityCollider> {
  return {
    *[Symbol.iterator]() {
      const { coordinates: c, groups, data } = packed;
      for (let i = 0; i < data.length; i++) {
        const k = i * STRIDE;
        yield {
          group: groups[c[k + 7]!]!,
          min: { x: c[k]!, y: c[k + 1]!, z: c[k + 2]! },
          max: { x: c[k + 3]!, y: c[k + 4]!, z: c[k + 5]! },
          yaw: c[k + 6]!,
          data: data[i]!,
        };
      }
    },
  };
}
