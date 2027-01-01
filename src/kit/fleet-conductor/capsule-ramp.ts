// FLEET-CAPSULE-SHARE-RAMP-KEYS — FLEET-LEAD's capsule_share ramp. The measured capsule/mission yield ratio of the window (the
// conductor ledger's executionYield) moves fleet-conductor.yaml#yield.capsule_share at most one rung of yield.capsule_ramp.rungs per
// window, up at raise_ratio or above · down below lower_ratio · otherwise held. The value moves only through the ops-value door
// (setOpsValue · by FLEET-LEAD · the measurement as the reason); this file never edits YAML.
import { dirname } from 'node:path';
import { resolveOpsValues } from '../ops-values/reader.js';
import type { FleetConductorPolicy } from './index.js';
import type { YieldSegments } from './execution-yield.js';
import { setOpsValue, type DoorDeps, type WriteIn, type WriteOut } from '../ops-values/door.js';

export const CAPSULE_SHARE_KEY = 'fleet-conductor.yaml#yield.capsule_share';
export const CAPSULE_RAMP_WRITER = 'FLEET-LEAD';

export interface CapsuleMeasure { readonly capsule: { goals: number; outputs: number }; readonly mission: { goals: number; outputs: number }; readonly ratio: number | null }
export interface CapsuleRampStep { readonly move: 'up' | 'down' | 'hold'; readonly from: number; readonly to: number; readonly reason: string; readonly measure: CapsuleMeasure }

/** The window's capsule and mission totals over every host class and goal kind. ratio = capsule yield / mission yield (null = unmeasured). */
export function measureCapsuleRatio(segments: YieldSegments, minGoals: number): CapsuleMeasure {
  const capsule = { goals: 0, outputs: 0 }, mission = { goals: 0, outputs: 0 };
  for (const kinds of Object.values(segments)) for (const paths of Object.values(kinds)) {
    capsule.goals += paths.capsule.goals; capsule.outputs += paths.capsule.outputs;
    mission.goals += paths.mission.goals; mission.outputs += paths.mission.outputs;
  }
  const ratio = capsule.goals >= minGoals && mission.goals >= minGoals && mission.outputs > 0
    ? (capsule.outputs / capsule.goals) / (mission.outputs / mission.goals) : null;
  return { capsule, mission, ratio };
}

/** One step: the next rung above / below the current share, or hold. Pure. */
export function capsuleRampStep(segments: YieldSegments, y: Pick<FleetConductorPolicy['yield'], 'capsuleShare' | 'capsuleRamp'>): CapsuleRampStep {
  const { rungs, raiseRatio, lowerRatio, minGoals } = y.capsuleRamp;
  const from = y.capsuleShare;
  const measure = measureCapsuleRatio(segments, minGoals);
  const seen = `capsule ${measure.capsule.outputs}/${measure.capsule.goals} vs mission ${measure.mission.outputs}/${measure.mission.goals}`;
  if (measure.ratio === null) return { move: 'hold', from, to: from, measure, reason: `unmeasured (${seen} · need ${minGoals} goals each and a mission output)` };
  const ratio = Math.round(measure.ratio * 1000) / 1000;
  const up = rungs.find(r => r > from), down = [...rungs].reverse().find(r => r < from);
  if (measure.ratio >= raiseRatio && up !== undefined) return { move: 'up', from, to: up, measure, reason: `capsule/mission yield ratio ${ratio} >= raise ${raiseRatio} (${seen}) → one rung up` };
  if (measure.ratio < lowerRatio && down !== undefined) return { move: 'down', from, to: down, measure, reason: `capsule/mission yield ratio ${ratio} < lower ${lowerRatio} (${seen}) → one rung down` };
  return { move: 'hold', from, to: from, measure, reason: `capsule/mission yield ratio ${ratio} holds between ${lowerRatio} and ${raiseRatio} or at the ladder end (${seen})` };
}

export interface CapsuleRampIn {
  readonly dir: string; readonly now: Date; readonly windowMin: number; readonly segments: YieldSegments;
  readonly yield: Pick<FleetConductorPolicy['yield'], 'capsuleShare' | 'capsuleRamp'>;
  readonly door?: DoorDeps; readonly write?: (w: WriteIn, deps: DoorDeps) => Promise<WriteOut>;
}

/** The committed door row is also the window receipt: a crash cannot separate the move from its receipt. */
export async function runCapsuleRamp(i: CapsuleRampIn): Promise<CapsuleRampStep & { wrote: boolean; error?: string }> {
  const step = capsuleRampStep(i.segments, i.yield);
  const stateRoot = i.door?.stateRoot ?? dirname(dirname(i.dir));
  const observed = resolveOpsValues(stateRoot);
  if (observed.unreadable) return { ...step, wrote: false, error: 'ops-value ledger unreadable; ramp held' };
  const last = observed.rows.find(r => r.key === CAPSULE_SHARE_KEY);
  if (step.move === 'hold') return { ...step, wrote: false };
  if (last?.by === CAPSULE_RAMP_WRITER && i.now.getTime() - Date.parse(last.setAt) < i.windowMin * 60_000)
    return { ...step, move: 'hold', to: step.from, wrote: false, reason: `last move at ${last.setAt} is inside the ${i.windowMin}-minute window · ${step.reason}` };
  const out = await (i.write ?? setOpsValue)({ key: CAPSULE_SHARE_KEY, value: step.to, expected: step.from, by: CAPSULE_RAMP_WRITER, why: step.reason },
    { ...i.door, stateRoot, now: i.now, expectedKeyRev: last?.rev ?? 0 });
  if (!out.ok) return { ...step, wrote: false, error: out.error ?? 'refused' };
  return { ...step, wrote: true };
}
