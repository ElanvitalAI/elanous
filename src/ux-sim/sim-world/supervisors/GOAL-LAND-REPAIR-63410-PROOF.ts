import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63410-PROOF',
  title: 'Live talk carries safe names and explains a missing key',
  async run({ universeRoot, recorder }) {
    const root = join(universeRoot, 'live-names');
    mkdirSync(root, { recursive: true });
    const named = world(join(root, 'named'), { names: async () => ['릴리스', 'private@example.com'] });
    const talk = await named.press();
    try {
      const deadline = Date.now() + 8000; // not-policy: test patience for the fake service
      while (named.posted.length === 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 10));
      const instructions = String(named.posted[0]?.body.session.instructions ?? '');
      const noKey = world(join(root, 'no-key'), { keyed: false });
      const refusal = await noKey.client.fetchJson<{ ok?: boolean; why?: string; message?: string }>('', { method: 'POST', body: JSON.stringify({ do: 'start', sdp: 'v=0 offer', names: ['릴리스'] }) });
      const observed = { opened: named.posted.length === 1, name: instructions.includes('["릴리스"]'), privateExcluded: !instructions.includes('private@example.com'), refused: refusal.ok === false && refusal.why === 'no-key', explained: typeof refusal.message === 'string' && /\S/.test(refusal.message) };
      recorder.event('live-eyes.names-and-refusal', observed);
      return Object.values(observed).every(Boolean) ? { ok: true } : simWorldFailure(JSON.stringify(observed), 'live talk names or refusal missing');
    } finally { talk.end(); }
  },
}];
