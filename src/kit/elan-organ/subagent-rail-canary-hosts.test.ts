import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRequest, closeRequest, loadRailPolicy } from '../stage-ledger/rail.js';
import { resourceFacts } from '../resource-facts/index.js';
import { subagentRailInstalled } from './subagent-rail-canary.js';

test('canary matches ledger hostnames to pool short names', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-hosts-'));
  try {
    const io = { stateRoot: root, host: 'sim', policy: loadRailPolicy().policy! };
    const req = { kind: 'rail', door: 'install', actor: 'graph:rail' };
    const opened = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'test' } });
    if (!opened.ok) throw Error('expected a rail request');
    expect(closeRequest(io, { ...req, id: opened.id }, { rc: 0, target: 'a'.repeat(40) })).toBeTruthy();
    const hosts = ['LOCAL.example', 'REMOTE.example', 'SPOT.example'].map((host, i) => ({ host, source: 'ledger' as const,
      hq: i === 0, preemptible: i === 2, health: 'healthy' as const, roles: ['hand' as const], priority: i,
      ncpu: 8, paid: false, paidApproved: false, note: null }));
    const facts = { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts };
    const calls: string[] = [];
    const ports = { universe: 'test', payer: 'test', facts: () => facts, card: () => {}, pool: {
      now: () => 0, account: () => ({ concurrency: null, factor: 1 }), store: (key: string) => key,
      bodies: () => ['local', 'remote', 'spot'].map(host => ({ id: host, host, kind: 'in-process' as const,
        universe: 'test', online: true, ramTotalMb: 8192, ramFreeMb: 8192, cpus: 8, load1: 0 })),
      run: async (env: { taskId: string }, body: { host: string }) => { calls.push(body.host); return { ok: true, output: env.taskId }; },
    } };
    const event = { kind: 'rail-installed' as const, request: opened.id };
    const row = await subagentRailInstalled(root, event, ports).done;
    expect(row.state).toBe('open');
    expect(row.passed).toBe(3);
    expect(calls.sort()).toEqual(['local', 'remote', 'spot']);
    expect((await subagentRailInstalled(root, event, ports).done).state).toBe('open');
    expect(calls.length).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
