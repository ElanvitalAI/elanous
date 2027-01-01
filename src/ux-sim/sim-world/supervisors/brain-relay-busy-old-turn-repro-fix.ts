import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { writeCurrentGen } from '../../../llm/brain-relay/resident.js';
import { cleanupRelayFixture, freePort, makeEnv, makePack, readStreamText, runSwapInChild, spawnRelay, TOKEN, writeChildScript } from '../../../llm/brain-relay/relay-overlap-fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAIN-RELAY-BUSY-OLD-TURN-REPRO-FIX',
  title: 'An old busy turn finishes while the replacement serves a new turn',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'sim-relay-overlap-'));
    try {
      const pack = join(dir, 'pack');
      makePack(pack, 4);
      const script = writeChildScript(dir);
      const port = await freePort();
      const env = { ...makeEnv(dir, pack), HOME: dir, LLM_ACCOUNT_POLICY_PACK: join(dir, 'absent-account-policy.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: '' };
      writeCurrentGen(join(dir, 'brain-relay'), 1);
      const old = await spawnRelay(env, script, { port, gen: 1 });
      const provider = (capsule: string) => makeHqRelayProvider('claude', {
        url: () => `http://127.0.0.1:${port}`, token: () => TOKEN,
        capsuleBase: () => capsule, fallback: async () => null, mayPay: () => false, log: () => {},
      });
      let ended = false;
      const answer = readStreamText(provider('old'), [{ role: 'user', content: 'STREAM:4000' }], 'old')
        .finally(() => { ended = true; });
      // Allow the old relay to accept the streaming request before initiating the handover.
      await Bun.sleep(150);
      const start = Date.now();
      const swap = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
      assert.equal(swap.ok, true, swap.detail);
      assert.equal(swap.gen, 2);
      // source: #53159 — the resident overlap handover must not wait for the stale-build alert boundary.
      assert.ok(Date.now() - start < 1_800_000);
      assert.equal(ended, false);
      assert.equal(await readStreamText(provider('new'), [{ role: 'user', content: 'STREAM:20' }], 'new'), 'g2-0:g2-1:g2-2:g2-3:done');
      assert.equal(await answer, 'g1-0:g1-1:g1-2:g1-3:done');
      assert.equal(await old.proc.exited, 0);
      ctx.recorder.event('relay-handover', { old: 'finished', replacement: 'served', generation: swap.gen });
      return { ok: true as const };
    } finally {
      cleanupRelayFixture();
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
