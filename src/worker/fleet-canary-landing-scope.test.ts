import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRequest, closeRequest, loadRailPolicy } from '../kit/stage-ledger/rail.js';
import { resourceFacts } from '../kit/resource-facts/index.js';
import { subagentRailInstalled } from '../kit/elan-organ/subagent-rail-canary.js';
import { bulkHeld, canaryLedger, launchIfOpen } from './fleet-canary-ledger.js';

test('a failed subagent canary holds ordinary dispatch but not landing or exempt work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-landing-'));
  try {
    const io = { stateRoot: root, host: 'sim', policy: loadRailPolicy().policy! };
    const req = { kind: 'rail', door: 'install', actor: 'graph:rail' };
    const opened = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'test' } });
    if (!opened.ok) throw Error('expected rail request to open');
    expect(closeRequest(io, { ...req, id: opened.id }, { rc: 0, target: 'a'.repeat(40) })).toBeTruthy();
    const hosts = ['local', 'remote', 'spot'].map((host, i) => ({ host, source: 'ledger' as const,
      hq: i === 0, preemptible: i === 2, health: 'healthy' as const, roles: ['hand' as const], priority: i,
      ncpu: 8, paid: false, paidApproved: false, note: null }));
    const facts = { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts };
    const handle = subagentRailInstalled(root, { kind: 'rail-installed', request: opened.id }, {
      universe: 'test', payer: 'test', facts: () => facts, card: () => {}, pool: {
        now: () => 0, account: () => ({ concurrency: null, factor: 1 }), store: key => key,
        bodies: () => hosts.map(h => ({ id: h.host, host: h.host, kind: 'in-process' as const, universe: 'test',
          online: true, ramTotalMb: 8192, ramFreeMb: 8192, cpus: 8, load1: 0 })),
        run: async (env, body) => ({ ok: true, output: body.host === 'spot' ? 'wrong' : env.taskId }),
      },
    });
    expect((await handle.done).state).toBe('held');
    const db = canaryLedger(root);
    try { db.exec("UPDATE installs SET fact='fleet-canary-open'"); } finally { db.close(); }
    expect(bulkHeld(root)).toBe(true);
    expect(launchIfOpen(root, () => {})).toBe(false);
    expect(launchIfOpen(root, () => {}, '', true)).toBe(true);
    expect(bulkHeld(root, true)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
