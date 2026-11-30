import { serve } from '../../server/serve';
import { WorldHost } from '../../src/world/net/host';
import { createWorldState } from '../../src/world/state';
const host = new WorldHost(createWorldState('ink-net-qa', 7));
await serve(host, {port:5198,bind:'127.0.0.1'});
console.log('QA multiplayer listening 5198');
