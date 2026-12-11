// SIM-WORLD memory · ELAN-MEMORY-B — B-memory affinity maturation.
// A landed antibody whose mutated antigen recurs yields a maturation goal carrying the previous recipe and failure
// evidence; the b-memory ledger keeps a staged history; recurrence at policy maturity_max yields an owner HITL bundle.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { designAntibody, type AntibodyDecision, type AntibodyPolicy, type TreatmentCase } from '../../../kit/immune/b-cell.js';
import { landAntibody, maturationHistory } from '../../../kit/immune/memory-ledger.js';
import type { AntigenSignature, MemoryRow } from '../../../kit/immune/types.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const original: AntigenSignature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: 'fixture-a' };
const mutated: AntigenSignature = { ...original, cause: 'stalled', target: 'fixture-b' };
const day = (d: number, h = 0) => `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`;

export function loadAntibodyPolicy(): AntibodyPolicy {
  return parse(readFileSync(join(repo, 'graphs/policies/immune-antibody.yaml'), 'utf8')) as AntibodyPolicy;
}

export interface MemoryBReplay {
  maturationGoal: string;
  variantOf: unknown;
  stagesAfterTwo: number[];
  maturedStages: number[];
  hitl: AntibodyDecision;
  unrelated: AntibodyDecision;
}

/** Drive designAntibody over an append-only b-memory row history (open row, then landed row, per antibody). */
export function replayMemoryB(policy = loadAntibodyPolicy()): MemoryBReplay {
  const ledger: MemoryRow[] = [];
  const cases: TreatmentCase[] = [6, 7, 8].map(d => ({ eventId: `treat-${d}`, signature: original, at: day(d), evidence: `treatment ${d}` }));
  const seed = designAntibody({ signature: original, why: 'Repeated queue recovery', cases7d: cases, bMemory: [], now: day(9), policy }).events[0]!.meta.memory;
  ledger.push(seed, landAntibody(seed, day(9, 6)));
  const recur = (d: number, signature = mutated) => designAntibody({ signature, why: 'Antibody recurred', bMemory: ledger, now: day(d), policy,
    cases7d: [{ eventId: `fail-${d}`, signature, at: day(d), evidence: `antibody failed ${d}` }] });
  const unrelated = recur(10, { ...original, antigen: 'car-unrelated' });
  const first = recur(10);
  const stages: number[][] = [];
  let latest = first;
  for (let d = 10; latest.events.length; d++) {
    const row = latest.events[0]!.meta.memory;
    stages.push(maturationHistory(row).map(step => step.stage));
    ledger.push(row, landAntibody(row, day(d, 12)));
    latest = recur(d + 1);
  }
  return { maturationGoal: first.goals[0]?.goal ?? '', variantOf: first.events[0]?.meta.memory.body.variantOf, stagesAfterTwo: stages[1] ?? [], maturedStages: stages.at(-1) ?? [], hitl: latest, unrelated };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const r = replayMemoryB();
  const checks = {
    maturation: r.maturationGoal.includes('antibody failed 10') && r.maturationGoal.includes('Previous antibody recipe') && r.variantOf === 'queue:car-left-queue:unloaded',
    twoStage: JSON.stringify(r.stagesAfterTwo) === '[1,2]',
    hitl: r.hitl.hitlCandidate && r.hitl.goals.length === 0 && r.hitl.hitl?.reason === 'antibody-maturity-exhausted'
      && JSON.stringify(r.hitl.hitl.history.map(s => s.stage)) === '[1,2,3]' && r.hitl.hitl.failureEvidence[0]?.evidence === 'antibody failed 13',
    unchanged: JSON.stringify(r.unrelated) === '{"goals":[],"events":[],"hitlCandidate":false}',
  };
  ctx.recorder.event('immune.memory-b', { ...checks, maturedStages: r.maturedStages, llmCalls: 0 });
  const bad = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  return bad.length ? { ok: false, reason: 'memory-b-contract', diff: `failed=${bad.join(',')}` } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ELAN-MEMORY-B', title: 'Mutated recurrence matures the antibody twice, then hands off at maturity_max', run },
];
