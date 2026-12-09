import avatarClips from './ink-avatar-clips.json';
import catalogue from './ink-clips.json';
import type { WildModelKey } from './wild-models';

const clips: Readonly<Record<WildModelKey, Readonly<Partial<Record<string, number>>>>> = { ...catalogue, ...avatarClips };
export default clips;
