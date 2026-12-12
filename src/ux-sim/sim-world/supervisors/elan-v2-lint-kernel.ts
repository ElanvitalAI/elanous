// ELAN-V2-LINT-KERNEL-1 — drive the exported evaluateContract with a synthetic event
// inside a temporary config universe, and prove an out-of-scope input keeps the origin/main result.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateContract, type ContractInput, type ContractVerdict } from '../../../kit/elan-resident/contract.js';
import type { SimWorldScenario } from '../types.js';

const SPEC = { organs: { review_slot_wait_p50: ['review-cap-raise'] } } as const;

/** The synthetic event the cell's U1 check hands to the real exported function. */
const TARGET: ContractInput = {
  kpis: [{ name: 'review_slot_wait_p50', dir: 'at_most', target: 2, reading: { kind: 'value', value: 18 } }],
  acts: [{ action: 'review-cap-raise', target: 'slot-18', via: 'rules' }],
  available: new Set(['review-cap-raise']),
  declined: {},
  brainMissing: [],
  excluded: {},
};

/** Outside the done-when: a healthy reading is not a breach, so origin/main records nothing. */
const OUT_OF_SCOPE: ContractInput = {
  kpis: [{ name: 'review_slot_wait_p50', dir: 'at_most', target: 2, reading: { kind: 'value', value: 1 } }],
  acts: [],
  available: new Set(['review-cap-raise']),
  declined: {},
  brainMissing: [],
  excluded: {},
};

const ORIGIN_MAIN_OUT_OF_SCOPE: ContractVerdict = {
  records: [],
  breached: [],
  observationDefects: [],
  defects: 0,
  counts: { action: 0, missingOrgan: 0, unobservable: 0, blind: 0, silence: 0 },
  line: '엘란 계약 — 위반 0 · 행동 0 · 없는 기관 0 · 관측 불가 0 · 결함 0(침묵 0 · 눈 감음 0 · 관측원 장애 0)',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-V2-LINT-KERNEL',
    title: '실제 진입점의 계약 관찰과 비대상 입력의 main 동등성',
    async run(ctx) {
      const configDir = join(ctx.universeRoot, 'config');
      mkdirSync(configDir, { recursive: true });
      const target = evaluateContract(SPEC, TARGET);
      const untouched = evaluateContract(SPEC, OUT_OF_SCOPE);
      const empty = evaluateContract(SPEC, { ...OUT_OF_SCOPE, kpis: [] });
      const record = {
        configDir,
        seed: ctx.seed,
        engine: ctx.engine,
        targetKind: target.records[0]?.kind ?? null,
        targetOrgan: target.records[0]?.kind === 'action' ? target.records[0].organ : null,
        targetDefects: target.defects,
        outOfScope: untouched,
        empty,
      };
      writeFileSync(join(configDir, 'elan-v2-lint-kernel.json'), `${JSON.stringify(record)}\n`);
      ctx.recorder.event('elan-v2-lint-kernel', {
        seed: ctx.seed,
        engine: ctx.engine,
        targetKind: record.targetKind,
        outOfScopeDefects: untouched.defects,
      });
      const ok = target.records.length === 1
        && target.records[0]?.kind === 'action'
        && target.records[0].organ === 'review-cap-raise'
        && target.records[0].target === 'slot-18'
        && target.defects === 0
        && JSON.stringify(untouched) === JSON.stringify(ORIGIN_MAIN_OUT_OF_SCOPE)
        && JSON.stringify(empty) === JSON.stringify(ORIGIN_MAIN_OUT_OF_SCOPE);
      if (!ok) return { ok: false, reason: 'elan-v2-lint-kernel-mismatch', diff: JSON.stringify(record) };
      return { ok: true };
    },
  },
];
