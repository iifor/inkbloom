/** The preview is on dry land. Allow space below a swimmer's hands and an
 * actual gap below a hovering character, including imported clip names. */
export function previewStage(action: string) {
  const name = action
    .replace(/^(?:clip|hclip|rmot):/, '')
    .split('|')
    .pop()!
    .toLowerCase();
  const swimming = /^(swim(?:ming)?|tread(?:water)?)$/.test(name);
  const flying = /^(?:fly(?:ing)?|hover)(?:$|[_ ])/i.test(name);
  const falling = /^(?:down|death|die|defeat)/.test(name);
  return { swimming, falling, lift: swimming ? 0.55 : flying ? 0.65 : 0 };
}
