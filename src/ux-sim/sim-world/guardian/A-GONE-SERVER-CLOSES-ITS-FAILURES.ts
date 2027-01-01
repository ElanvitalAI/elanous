// A-GONE-SERVER-CLOSES-ITS-FAILURES (12-31): 550 open failures of 199 servers, 192 of them retired, were each looked at once a day by
// HEAL and answered «no eligible host», since its first day; the guardian got a letter for each. Here three failures wait: one of a
// retired server, one of a name that has no row at all, one of a live server whose repair does not work. Only the first ends.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, submitFailure } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-GONE-SERVER-CLOSES-ITS-FAILURES',
  title: 'A failure about a server that the world ledger has retired ends; one about an unknown name or a live server stays open',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'heal-gone-'));
    try {
      const now = new Date('2026-12-31T11:00:00Z'), ledger = resourceLedgerPath(root);
      const actor = (host: string, meta: Record<string, unknown>, declaredState?: 'off') => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, kind: 'host' as const, host, registered: true, mode: 'owner' as const, ...(declaredState ? { declaredState } : {}),
        meta: { tags: ['role:gate', 'billing:spot'], paidApproved: true, ...meta } } });
      recordWorldEvents([
        actor('made-up-live', { registryHealth: 'ready' }),
        actor('made-up-retired', { registryHealth: 'down', registryState: 'retired' }, 'off'),
        actor('made-up-removed', { registryHealth: 'down', registryState: 'removed' }, 'off'),
      ], ledger);
      const world = () => resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now).actors, ledger: null, policy: null, now });
      const facts = () => world().hosts, left = () => world().retiredHosts ?? [];
      assert.deepEqual(Object.fromEntries([...facts(), ...left()].map(h => [h.host, h.state])), { 'made-up-live': 'active', 'made-up-retired': 'retired', 'made-up-removed': 'removed' }, 'the scene\'s world is not the one it means');
      assert.deepEqual(facts().map(h => h.host), ['made-up-live'], 'the active list holds a server that is gone');

      const ask = async (host: string) => (await submitFailure('Host runtime missing', { kind: 'host', ref: host, by: 'WATCH' }, root, +now - 60_000)).id;
      const retired = await ask('made-up-retired'), removed = await ask('made-up-removed'), unknown = await ask('made-up-never-registered'), live = await ask('made-up-live');
      const policy = { ...loadReadinessPolicy(), roleChecks: { gate: ['gate_runtime'] } };
      let probes = 0;
      const tick = () => healTick(root, { policy, done: null, hosts: facts(), now: () => now, tipEpoch: null,
        ssh: async () => { probes++; return { status: 0, stderr: '', startMs: +now, endMs: +now,
          stdout: ['tailnet=ok', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0', 'repo=/synthetic', 'modules=/synthetic', 'native=ok',
            'disk_free_kb=209715200', 'mem_total_kb=33554432', 'brain_auth=ok', 'work_tree=true', 'origin_url=https://example.invalid/sim.git', 'pty_spawn=ok', 'git_name=sim', 'git_email=sim@example.invalid', 'epoch=' + (+now / 1000),
            'gate_runtime=missing'].join('\n') }; },
        apply: async () => false,   // the live server's repair does not work
        writeRows: rows => liveWriteRows(rows, ledger, now),
      }, facts, left);
      const first = await tick();
      if (!('closed_gone' in first)) throw new Error(`the round ended without its numbers: ${JSON.stringify(first)}`);
      const rows = () => new Map(failures(root).map(r => [r.id, r]));
      const said = () => readFileSync(join(root, 'loop-agents/heal/heal-actions.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
      const mailTo = (seat: string): string[] => { const store = openMsgStore(join(root, 'msg/messages.db')); try { return store.list(seat, 0, 100).map(m => m.body); } finally { store.close(); } };

      // C1: the failures of the retired and of the removed server ended, with a proof that says so
      for (const [id, host, state] of [[retired, 'made-up-retired', 'retired'], [removed, 'made-up-removed', 'removed']] as const) {
        const row = rows().get(id);
        assert.equal(row?.status, 'closed', `C1: the failure of ${host} is still open · ${JSON.stringify(said().filter(a => a.failure === id))}`);
        assert.equal(row?.proof, `server gone: ${host} is ${state} in the world ledger`);
        assert.deepEqual(said().filter(a => a.failure === id).map(a => [a.gone, a.closed, a.ready]), [[state, true, false]], `C1: HEAL's own row does not say that ${host} is gone`);
      }
      assert.equal(first.closed_gone, 2, 'C1: the round does not count what it ended this way');
      // C2: an unknown name and a live server stay open, as before
      assert.equal(rows().get(unknown)?.status, 'routed', 'C2: a failure of a name without a row was ended');
      assert.equal(said().find(a => a.failure === unknown)?.detail, 'No eligible world host for intake reference');
      assert.equal(rows().get(live)?.status, 'routed', 'C2: the failure of a live server whose repair did not work was ended');
      // C3: nobody is written to about a server that is gone; the two that stay open are handed on as before
      const letters = mailTo('GUARDIAN');
      assert.ok(!letters.some(b => b.includes(retired) || b.includes(removed)), `C3: the guardian got a letter about a gone server · ${JSON.stringify(letters)}`);
      assert.ok(letters.some(b => b.includes(unknown)) && letters.some(b => b.includes(live)), 'C3: the open ones were not handed on');
      // E1: such an end is neither a repair nor a failed one in HEAL's numbers
      assert.deepEqual([first.resolved, first.immune_closed_incidents, first.immune_self_healed_incidents], [0, 0, 0], `E1: a gone server counts in the repair numbers · ${JSON.stringify(first)}`);
      // E2: the next round does not take them up again
      const before = said().length, second = await tick();
      if (!('closed_gone' in second)) throw new Error(`the second round ended without its numbers: ${JSON.stringify(second)}`);
      assert.equal(said().slice(before).filter(a => a.failure === retired || a.failure === removed).length, 0, 'E2: an ended failure was taken up again');
      assert.equal(second.closed_gone, 0);

      ctx.recorder.event('heal.gone-server', { ended: [retired, removed].length, open: [unknown, live].length, probes, letters: letters.length });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
