import { isAlternate, isHeavy, type MoveVariant, type ModelKey } from './role-combat';
import { color, type ColorKey } from './palette';

type Stroke = 'cut' | 'chop' | 'sweep' | 'jab' | 'staff' | 'arrow' | 'bolt' | 'daggers' | 'spell';
function stroke(shape: Stroke, pigment: ColorKey, tilt: number, width: number, beat: number) {
  return { shape, tint: color(pigment), tilt, width, beat };
}

// Tilt sets the plane of the stroke. Beat is the impact pose within the source clip.
export const ATTACK_MOTION = {
  'inkbloom/Yanzhou': stroke('cut', 'teal', -0.54, 0.044, 0.49),
  'inkbloom/Zhutang': stroke('bolt', 'red', 0, 0.047, 0.42),
  assassin: stroke('jab', 'purple', -0.22, 0.038, 0.43),
  archer: stroke('arrow', 'teal', 0, 0.034, 0.42),
  yongchao: stroke('sweep', 'teal', 0.2, 0.065, 0.46),
  feiling: stroke('bolt', 'pink', 0, 0.047, 0.46),
  rogue: stroke('cut', 'teal', -0.54, 0.044, 0.49),
  barbarian: stroke('chop', 'orange', -1.20, 0.095, 0.58),
  knight: stroke('sweep', 'sky', 0.18, 0.063, 0.53),
  'animated/BaseCharacter': stroke('jab', 'cream', 0, 0.06, 0.43),
  'rpg/Cleric': stroke('staff', 'yellow', -0.93, 0.062, 0.54),
  'rpg/Ranger': stroke('arrow', 'sprout', 0, 0.027, 0.27),
  mage: stroke('bolt', 'purple', 0, 0.047, 0.46),
  'rogue-hooded': stroke('cut', 'slateTile', 0.64, 0.05, 0.47),
  'rpg/Rogue': stroke('daggers', 'pink', -0.63, 0.032, 0.44),
  'rpg/Warrior': stroke('sweep', 'red', -0.30, 0.082, 0.56),
  'rpg/Wizard': stroke('spell', 'purple', 0, 0.072, 0.60),
} satisfies Record<ModelKey, ReturnType<typeof stroke>>;

const cross = stroke('daggers', 'purple', 0.62, 0.045, 0.49);
const shadow = stroke('daggers', 'blue', -0.48, 0.062, 0.43);
const volley = stroke('arrow', 'sprout', 0, 0.04, 0.42);
const cloud = stroke('arrow', 'yellow', 0, 0.064, 0.42);
const inkPalm = stroke('jab', 'teal', 0.16, 0.058, 0.43);
const landscape = stroke('sweep', 'teal', -0.16, 0.084, 0.49);
const petals = stroke('spell', 'pink', 0, 0.051, 0.42);
const blossom = stroke('spell', 'red', 0, 0.086, 0.42);

export function strokeMotion(model: ModelKey, variant?: MoveVariant) {
  if (model === 'inkbloom/Yanzhou') {
    if (variant === 'follow') return inkPalm;
    if (variant === 'heavy') return landscape;
  }
  if (model === 'inkbloom/Zhutang') {
    if (variant === 'follow') return petals;
    if (variant === 'heavy') return blossom;
  }
  if (model === 'assassin') {
    if (variant === 'follow') return cross;
    if (variant === 'heavy') return shadow;
  }
  if (model === 'archer') {
    if (variant === 'follow') return volley;
    if (variant === 'heavy') return cloud;
  }
  let motion = ATTACK_MOTION[model];
  if (isAlternate(variant)) {
    const other = model === 'rpg/Cleric' ? ATTACK_MOTION['rpg/Wizard'] : ATTACK_MOTION['rpg/Cleric'];
    motion = { ...other, tint: motion.tint };
  }
  if (isHeavy(variant)) return { ...motion, width: motion.width * 1.65 };
  return motion;
}

export const CONTACT_PHASE = 0.38;
export const DRAW_PHASE = 0.30;

function releaseStart(model: ModelKey, variant?: MoveVariant): number {
  if (model === 'rpg/Ranger') return CONTACT_PHASE;
  return isHeavy(variant) ? DRAW_PHASE : 0;
}

/** The held pose is already partway into the native clip when the button is released. */
export function releasePhase(model: ModelKey, variant: MoveVariant | undefined, elapsed: number): number {
  const start = releaseStart(model, variant);
  return start + (1 - start) * elapsed;
}

export function contactPhase(model: ModelKey, variant?: MoveVariant): number {
  const start = releaseStart(model, variant);
  return (CONTACT_PHASE - start) / (1 - start);
}

/** Keep each clip's impact at the gameplay contact frame. Ease into the anticipation,
 * accelerate through the strike and briefly settle into the authored follow-through. */
export function attackClipPhase(key: ModelKey, phase: number, variant?: MoveVariant): number {
  const t = Math.min(1, Math.max(0, phase));
  const beat = strokeMotion(key, variant).beat;
  if (t <= CONTACT_PHASE) {
    const k = t / CONTACT_PHASE;
    return beat * (0.38 * k + 0.62 * k ** 3);
  }
  const k = (t - CONTACT_PHASE) / (1 - CONTACT_PHASE);
  return beat + (1 - beat) * (1 - (1 - k) ** 2);
}
