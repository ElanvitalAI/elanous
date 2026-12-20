import { deepStrictEqual, throws } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { parse } from 'yaml';
import {
  appendKnob, appendRx, knobChange, knobPath, loadElanLedgerPolicy, readKnobs, readRx,
  reportNonCompliant, rxPath, sweepKnobs,
} from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KNOB-LEDGER',
  title: 'Verify local knob changes and escalate two ineffective adjustments',
  async run(ctx) {
    const policy = loadElanLedgerPolicy();
    const file = knobPath(ctx.universeRoot, 'WORKER', policy);
    const parent = rxPath(ctx.universeRoot, 'default', { elan: 'WORKER' }, policy);
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 17, 0, minute));
    function change(minute: number, from: number, to: number, elan = 'WORKER') {
      const path = knobPath(ctx.universeRoot, elan, policy);
      appendKnob(path, [knobChange({
        elan, knob: 'retry_budget', from, to, clamp: [1, 8], reason: 'rx-42',
        verify_at: at(minute + 1).toISOString(), revert_if: 'failure_rate >= 5',
      }, readKnobs(path), at(minute), policy.knob.freezeTtlMin)]);
    }
    function tick(minute: number, rate: number) {
      const result = sweepKnobs(readKnobs(file), at(minute), k => k === 'failure_rate' ? rate : null, policy, () => 'OP');
      appendKnob(file, result.rows);
      appendRx(parent, result.escalations);
      return result.reverts.map(r => r.to);
    }

    // Conformity monkey removes v2 from one running device between writes.
    const v2 = {
      kpi: { target_ref: 'kpi-tree:failure_rate', counts: ['RETRY'] },
      perception: { required_inputs: [{ id: 'failures', max_age_min: 5 }] },
      triage: { vocabulary: ['unknown', 'stuck'], fix_layer: 'required' },
      actors: { doors: [] }, succession: ['OP'], memory: { write_hook: 'kit:elan-memory.after-outcome' },
      brain: { reflex_only: true }, body_scope: ['knob:retry_budget'],
    };
    const validate = new Ajv2020().compile(parse(readFileSync(join(import.meta.dir,
      '../../../../graphs/_schema/elan-contract.v2.schema.yaml'), 'utf8')));
    deepStrictEqual(validate(v2), true);
    change(0, 2, 3, 'LEGACY');
    const devices = { WORKER: { running: true, v2 }, LEGACY: { running: true } };
    const report = reportNonCompliant(devices);
    deepStrictEqual(report, { reported: ['LEGACY'], stopped: [] });
    if (devices.LEGACY.running) change(2, 3, 4, 'LEGACY');
    deepStrictEqual(readKnobs(knobPath(ctx.universeRoot, 'LEGACY', policy)).map(r => r.to), [3, 4]);
    ctx.recorder.event('conformity.missing-v2', { ...report });

    change(0, 4, 6);
    deepStrictEqual(tick(0, 9), []);
    deepStrictEqual(readKnobs(file).map(r => r.status), ['applied']);
    deepStrictEqual(tick(1, 4), []);
    change(2, 6, 7);
    deepStrictEqual(tick(3, 5), [6]);
    deepStrictEqual(readRx(parent), []);
    change(4, 6, 8);
    deepStrictEqual(tick(5, 7), [6]);
    throws(() => change(6, 6, 5), /is frozen/);
    deepStrictEqual(tick(7, 7), []);
    const rows = readKnobs(file);
    deepStrictEqual(rows.map(r => r.status), ['applied', 'kept', 'applied', 'reverted', 'applied', 'reverted', 'frozen']);
    deepStrictEqual(rows.filter(r => r.status === 'applied').map(r =>
      [r.knob, r.from, r.to, r.reason, r.expected, r.verify_at]), [
      ['retry_budget', 4, 6, 'rx-42', 'failure_rate < 5', '2026-12-17T00:01:00.000Z'],
      ['retry_budget', 6, 7, 'rx-42', 'failure_rate < 5', '2026-12-17T00:03:00.000Z'],
      ['retry_budget', 6, 8, 'rx-42', 'failure_rate < 5', '2026-12-17T00:05:00.000Z'],
    ]);
    const escalations = readRx(parent);
    deepStrictEqual(escalations.map(r => [r.actor, r.door, r.symptom, r.verify]), [[
      'OP', 'knob.unfreeze-or-restructure',
      'knob retry_budget frozen: 2 changes with no effect (6→7 · 6→8) — a structure problem, not a knob',
      'probe:decision-row:WORKER/retry_budget',
    ]]);
    ctx.recorder.event('knob-ledger', { rows, escalations });
    return { ok: true };
  },
}];
