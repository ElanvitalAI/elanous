// KNOB-LEDGER-1 — exercise the real ledger and additive v2 conformity hook on fake clock/KPI devices.
import { join } from 'node:path';
import { appendKnob, appendRx, knobChange, knobPath, loadElanLedgerPolicy, readKnobs, readRx, rxPath, sweepKnobs } from '../../../kit/elan-ledger/index.js';
import { afterOutcomeWriteHook, parseElanV2Spec } from '../../../kit/elan-memory/index.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-KNOB-LEDGER-PROOF',
    title: 'Real knob changes are ledgered, verified and frozen after two no-effects while missing-v2 elans keep running and are reported',
    async run(ctx) {
      const fail = (reason: string, detail: unknown) => ({ ok: false, reason, diff: JSON.stringify(detail) });
      const p = loadElanLedgerPolicy();
      const state = join(ctx.universeRoot, 'knob-proof');
      const path = knobPath(state, 'WORKER', p);
      const parentPath = rxPath(state, 'default', { elan: 'WORKER' }, p);
      const start = Date.parse('2026-12-09T10:00:00.000Z') + ctx.seed * 60_000;
      const at = (min: number) => new Date(start + min * 60_000);
      const change = (id: string, from: number, to: number, min: number, knob = 'retry_budget') => {
        const row = knobChange({ id, elan: 'WORKER', knob, from, to, clamp: [1, 8],
          reason: 'rx-retry-budget', verify_at: at(min + 1).toISOString(), revert_if: 'failure_rate >= 5' }, readKnobs(path), at(min), p.knob.freezeTtlMin);
        appendKnob(path, [row]);
        return row;
      };
      const verify = (min: number, failureRate: number) => {
        const sweep = sweepKnobs(readKnobs(path), at(min), kpi => kpi === 'failure_rate' ? failureRate : null, p, () => 'OP');
        appendKnob(path, sweep.rows);
        appendRx(parentPath, sweep.escalations);
        return sweep;
      };

      const first = change('knob-keep', 4, 20, 0);
      const applied = readKnobs(path);
      ctx.recorder.event('knob-ledger-applied', { rows: applied.length, clamped: first.clamped, to: first.to });
      if (applied.length !== 1 || first.to !== 8 || first.clamped !== true || applied[0]?.reason !== 'rx-retry-budget') {
        return fail('knob-not-ledgered-and-clamped', { first, applied });
      }
      const kept = verify(1, 2);
      if (kept.rows.length !== 1 || kept.rows[0]?.status !== 'kept' || kept.reverts.length !== 0) return fail('effective-knob-not-kept', kept);

      change('knob-no-effect-1', 8, 7, 2);
      const firstMiss = verify(3, 6);
      if (firstMiss.rows.length !== 1 || firstMiss.rows[0]?.status !== 'reverted' || firstMiss.reverts[0]?.to !== 8 || firstMiss.escalations.length !== 0) {
        return fail('first-no-effect-not-reverted', firstMiss);
      }
      change('knob-no-effect-2', 8, 6, 4);
      const secondMiss = verify(5, 7);
      const persisted = readKnobs(path);
      const escalations = readRx(parentPath);
      ctx.recorder.event('knob-ledger-frozen', { rows: persisted.length, reverted: secondMiss.reverts, frozen: secondMiss.rows.filter(r => r.status === 'frozen'), escalations });
      if (secondMiss.reverts.length !== 1 || secondMiss.reverts[0]?.to !== 8 ||
          secondMiss.rows.filter(r => r.status === 'frozen').length !== 1 ||
          persisted.filter(r => r.status === 'reverted').length !== 2 || persisted.filter(r => r.status === 'frozen').length !== 1 ||
          escalations.length !== 1 || escalations[0]?.actor !== 'OP' || escalations[0]?.door !== p.knob.freezeDoor) {
        return fail('second-no-effect-did-not-freeze-and-escalate', { secondMiss, persisted, escalations });
      }
      let refused = false;
      try { change('knob-after-freeze', 8, 5, 6); } catch (error) { refused = String(error).includes('is frozen'); }
      if (!refused || readKnobs(path).length !== persisted.length) return fail('frozen-knob-accepted-write', { refused });

      // Missing v2 is additive: report a non-compliant elan, but do not stop its regular work.
      const legacy = parseElanV2Spec(undefined);
      const reports: string[] = [];
      const memory = fileAgentMemory(state, 'legacy-worker', 'OP');
      const result = afterOutcomeWriteHook({ agentId: 'legacy-worker', address: 'WORKER', memory,
        hasV2Block: legacy.hasV2Block, events: [{ incidentKey: 'retry-budget', action: 'restore', target: 'failure_rate',
          closed: true, outcome: 'healed', at: at(7).toISOString() }], now: at(7),
        onNonCompliant: report => reports.push(report.reason),
      });
      const continued = change('other-knob', 2, 3, 8, 'cooldown'); // a distinct unfrozen knob must still be able to run
      ctx.recorder.event('missing-v2-continues', { result, reports, continued: continued.status });
      if (result.status !== 'non-compliant-reported' || result.reason !== 'missing-v2-block' ||
          reports.length !== 1 || reports[0] !== 'missing-v2-block' || result.wrote !== 0 ||
          continued.status !== 'applied') return fail('missing-v2-stopped-or-unreported', { result, reports, continued });
      return { ok: true };
    },
  },
];
