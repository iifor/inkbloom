// Shared helper for inspecting native GLB animation clips on both Ink Monster (玄墨)
// and 3D Human (明澜) models: normalizes armature prefixes, translates clip names to
// concise Chinese labels, and semantically matches clips to gameplay states.
import type * as THREE from 'three';

export interface NativeClipInfo {
  /** Exact clip name inside gltf.animations. */
  readonly raw: string;
  /** Cleaned short name without armature prefix. */
  readonly short: string;
  /** Concise Chinese label for the preview UI. */
  readonly label: string;
}

/** Strip common GLB armature prefixes like "CharacterArmature|", "MonsterArmature_". */
export function shortClipName(raw: string): string {
  const pipe = raw.lastIndexOf('|');
  const trimmed = pipe >= 0 ? raw.slice(pipe + 1) : raw;
  // Older creature rigs use "FrogArmature|Frog_Attack".
  if (pipe >= 0) {
    const animal = raw.slice(0, pipe).replace(/Armature$/i, '');
    if (animal && trimmed.toLowerCase().startsWith(animal.toLowerCase() + '_'))
      return trimmed.slice(animal.length + 1);
  }
  const under = trimmed.lastIndexOf('_');
  // Preserve names like "Attack_1" or "Idle_2" while stripping "Rig_Idle" / "Armature_Walk".
  if (under > 0 && !/^\d+$/.test(trimmed.slice(under + 1))) {
    const prefix = trimmed.slice(0, under).toLowerCase();
    if (/(armature|rig|skeleton|root|monster|character|animal|mesh|hero)/.test(prefix)) {
      return trimmed.slice(under + 1);
    }
  }
  return trimmed;
}

// Match a motion name, never the "hop" at the end of a melee Chop.
export const JUMP_CLIP = /^(?:jump|hop|leap)/i;

const CLIP_LABELS: readonly [RegExp, string][] = [
  [/^idle[_\s-]?attack|combat[_\s-]?idle/i, '戒备'],
  [/^idle[_\s-]?2|idle[_\s-]?b/i, '闲立'],
  [/^idle/i, '待机'],
  [/^fly(ing)?[_\s-]?fast|fly[_\s-]?run/i, '疾飞'],
  [/^fly(ing)?[_\s-]?attack/i, '俯冲攻击'],
  [/^hover$/i, '悬停'],
  [/^fly(ing)?|hover|float/i, '飞翔'],
  [/^walk[_\s-]?carry|carry/i, '搬运'],
  [/^walk|crawl|slither|creep/i, '行走'],
  [/^run|sprint|gallop|fast|charge/i, '疾驰'],
  [/^jump[_\s-]?idle|fall/i, '滞空'],
  [/^jump[_\s-]?land|land/i, '落地'],
  [JUMP_CLIP, '跳跃'],
  [/^roll|dodge|tumble/i, '翻滚'],
  [/^bite|chomp/i, '撕咬'],
  [/^punch|fist/i, '挥拳'],
  [/^sword|slash|cleave|swing|chop/i, '挥斩'],
  [/^headbutt|ram|gore/i, '冲撞'],
  [/^spell|cast|magic|chant/i, '施法'],
  [/^shoot|spit|fire|throw|breath/i, '喷射'],
  [/^attack[_\s-]?2|heavy[_\s-]?attack|special/i, '重击'],
  [/^attack|strike|claw|kick/i, '攻击'],
  [/^hit|hurt|damage|flinch/i, '受击'],
  [/^death|die|defeat/i, '倒地'],
  [/^wave|hello|greet/i, '招手'],
  [/^dance|cheer|victory|celebrate/i, '欢呼'],
  [/^yes|nod/i, '点头'],
  [/^no|shake/i, '摇头'],
  [/^duck|crouch|sneak/i, '伏低'],
  [/^eat|graz|peck/i, '觅食'],
  [/^sit/i, '坐下'],
  [/^sleep|lie|rest/i, '歇息'],
  [/^treadwater/i, '浮水'],
  [/^swim/i, '游泳'],
  [/^block|guard|shield/i, '格挡'],
];

export function labelForClip(raw: string): string {
  const short = shortClipName(raw);
  for (const [pattern, label] of CLIP_LABELS) {
    if (pattern.test(short)) return label;
  }
  return short;
}

/** Deduplicate and label all usable clips from a GLTF animation array. */
export function describeClips(clips: readonly THREE.AnimationClip[]): NativeClipInfo[] {
  const out: NativeClipInfo[] = [];
  const labelCounts = new Map<string, number>();
  for (const clip of clips) {
    if (!clip.name || clip.duration <= 0.01) continue;
    const short = shortClipName(clip.name);
    const base = labelForClip(clip.name);
    const seen = labelCounts.get(base) ?? 0;
    labelCounts.set(base, seen + 1);
    out.push({
      raw: clip.name,
      short,
      label: seen === 0 ? base : `${base}${seen + 1}`,
    });
  }
  return out;
}

/** Pick the first clip key matching any regex in priority order. */
export function matchClip(keys: readonly string[], patterns: readonly RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const found = keys.find((k) => pattern.test(shortClipName(k)));
    if (found) return found;
  }
  return undefined;
}
