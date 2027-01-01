// IMMUNE-SELF-HEAL-RATE-KPI — KPI table includes Self-healing rate percentage of autonomously closed incidents
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { failures, recordFailure, recordHealResult } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-SELF-HEAL-RATE-KPI',
    title: 'KPI table includes Self-healing rate percentage of autonomously closed incidents',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = new Date('2026-12-20T12:00:00Z');
      const policy = parse(readFileSync(new URL('../../../../graphs/policies/heal-loop.yaml', import.meta.url), 'utf8'));
      const windowMs = Math.max(1, Math.min(10080, policy.kpi_window_min)) * 60000;

      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const originalLog = console.log;
      process.env.ELANOUS_STATE_DIR = root;

      const runKpi = async (json: boolean): Promise<string> => {
        let output = '';
        console.log = (line: unknown) => { output = String(line); };
        try {
          const code = await runFedKpiCli({ json }, { now: () => now, observeIdle: async () => null });
          assert.equal(code, 0);
        } finally {
          console.log = originalLog;
        }
        return output;
      };

      try {
        // 1. Empty inbox: unmeasured
        const emptyText = await runKpi(false);
        const emptyJson = JSON.parse(await runKpi(true)) as { self_healing_rate_pct: number | null; immune_self_heal_rate: number | null };
        assert(emptyText.includes('Self-healing rate: UNMEASURED'), `expected UNMEASURED in:\n${emptyText}`);
        assert.equal(emptyJson.self_healing_rate_pct, null);
        assert.equal(emptyJson.immune_self_heal_rate, null);
        ctx.recorder.event('empty-unmeasured', { pct: emptyJson.self_healing_rate_pct });

        // 2. Closed incidents in window: 1 automatic / 3 closed = 33.3%
        const incident = (ref: string, at = +now - 60000) => recordFailure('Synthetic capability gap', { kind: 'host', ref }, root, at);
        const automatic = incident('automatic');
        incident('automatic'); // duplicate report counts once
        recordHealResult(root, automatic, +now, 'host ready synthetic receipt', '', 2);
        const explicit = incident('explicit');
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
        // Excluded: outside window, future, pending, non-heal
        const old = incident('old', +now - windowMs - 60000);
        recordHealResult(root, old, +now - windowMs - 1, 'host ready old receipt', '', 1);
        const future = incident('future');
        recordHealResult(root, future, +now + 1, 'host ready future receipt', '', 1);
        const pending = incident('pending');
        recordHealResult(root, pending, +now, undefined, 'Repair remains open', 1);
        recordFailure('Synthetic software regression', { kind: 'test', ref: 'unrelated' }, root, +now);

        const humanText = await runKpi(false);
        const jsonOut = JSON.parse(await runKpi(true)) as { self_healing_rate_pct: number | null; immune_self_heal_rate: number | null };
        assert(humanText.includes('Self-healing rate: 33.3% (1/3)'), `expected 33.3% row in:\n${humanText}`);
        assert.equal(jsonOut.self_healing_rate_pct, 33.3);
        assert.equal(jsonOut.immune_self_heal_rate, 1 / 3);
        ctx.recorder.event('closed-incidents-rate', { pct: jsonOut.self_healing_rate_pct, rate: jsonOut.immune_self_heal_rate });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 0 });
        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.message : String(e), 'IMMUNE-SELF-HEAL-RATE-KPI failed');
      } finally {
        console.log = originalLog;
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
      }
    },
  },
];
