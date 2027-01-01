// HEAL-SAYS-WHAT-IT-HANDLED (12-31): 399 of HEAL's last 400 rows were «no action», and what it reported were rates; nobody could see
// that it handled almost nothing. Here four failures wait (a retired server, a removed one, an unknown name, a live server whose
// repair does not work) and the round's own report says: repaired, ended because the server is gone, not handled and why.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healTick, hourLine, lastHour } from '../../../guardian/heal-loop.js';
import { lintFlowTick } from '../../../federation/flow-kpi.js';
import { submitFailure } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-SAYS-WHAT-IT-HANDLED',
  title: 'HEAL\'s round says what it handled in the last hour, what it did not, and why',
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
      for (const host of ['made-up-retired', 'made-up-removed', 'made-up-never-registered', 'made-up-live']) await ask(host);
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
      if (!('hour' in first)) throw new Error(`the round ended without its report: ${JSON.stringify(first)}`);
      // C1: the round says in numbers what it did with each failure it took up
      assert.deepEqual([first.hour.repaired, first.hour.gone, first.hour.open], [0, 2, 2], `C1: ${JSON.stringify(first.hour)}`);
      // C2: and why the two are not handled, by the reason of each
      assert.equal(first.hour.why['no such server among the active ones'], 1, `C2: ${JSON.stringify(first.hour.why)}`);
      assert.equal(Object.values(first.hour.why).reduce((a, b) => a + b, 0), 2);
      assert.ok(Object.keys(first.hour.why).some(w => w.startsWith('the repair did not work') || w.startsWith('still failing')), `C2: the live server's reason is not named · ${JSON.stringify(first.hour.why)}`);
      // C3: one line a person can read, and it is in the file the report reads
      assert.match(first.hourLine, /^HEAL, last hour: repaired 0 · ended, server gone 2 · not handled 2 \(.+\)$/u);
      assert.equal((JSON.parse(readFileSync(join(root, 'loop-agents/heal/last-tick.json'), 'utf8')) as { hourLine: string }).hourLine, first.hourLine);
      // C4: the same words are the line HEAL's report is asked for: it begins with HEAL's first KPI and its value, and the lint takes it
      const lastTick = JSON.parse(readFileSync(join(root, "loop-agents/heal/last-tick.json"), "utf8")) as { kpiLine: string };
      assert.match(lastTick.kpiLine, /^cap_gap_resolve_ratio (?:\d+(?:\.\d+)?|unmeasured) · HEAL, last hour: repaired 0 · ended, server gone 2 · not handled 2 \(.+\)$/u, `C4: ${lastTick.kpiLine}`);
      assert.deepEqual(lintFlowTick("HEAL", "cap_gap_resolve_ratio", lastTick), [], 'C4: the federation lint still asks HEAL for its line');
      // E1: rows older than an hour are not counted, and a file that cannot be read says zeros, not nothing
      assert.deepEqual(lastHour(join(root, 'loop-agents/heal/heal-actions.jsonl'), +now + 2 * 3_600_000), { repaired: 0, gone: 0, open: 0, why: {} });
      assert.deepEqual(lastHour(join(root, 'no-such-file.jsonl'), +now), { repaired: 0, gone: 0, open: 0, why: {} });
      assert.equal(hourLine({ repaired: 3, gone: 0, open: 0, why: {} }), 'HEAL, last hour: repaired 3 · ended, server gone 0 · not handled 0');

      ctx.recorder.event('heal.hour', { line: first.hourLine, probes });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
