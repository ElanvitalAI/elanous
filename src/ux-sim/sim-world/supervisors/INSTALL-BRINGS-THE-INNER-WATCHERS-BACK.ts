import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { outerPass } from '../../../kit/homeostasis/outer.js';
import { outerPorts } from '../../../kit/homeostasis/live.js';
import { parseKitPolicy, readKitPolicyRaw } from '../../../kit/homeostasis/spec.js';
import type { SimWorldScenario } from '../types.js';

const sha = 'b'.repeat(40);
const facts = resolveFacts({ policy: null, actors: ['fixture', 'other'].map(host => ({ id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
  meta: { hq: host === 'fixture', tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INSTALL-BRINGS-THE-INNER-WATCHERS-BACK', title: 'An HQ install wakes the inner watchers',
  async run(ctx) {
    const root = ctx.universeRoot;
    const jobs: Promise<void>[] = [];
    const run = async (label: string, hosts: string, outcome: 'ok' | 'fail' | 'same', launch: (root: string, watcher: string) => { ok: boolean; line: string }) => {
      const stateRoot = join(root, label); mkdirSync(stateRoot, { recursive: true });
      const errors: string[] = [];
      const rc = await railLedgerRun([], { stateRoot, host: 'fixture', railAllowed: () => true, readWorldFacts: () => facts,
        installedCommit: () => 'a'.repeat(40), installHost: async () => outcome === 'fail'
          ? { ok: false, installedSha: null, detail: 'fixture failure' }
          : { ok: true, installedSha: sha, previousSha: outcome === 'same' ? sha : 'a'.repeat(40), screenSha: sha },
        launchOuter: launch, installProbe: () => undefined, out() {}, err: s => errors.push(s), env: { ELANOUS_ACTOR: 'OP' }, incident() {} },
      { worldHosts: true, pin: sha, hosts, railDir: join(stateRoot, 'rail') });
      return { stateRoot, rc, errors };
    };
    const policy = parseKitPolicy(readKitPolicyRaw()).policy!;
    const started: string[] = [];
    const installed = await run('changed', 'fixture', 'ok', (stateRoot, watcher) => {
      const live = outerPorts(stateRoot, policy);
      const p = { ...live, heartbeat: () => null, innerPid: () => null, currentBuild: () => 'new',
        spawnInner: (id: string) => { started.push(id); return { ok: true, line: 'started' }; },
        door: () => ({ ok: true, line: 'fixture' }), triggerRegistered: () => true,
        card: () => false, digest: () => {}, finding: () => {}, record: () => {}, facts: () => {},
        playbook: () => ({ playbook: 'fixture', usedDefault: false, hosts: [], trail: [], failed: [], cards: 0, done: true }) };
      jobs.push(new Promise((resolve, reject) => setTimeout(() => {
        try {
          outerPass(watcher, policy.ring[watcher]!, policy, p);
          outerPass('GUARDIAN', policy.ring.GUARDIAN!, policy, p);
          outerPass(watcher, policy.ring[watcher]!, policy, p);
          resolve();
        } catch (error) { reject(error); }
      }, 0)));
      return { ok: true, line: 'started' };
    });
    assert.equal(installed.rc, 0, installed.errors.join('\n'));
    await Promise.all(jobs);
    assert.deepEqual([...started].sort(), [...policy.ring.OP!].sort());
    let calls = 0;
    const failure = await run('outer-fail', 'fixture', 'ok', () => { calls++; return { ok: false, line: 'fixture failure' }; });
    assert.equal(failure.rc, installed.rc); assert.equal(calls, 1); assert.match(failure.errors.join('\n'), /outer watch not started.*fixture failure/);
    const busy = await run('outer-busy', 'fixture', 'ok', () => { calls++; return { ok: true, line: 'still running' }; });
    assert.equal(busy.rc, installed.rc); assert.equal(calls, 2);
    for (const [label, hosts, outcome] of [['remote', 'other', 'ok'], ['same', 'fixture', 'same'], ['failed', 'fixture', 'fail']] as const) {
      const result = await run(label, hosts, outcome, () => { calls++; return { ok: true, line: 'unexpected' }; });
      assert.equal(calls, 2, label); if (outcome === 'fail') assert.notEqual(result.rc, 0); else assert.equal(result.rc, 0);
    }
    assert.ok(existsSync(join(installed.stateRoot, 'homeostasis', 'leases')));
    ctx.recorder.event('install.outer-watch', { started, cases: 6 });
    return { ok: true };
  },
}];
