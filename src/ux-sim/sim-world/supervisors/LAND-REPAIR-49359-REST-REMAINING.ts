import assert from 'node:assert/strict';
import { runOnRemote, type GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as clearSuiteScenes } from './goal-clear-suite-83d989c55718-proof.js';

const REGISTRY_TEST = 'test/nexus-registry-bindings.test.ts';
const COMMIT = 'a'.repeat(40);

/**
 * LAND-REPAIR-49359-REST-REMAINING: the original CLEAR-SUITE finding had two
 * observations. The remote gate failed before the registry file could run
 * (SSH returned the gate's rc=97 setup marker), while the same file was green
 * once it ran in the isolated test universe. Keep both observations on the
 * real remote entrypoint so a synthetic green assertion cannot hide transport
 * failure.
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-49359-REST-REMAINING',
  title: 'Remote SSH setup failure is observed, then the registry suite passes in the test universe',
  async run(ctx: SimWorldScenarioContext) {
    const calls: string[][] = [];
    let script = '';
    const runner: GateRemoteRunner = {
      local(command, args) {
        calls.push([command, ...args]);
        if (args[0] === 'cat-file') return { rc: 0, stdout: 'commit\n', stderr: '' };
        if (args[0] === 'rev-parse') return { rc: 0, stdout: `${COMMIT}\n`, stderr: '' };
        return { rc: 0, stdout: '', stderr: '' };
      },
      ssh(host, remoteScript) {
        calls.push(['ssh', host]);
        script = remoteScript;
        return { rc: 97, stdout: '', stderr: '__GATE_REMOTE_INFRA=offline\n' };
      },
    };

    // Real remote-gate preparation/decoding; only the network boundary is faked.
    const remote = runOnRemote({
      repo: process.cwd(), host: 'sim-remote', mirror: '~/mirror/elanous-agent.git',
      commit: COMMIT, mainCommit: COMMIT, argv: ['bun', 'test', REGISTRY_TEST], timeoutMs: 5_000,
    }, runner);
    assert.equal(remote.kind, 'infra');
    assert.equal(remote.stage, 'offline');
    assert.equal(remote.rc, 97);
    assert.equal(remote.reason, 'remote-offline');
    assert.equal(calls.some(([command]) => command === 'ssh'), true);
    assert.match(script, new RegExp(`'bun' 'test' '${REGISTRY_TEST.replaceAll('.', '\\.')}'`));

    // E1 + U1: invoke the already-landed scene through its real entrypoint.
    const existing = clearSuiteScenes.find((scene) => scene.id === 'GOAL-CLEAR-SUITE-83D989C55718-PROOF');
    assert.ok(existing);
    const fixed = await existing.run(ctx);
    assert.deepEqual(fixed, { ok: true });

    ctx.recorder.event('land-repair-49359-remote-ssh', {
      mainFailure: { testFile: REGISTRY_TEST, stage: remote.stage, rc: remote.rc, reason: remote.reason },
      testUniverse: { scene: existing.id, outcome: fixed.ok ? 'green' : 'red' },
    });
    return { ok: true };
  },
}];
