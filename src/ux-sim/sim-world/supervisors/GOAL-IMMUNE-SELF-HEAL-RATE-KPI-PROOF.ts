import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, recordFailure, recordHealResult } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';

// Process lifecycle: setsid, double-fork, sync-busy, reaper, Windows and inherited-fd
// are n/a: this change only measures durable failure revisions; no processes are added.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-SELF-HEAL-RATE-KPI-PROOF',
  title: 'HEAL reports verified autonomous closures over closed infrastructure incidents',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'immune-kpi-'));
    try {
      const now = new Date('2026-12-20T12:00:00Z');
      const p = parse(readFileSync(new URL('../../../../graphs/policies/heal-loop.yaml', import.meta.url), 'utf8'));
      const window = Math.max(1, Math.min(10080, p.kpi_window_min)) * 60000;
      const tick = async (): Promise<Record<string, unknown>> => healTick(root, {
        policy: loadReadinessPolicy(), done: null, hosts: [], now: () => now, tipEpoch: null,
        ssh: async () => { throw Error('No synthetic host should need transport'); },
        apply: async () => { throw Error('No repair should need transport'); }, writeRows: () => 0,
      }, () => []) as Promise<Record<string, unknown>>;
      assert.equal((await tick()).immune_self_heal_rate, null);
      const incident = (ref: string, at = +now - 60000) => recordFailure('Synthetic capability gap', { kind: 'host', ref }, root, at);
      const automatic = incident('automatic');
      // A duplicate report is still one incident in numerator and denominator.
      incident('automatic');
      recordHealResult(root, automatic, +now, 'host ready synthetic receipt', '', 2);
      const explicit = incident('explicit');
      // FAIL-CLOSE-EVIDENCE-KINDS: a «host ready» close must be ledger-verified; an operator's test receipt is the explicit close here.
      // A person's close: the close door now asks for a real test receipt (close-evidence.ts), which a host incident has none of,
      // so the closed row is written as the store holds it, like the legacy row below. Only the count is measured here.
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({
        ...failures(root).find(r => r.id === explicit), status: 'closed', closed: +now, owner: 'OP', proof: 'operator receipt', closureSource: 'explicit',
      }) + '\n');
      const legacy = incident('legacy');
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({
        ...failures(root).find(r => r.id === legacy), status: 'closed', closed: +now,
        owner: 'HEAL', proof: 'host ready legacy receipt',
      }) + '\n');
      const old = incident('old', +now - window - 60000);
      recordHealResult(root, old, +now - window - 1, 'host ready old receipt', '', 1);
      const future = incident('future');
      recordHealResult(root, future, +now + 1, 'host ready future receipt', '', 1);
      const pending = incident('pending');
      recordHealResult(root, pending, +now, undefined, 'Repair remains open', 1);
      recordFailure('Synthetic software regression', { kind: 'test', ref: 'unrelated' }, root, +now);
      const row = await tick();
      assert.equal(row.immune_self_heal_rate, 1 / 3);
      assert.equal(row.immune_closed_incidents, 3);
      assert.equal(row.immune_self_healed_incidents, 1);
      assert.equal(row.immune_unattributed_closures, 1);
      assert.equal(row.immune_window_start, new Date(+now - window).toISOString());
      assert.deepEqual(JSON.parse(readFileSync(join(root, 'loop-agents/heal/last-tick.json'), 'utf8')), row);
      assert.equal((await tick()).immune_self_heal_rate, 1 / 3, 'Repeated ticks must not inflate closures');
      const agent = parse(readFileSync(new URL('../../../../graphs/loop-agents/heal/agent.yaml', import.meta.url), 'utf8'));
      assert(agent.manifest.provides.kpis.includes('immune_self_heal_rate'));
      assert(agent.kpis.some((k: { name: string; from: { path: string } }) =>
        k.name === 'immune_self_heal_rate' && k.from.path === 'immune_self_heal_rate'));
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
