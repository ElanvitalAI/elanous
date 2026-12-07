import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostExecDeps } from '../host-exec/index.js';
import { resourceFacts, type HostFact } from '../resource-facts/index.js';
import { readResOpsLedger } from './actor-ledger.js';
import { runResOpsCli } from './cli.js';
import type { HostMaintMeshInput } from './host-maint-mesh.js';

test('host maintenance dispatches a mesh check through host exec and journals the result', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'host-maint-mesh-'));
  try {
    const input: HostMaintMeshInput = { stateRoot, actor: 'RES', host: 'worker-a', peer: 'worker-b' };
    const hosts: HostFact[] = [input.host, input.peer].map(host => ({
      host, hq: false, health: 'healthy', roles: ['test'], paid: false, paidApproved: true,
      priority: 0, ncpu: null, note: null, source: 'ledger',
    }));
    const calls: Array<{ host: string; command: string }> = [];
    const deps: HostExecDeps = {
      facts: { ...resourceFacts({ policyFile: join(stateRoot, 'policy.json'), ledgerPath: join(stateRoot, 'world.jsonl') }), hosts },
      transport: ({ host, command }) => {
        calls.push({ host, command });
        return { exitCode: 0, signal: null, stdout: '', stderr: '' };
      },
    };

    const code = await runResOpsCli('host-maint', [
      '--state-dir', input.stateRoot, '--actor', input.actor, '--mode', 'mesh-check', '--host', input.host, '--peer', input.peer,
    ], deps);

    expect(code).toBe(0);
    expect(calls).toEqual([{ host: input.host, command: expect.stringMatching(/StrictHostKeyChecking=yes.* worker-b true$/u) }]);
    expect(readResOpsLedger(stateRoot).entries).toMatchObject([{
      actor: input.actor, scriptId: 'host-maint', action: 'host-maint.mesh-check',
      target: input.host, status: 'ok', dryRun: false, detail: { peer: input.peer, status: 'ok' },
    }]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
