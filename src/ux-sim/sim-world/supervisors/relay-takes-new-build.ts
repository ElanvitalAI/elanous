import { strictEqual, ok } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { residentOps, writeCurrentGen } from '../../../llm/brain-relay/resident.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { cleanupRelayFixture, freePort, makePack, writeChildScript, spawnRelay, runSwapInChild, makeEnv, readStreamText, TOKEN } from '../../../llm/brain-relay/relay-overlap-fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-TAKES-NEW-BUILD',
  title: 'Busy relay changes build without interrupting turns',
  async run(ctx) {
    const dir = join(ctx.universeRoot, `relay-${ctx.seed}-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    let clock = Date.parse('2026-12-23T12:00:00Z');
    const alerts: string[] = [];
    const ops = residentOps(join(dir, 'observation'), {
      now: () => clock,
      installed: { version: '0.4.28', buildId: 'new-build' },
      probe: () => ({ version: '0.4.27', buildId: 'old-build', pid: 42, startedAt: new Date(clock - 1000).toISOString(), busy: true, running: 1 }),
      breach: detail => alerts.push(detail),
    });
    strictEqual(ops.check().resident, false, 'busy stale relay must require replacement immediately');
    clock += 1_799_999;
    ops.check(); strictEqual(alerts.length, 0);
    clock += 1;
    ops.check(); strictEqual(alerts.length, 1, 'overdue build must alert at 30 minutes');
    ops.check(); strictEqual(alerts.length, 1, 'repeated observations must not duplicate alert');
    const pack = join(dir, 'pack'); makePack(pack, 4);
    // A login of its own: with a ban in force somewhere, a login that nobody can name is refused, and the real one of this computer is not asked.
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: `synthetic-${ctx.seed}` } }));
    const script = writeChildScript(dir), port = await freePort(), env = { ...makeEnv(dir, pack), HOME: dir };
    try {
      writeCurrentGen(join(dir, 'brain-relay'), 1);
      const old = await spawnRelay(env, script, { port, gen: 1 });
      const provider = (capsule: string) => makeHqRelayProvider('claude', {
        url: () => `http://127.0.0.1:${port}`, token: () => TOKEN, capsuleBase: () => capsule,
        fallback: async () => null, mayPay: () => false, log: () => {},
      });
      let finished = false;
      const answer = readStreamText(provider('old'), [{ role: 'user', content: 'STREAM:4000' }], 'old').finally(() => { finished = true; });
      await Bun.sleep(150);
      const start = Date.now();
      const swap = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
      strictEqual(swap.ok, true, swap.detail);
      strictEqual(swap.gen, 2);
      ok(Date.now() - start < 1_800_000, 'replacement within 30 minutes under load');
      strictEqual(finished, false, 'old turn remains in flight after handover');
      strictEqual(await readStreamText(provider('new'), [{ role: 'user', content: 'STREAM:20' }], 'new'), 'g2-0:g2-1:g2-2:g2-3:done');
      strictEqual(await answer, 'g1-0:g1-1:g1-2:g1-3:done', 'old turn finishes without interruption');
      strictEqual(await old.proc.exited, 0, 'old relay exits after draining');
      ctx.recorder.event('relay-replaced-and-drained', {});
      return { ok: true };
    } finally { cleanupRelayFixture(); }
  },
}];
