import { SkinnedMesh, type Object3D, type Skeleton } from 'three';

/** SkeletonUtils.clone creates a Skeleton per mesh, even when a character's parts
 * use the same bones and bind pose. Reunite those copies within this owned clone so
 * Three updates and uploads the palette once per character, rather than per part. */
export function shareResidentSkeletons(model: Object3D): void {
  const groups = new Map<string, Skeleton[]>();
  const redundant = new Set<Skeleton>();
  model.traverse((object) => {
    if (!(object instanceof SkinnedMesh)) return;
    const skeleton = object.skeleton;
    const key = skeleton.bones.map((bone) => bone.id).join(',');
    const candidates = groups.get(key) ?? [];
    const same = candidates.find(
      (other) =>
        other.boneInverses.length === skeleton.boneInverses.length &&
        other.boneInverses.every((inverse, i) => inverse.equals(skeleton.boneInverses[i]!)),
    );
    if (same) {
      object.skeleton = same;
      if (same !== skeleton) redundant.add(skeleton);
    } else {
      candidates.push(skeleton);
      groups.set(key, candidates);
    }
  });
  for (const skeleton of redundant) skeleton.dispose();
}
