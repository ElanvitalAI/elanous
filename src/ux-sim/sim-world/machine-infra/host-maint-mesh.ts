import { join } from 'node:path';
import { resourceFacts, type HostFact } from '../../../kit/resource-facts/index.js';
import { readResOpsLedger } from '../../../kit/res-ops/actor-ledger.js';
import { runResOpsCli } from '../../../kit/res-ops/cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKER-HOST-SSH-MESH-3',
  title: 'Host maintenance reports worker-to-worker SSH failures and recovery through host exec',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'host-maint-mesh');
    const host = `worker-a-${ctx.seed}`;
    const peer = `worker-b-${ctx.seed}`;
    const hosts: HostFact[] = [host, peer].map(alias => ({
      host: alias, hq: false, health: 'healthy', roles: ['test'], paid: false, paidApproved: true,
      priority: 0, ncpu: null, note: null, source: 'ledger',
    }));
    const facts = {
      ...resourceFacts({ policyFile: join(stateRoot, 'policy.json'), ledgerPath: join(stateRoot, 'world.jsonl') }),
      hosts,
    };
    const cases = [
      { name: 'missing-peer-key', peer, exitCode: 255, stderr: 'Permission denied (publickey).', status: 'failed' },
      { name: 'stale-address', peer, exitCode: 255, stderr: 'ssh: connect to host 192.0.2.99 port 22: Connection refused', status: 'failed' },
      { name: 'recovered', peer, exitCode: 0, stderr: '', status: 'ok' },
      { name: 'unknown-peer', peer: 'unknown-worker', exitCode: 255, stderr: '', status: 'refused' },
    ];
    for (const scenario of cases) {
      let calls = 0;
      const code = await runResOpsCli('host-maint', [
        '--state-dir', stateRoot, '--actor', 'RES', '--mode', 'mesh-check', '--host', host, '--peer', scenario.peer,
      ], {
        facts,
        now: () => Date.UTC(2026, 11, 6),
        transport: request => {
          calls++;
          if (request.host !== host || !request.command.endsWith(` -- ${scenario.peer} true`)) {
            throw new Error('Unexpected mesh execution request');
          }
          return { exitCode: scenario.exitCode, signal: null, stdout: '', stderr: scenario.stderr };
        },
      });
      const row = readResOpsLedger(stateRoot).entries.at(-1);
      const expectedCalls = scenario.status === 'refused' ? 0 : 1;
      const observed = { name: scenario.name, code, calls, status: row?.status };
      ctx.recorder.event('host-maint-mesh:check', observed);
      if (code !== (scenario.status === 'ok' ? 0 : 1) || calls !== expectedCalls
        || row?.status !== scenario.status || row.action !== 'host-maint.mesh-check'
        || row.actor !== 'RES' || row.target !== host || row.dryRun || row.detail?.peer !== scenario.peer) {
        return { ok: false, reason: 'Mesh dispatch or receipt mismatch', diff: JSON.stringify(observed) };
      }
    }
    return { ok: true };
  },
}];
