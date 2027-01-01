// Partial LIVE-EYES-OUR-NAMES: two typed corrections are retained locally, without exporting the project ledger.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { correctedNames } from '../../../../apps/pwa/src/lib/live-eyes/names.js';
import { world } from './LIVE-EYES-TALK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const until = async (test: () => boolean): Promise<void> => {
  const end = Date.now() + 8000; // not-policy: test patience
  while (!test()) { assert.ok(Date.now() < end, 'expected live talk state before timeout'); await new Promise((done) => setTimeout(done, 10)); }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-OUR-NAMES', title: 'A repeated typed correction stays on this device',
  async run(ctx) {
    const privacyRoot = join(ctx.universeRoot, 'privacy'); mkdirSync(privacyRoot, { recursive: true });
    const privacy = world(privacyRoot, { names: async () => ['릴리스', 'person@example.com', '+1 555 123 4567', 'sk-abcdef123456'] });
    const privacyTalk = await privacy.press();
    try {
      await until(() => privacy.posted.length === 1);
      const instructions = String(privacy.posted[0]!.body.session.instructions);
      assert.ok(instructions.includes('["릴리스"]'), `expected the project name alone, observed ${instructions}`);
      for (const secret of ['person@example.com', '+1 555 123 4567', 'sk-abcdef123456']) {
        assert.ok(!instructions.includes(secret), `expected private identifier excluded, observed ${secret}`);
      }
    } finally { privacyTalk.end(); }
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
    {
      for (let i = 0; i < 2; i++) {
        const root = join(ctx.universeRoot, `names-${i}`); mkdirSync(root, { recursive: true });
        const device = world(root, { autoDisplay: false, storage });
        const talk = await device.press();
        try {
          await until(() => device.posted.length === 1 && talk.view().money !== null);
          device.service({ type: 'session.started' });
          device.service({ type: 'session.input_transcript.delta', delta: 'release open' });
          device.service({ type: 'session.delegation.created', delegation: { id: 'work', target: 'client' } });
          await until(() => talk.view().job?.state === 'heard');
          assert.equal(talk.view().job?.sentence, 'release open', 'expected the heard sentence before editing');
          talk.editJob(); talk.startJob('릴리스 open');
          assert.deepEqual(correctedNames(storage), i === 0 ? [] : ['릴리스'], 'expected the word only after the second edit');
        } finally { talk.end(); }
      }
      assert.deepEqual(correctedNames(storage), ['릴리스'], 'expected the next local reader to see the repeated word');
      ctx.recorder.event('desktop.live-eyes-local-correction', { seed: ctx.seed });
      const nextRoot = join(ctx.universeRoot, 'next-session'); mkdirSync(nextRoot, { recursive: true });
      const next = world(nextRoot, { storage });
      const talk = await next.press();
      try {
        await until(() => next.posted.length === 1);
        const instructions = String(next.posted[0]!.body.session.instructions);
        assert.ok(instructions.includes('["릴리스"]'), `expected the corrected name in the next session, observed ${instructions}`);
      } finally { talk.end(); }
      return simWorldFailure('Not yet measured: project name in heard sentence', 'project vocabulary not implemented');
    }
  },
}];
