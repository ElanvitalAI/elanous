// The phone uses its own key at the real listener and the real share route; only its brain is played.
import { spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { claimPhoneInvite, makePhoneInvite } from '../../../auth/phone-keys.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { readShared } from '../../../share/shared-thing.js';
import { shareWorld } from './share-needs-the-key.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAID-WORDS-IN-MY-SPELLING', title: 'A phone speaks in my spellings without changing typed words',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const previous = getTestStateRoot();
    setTestStateRoot(ctx.universeRoot);
    const history = new DaemonSessionHistory({ diskDir: join(ctx.universeRoot, 'chats') });
    const world = await shareWorld(ctx.universeRoot, key => buildNexusWsBridgeAuth(key, { configDir: ctx.universeRoot }).wsAuthVerifier!, undefined, { history, toolCwd: ctx.universeRoot });
    const seen: string[] = [];
    const brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async turn => {
      const text = turn.messages?.filter(m => m.role === 'user').at(-1)?.content;
      seen.push(typeof text === 'string' ? (readShared(text)?.said ?? text) : JSON.stringify(text));
      turn.callbacks?.onText?.('네.', '네.');
      turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: '네.' }]);
      return { stopReason: 'end_turn', finalText: '네.' };
    });
    const key = claimPhoneInvite(makePhoneInvite({ dir: ctx.universeRoot }).code, 'iPhone', { dir: ctx.universeRoot })!.key;
    const request = (path: string, method: string, body?: unknown, token = world.key) => fetch(`${world.own}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const original = '어 엘라노스 릴리스 노트 음 짧게 해 줘.';
    const send = (id: string, said: string, spoken?: boolean) => request('/v1/share', 'POST', { key: `${id}-${ctx.engine}-${ctx.seed}`, to: { kind: 'new' }, said, spoken, things: [{ kind: 'text', title: '말로 보냄' }] }, key);
    const waitFor = async (count: number) => { for (let i = 0; i < 500 && seen.length < count; i++) await Bun.sleep(10); }; // wait-reason: real asynchronous chat turn starts after the share receipt
    try {
      assert.equal((await request('/v1/quick/said', 'POST', { heard: '엘라노스', meant: '엘라누스' })).status, 200, 'dictionary save');
      const listing = await (await request('/v1/quick/said', 'GET')).json() as { hints: string[] };
      assert.deepEqual(listing.hints, ['엘라누스'], 'recognizer hints');
      assert.equal((await send('spoken', original, true)).status, 200, 'spoken share accepted');
      await waitFor(1);
      assert.equal(seen[0], '엘라누스 릴리스 노트 짧게 해 줘.', 'spoken text cleaned');
      assert.equal((await send('typed', original)).status, 200, 'typed share accepted');
      await waitFor(2);
      assert.equal(seen[1], original, 'typed text unchanged');
      assert.equal((await send('edge', '엘라노스판 어음', true)).status, 200, 'edge share accepted');
      await waitFor(3);
      assert.equal(seen[2], '엘라노스판 어음', 'longer words unchanged');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error), 'spoken spellings'); }
    finally { brain.mockRestore(); world.stop(); setTestStateRoot(previous ?? null); }
  },
}];
