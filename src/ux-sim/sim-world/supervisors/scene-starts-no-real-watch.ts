// SCENE-STARTS-NO-REAL-WATCH: a rail run whose install is handed in leaves no program running, whoever forgot to hand in the watch.
// 12-29: the real outer watch, started by two scenes, brought the inner watches of a scene's folder to life on the check servers,
// where they filled the memory; checks were killed and counted as red.
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { spawnDoor } from '../../../kit/homeostasis/live.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { programsWithStateIn } from '../scene-children.js';
import type { SimWorldScenario } from '../types.js';

const facts = resolveFacts({ policy: null, actors: [{ id: 'host:fixture', kind: 'host', host: 'fixture', declaredState: 'on', state: 'on', reason: null,
  meta: { hq: true, tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-STARTS-NO-REAL-WATCH', title: 'An install that only a scene saw leaves no program running',
  async run(ctx) {
    const end = (pids: readonly number[]) => { for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch { /* ended */ } };
    try {
      // the count sees a program that the same door did start
      const probe = join(ctx.universeRoot, 'probe'); mkdirSync(probe, { recursive: true });
      assert.equal(spawnDoor([], probe, 'probe', undefined, () => ['/bin/sleep', '60']).ok, true);
      const seen = programsWithStateIn(probe); assert.equal(seen.length, 1); end(seen);

      const stateRoot = join(ctx.universeRoot, 'install'); mkdirSync(stateRoot, { recursive: true });
      const errors: string[] = [];
      const rc = await railLedgerRun([], { stateRoot, host: 'fixture', railAllowed: () => true, readWorldFacts: () => facts, installedCommit: () => 'a'.repeat(40),
        installHost: async () => ({ ok: true, installedSha: 'b'.repeat(40), previousSha: 'a'.repeat(40), screenSha: 'b'.repeat(40) }),
        installProbe: () => undefined, out() {}, err: s => errors.push(s), env: { ELANOUS_ACTOR: 'OP' }, incident() {} },
      { worldHosts: true, pin: 'b'.repeat(40), hosts: 'fixture', railDir: join(stateRoot, 'rail') });
      const left = programsWithStateIn(stateRoot).length;
      ctx.recorder.event('install.programs-left', { left });
      assert.equal(rc, 0, errors.join('\n'));
      assert.equal(left, 0, `${left} program(s) still run after a handed-in install`);
      return { ok: true };
    } finally { end(programsWithStateIn(ctx.universeRoot)); }
  },
}];
