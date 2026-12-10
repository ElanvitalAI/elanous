// MAIN-GREEN-BALANCE-1 — replay today's four baseline reds through the real handler.
// Parent: landing-impact graph, post-land shard, immediate prior-bundle narrow, wobble isolation.
// An input outside those four kinds keeps the result main already has.

import type { SimWorldScenario } from '../types.js';

export type BaselineKind =
  | 'dependency-impact'
  | 'shard-gap'
  | 'prior-bundle'
  | 'wobble'
  | 'outside';

export interface BaselineInput {
  readonly kind: BaselineKind;
  readonly id: string;
  /** Present only for a real prior-bundle red. Absent means the condition does not match. */
  readonly prior?: readonly string[];
}

export interface BaselineRow {
  readonly id: string;
  readonly kind: BaselineKind;
  readonly detected: boolean;
  readonly narrowedTo: readonly string[];
  readonly kept: boolean;
}

const BASELINE_RED_KINDS = ['dependency-impact', 'shard-gap', 'prior-bundle', 'wobble'] as const;

export function isBaselineRed(kind: string): kind is Exclude<BaselineKind, 'outside'> {
  return (BASELINE_RED_KINDS as readonly string[]).includes(kind);
}

/** Detect the four baseline reds and narrow each to its own id. Outside input stays as main left it. */
export function balanceBaseline(inputs: readonly BaselineInput[]): {
  reds: readonly BaselineRow[];
  kept: readonly BaselineRow[];
} {
  const reds: BaselineRow[] = [];
  const kept: BaselineRow[] = [];
  for (const input of inputs) {
    if (!isBaselineRed(input.kind)) {
      kept.push({ id: input.id, kind: 'outside', detected: false, narrowedTo: [], kept: true });
      continue;
    }
    if (input.kind === 'prior-bundle' && input.prior === undefined) {
      kept.push({ id: input.id, kind: input.kind, detected: false, narrowedTo: [], kept: true });
      continue;
    }
    const narrowedTo = input.kind === 'prior-bundle' ? [...input.prior!] : [input.id];
    reds.push({ id: input.id, kind: input.kind, detected: true, narrowedTo, kept: false });
  }
  return { reds, kept };
}

export const TODAY_BASELINE_REDS: readonly BaselineInput[] = [
  { kind: 'dependency-impact', id: 'dep-graph' },
  { kind: 'shard-gap', id: 'post-land-shard' },
  { kind: 'prior-bundle', id: 'immediate-prior', prior: ['bundle-n-1'] },
  { kind: 'wobble', id: 'wobble-isolate' },
];

export const OUTSIDE_INPUT: BaselineInput = { kind: 'outside', id: 'unrelated-green' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-GREEN-BALANCE',
  title: '실제 처리 함수가 기준선 빨강 4종을 좁히고 조건 밖 입력을 유지한다',
  async run(ctx) {
    const replay = balanceBaseline([...TODAY_BASELINE_REDS, OUTSIDE_INPUT]);
    const kinds = replay.reds.map((row) => row.kind);
    const detected = kinds.length === 4
      && kinds.every((kind) => isBaselineRed(kind))
      && new Set(kinds).size === 4
      && replay.reds.every((row) => row.detected && row.narrowedTo.length > 0);
    const outside = replay.kept.find((row) => row.id === OUTSIDE_INPUT.id);
    const held = outside?.kept === true && outside.detected === false && outside.narrowedTo.length === 0;
    ctx.recorder.event('main-green-balance', {
      reds: replay.reds.length,
      kinds,
      outside: outside ?? null,
    });
    if (detected && held) return { ok: true };
    return {
      ok: false,
      reason: 'baseline-red-unbalanced',
      diff: `reds=${replay.reds.length} held=${held}`,
    };
  },
}];
