import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { subagentRailInstalled, type SubagentCanaryRow } from '../../../kit/elan-organ/subagent-rail-canary.js';
import { openRequest, closeRequest, loadRailPolicy } from '../../../kit/stage-ledger/rail.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { bulkHeld, canaryLedger, launchIfOpen } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';

type Mode = 'pass' | 'failure' | 'substitute' | 'missing';
export async function subagentCanaryScene(root: string, mode: Mode) {
  mkdirSync(root, { recursive: true });
  const io = { stateRoot: root, host: 'sim-controller', policy: loadRailPolicy().policy! };
  const request = { kind: 'rail', door: 'install', actor: 'graph:rail' };
  const opened = openRequest(io, { ...request, actor: { actor: request.actor, basis: 'sim' } });
  assert(opened.ok);
  assert(closeRequest(io, { ...request, id: opened.id }, { rc: 0, target: 'a'.repeat(40) }));
  const hosts = ['sim-local', 'sim-remote', 'sim-spot', 'sim-spare'].map((host, i) => ({
    host, source: 'ledger' as const, hq: i === 0, preemptible: i === 2,
    health: 'healthy' as const, roles: ['hand' as const], priority: i, ncpu: 8,
    paid: false, paidApproved: false, note: null,
  }));
  const facts = { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }),
    hosts: mode === 'missing' ? hosts.filter(h => !h.preemptible) : hosts };
  let now = 0;
  const calls: string[] = [], cards: SubagentCanaryRow[] = [];
  const ports = {
    universe: 'test', payer: 'sim-payer', facts: () => facts, card: (row: SubagentCanaryRow) => { cards.push(row); },
    pool: {
      now: () => now, account: () => ({ concurrency: null, factor: 1 }),
      store: (key: string) => key,
      bodies: () => facts.hosts.map(h => ({ id: h.host, host: h.host, kind: 'in-process' as const,
        universe: 'test', online: !(mode === 'substitute' && h.host === 'sim-remote'),
        ramTotalMb: 8192, ramFreeMb: 8192, cpus: 8, load1: 0 })),
      run: async (env: { taskId: string }, body: { host: string }) => {
        calls.push(body.host);
        // A runner claiming success without the expected output must still hold the path.
        return { ok: true, output: mode === 'failure' && body.host === 'sim-spot' ? 'wrong marker' : env.taskId };
      },
    },
  };
  const event = { kind: 'rail-installed' as const, request: opened.id };
  const handle = subagentRailInstalled(root, event, ports);
  assert.throws(() => subagentRailInstalled(root, event, ports), /already running/);
  // Even the old one-probe gate and an expired installation cannot bypass this gate.
  const db = canaryLedger(root);
  db.exec("UPDATE installs SET fact='fleet-canary-open', at='2000-01-01T00:00:00Z'");
  db.exec("UPDATE events SET at='2000-01-01T00:00:00Z'");
  const heldBefore = bulkHeld(root);
  let earlyDispatch = false;
  launchIfOpen(root, () => { earlyDispatch = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  if (mode === 'missing') { now = 24 * 60 * 60 * 1000; handle.tick(); }
  const row = await handle.done;
  db.close();
  assert(heldBefore, 'pending receipts must hold dispatch');
  assert.equal(earlyDispatch, false);
  const expectedOpen = mode === 'pass' || mode === 'substitute';
  assert.equal(row.state, expectedOpen ? 'open' : 'held');
  assert.equal(row.passed, expectedOpen ? 3 : 2);
  assert.equal(row.required, 3);
  assert.equal(bulkHeld(root), !expectedOpen);
  let dispatched = false;
  assert.equal(launchIfOpen(root, () => { dispatched = true; }), expectedOpen);
  assert.equal(dispatched, expectedOpen);
  assert.equal(cards.length, expectedOpen ? 0 : 1);
  if (!expectedOpen) assert.match(cards[0]!.reasons.join(), /spot:/);
  assert.deepEqual(calls.sort(), mode === 'substitute' ? ['sim-local', 'sim-spare', 'sim-spot']
    : mode === 'missing' ? ['sim-local', 'sim-remote'] : ['sim-local', 'sim-remote', 'sim-spot']);
  const persistedDb = canaryLedger(root);
  const persisted = persistedDb.query('SELECT row FROM subagent_canaries WHERE request=?').get(opened.id) as { row: string };
  persistedDb.close();
  assert.deepEqual(JSON.parse(persisted.row), row);
  const count = calls.length;
  assert.deepEqual(await subagentRailInstalled(root, event, ports).done, row);
  assert.equal(calls.length, count, 'a duplicate install must not launch another canary');
  assert.throws(() => subagentRailInstalled(root, { ...event, request: 'unverified' }, ports), /verified/);
  return { state: row.state, passed: row.passed, required: row.required };
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['pass', 'failure', 'substitute', 'missing'] as const).map(mode => ({
  id: 'GOAL-SUBAGENT-FLEET-CANARY-3-' + (mode === 'pass' ? 'PROOF' : mode.toUpperCase()),
  title: `Rail-installed subagent gate: ${mode}`,
  async run(ctx) {
    const result = await subagentCanaryScene(ctx.universeRoot, mode);
    ctx.recorder.event('subagent.canary', result);
    return { ok: true };
  },
}));
