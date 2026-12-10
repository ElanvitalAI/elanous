import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { designAntibody, writeAntibodyGoals, type AntibodyPolicy, type TreatmentCase } from '../../../kit/immune/b-cell.js';
import type { AntigenSignature } from '../../../kit/immune/types.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const signature: AntigenSignature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: 'fixture' };
const now = '2026-12-09T00:00:00.000Z';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = parse(readFileSync(join(repo, 'graphs/policies/immune-antibody.yaml'), 'utf8')) as AntibodyPolicy;
  const cases7d: TreatmentCase[] = [1, 2, 3].map(n => ({ eventId: `treatment-${n}`, signature, at: `2026-12-0${n + 5}T00:00:00.000Z`, evidence: `treatment receipt ${n}` }));
  const input = { signature, why: 'Repeated queue recovery', cases7d, bMemory: [], now, policy };
  const first = designAntibody(input);
  const dir = join(ctx.universeRoot, 'immune-bcell');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'goals.json');
  const command = writeAntibodyGoals(first.goals, path, (file, data) => writeFileSync(file, data));
  const goals: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const seed = first.events[0]?.meta.memory;
  const goal = first.goals[0];
  const base = policy.antibody.treatments_min === 3 && policy.antibody.window_days === 7
    && first.goals.length === 1 && first.events.length === 1 && seed?.kind === 'b-memory'
    && Array.isArray(goals) && goals.length === 1 && JSON.stringify(goals) === JSON.stringify(first.goals)
    && Object.keys(goals[0]).sort().join(',') === 'cell,files,goal,id'
    && typeof goal?.id === 'string' && goal.goal.includes('S:') && goal.goal.includes('C:')
    && goal.goal.includes('Q:') && goal.goal.includes('A:') && goal.goal.includes('CONTRACT')
    && goal.goal.includes('No shadow mode') && command === `eln fleet batch --goals-file '${path.replace(/'/g, "'\\''")}'`;
  let edge = false;
  if (seed && goal) {
    const duplicate = designAntibody({ ...input, bMemory: [seed] });
    const open = { ...seed, at: '2026-12-08T00:00:00.000Z' };
    const landed = { ...open, at: '2026-12-08T12:00:00.000Z', body: { ...open.body, status: 'landed' } };
    const recurrence = { eventId: 'recurrence', signature, at: now, evidence: 'recurrence receipt' };
    const next = designAntibody({ ...input, cases7d: [...cases7d, recurrence], bMemory: [open, landed] });
    const mature = designAntibody({ ...input, cases7d: [...cases7d, recurrence], bMemory: [open, { ...landed, body: { ...landed.body, stage: 3 } }] });
    edge = duplicate.goals.length === 0 && duplicate.events.length === 0 && next.goals.length === 1
      && next.events.length === 1 && next.events[0]?.meta.memory.body.stage === 1
      && next.goals[0]!.goal.includes(goal.id) && next.goals[0]!.goal.includes('recurrence receipt')
      && mature.hitlCandidate && mature.goals.length === 0 && mature.events.length === 0;
  }
  const ok = base && (ctx.scenarioId !== 'IMMUNE-BCELL-EDGE' || edge);
  ctx.recorder.event('immune.bcell', { treatments: cases7d.length, goals: first.goals.length, events: first.events.length, llmCalls: 0, policyConsumed: true, goalsFileVerified: base, edge });
  return ok ? { ok: true } : { ok: false, reason: 'immune-bcell-contract', diff: `base=${base} edge=${edge} goals=${first.goals.length} events=${first.events.length}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'IMMUNE-BCELL', title: 'Three treatments produce an antibody fleet goal', engines: ['graph'], run },
  { id: 'IMMUNE-BCELL-EDGE', title: 'Open antibodies deduplicate and recurrence matures', engines: ['graph'], run },
  { id: 'IMMUNE-BCELL-EVENT', title: 'Test-universe treatment events produce an antibody', engines: ['graph'], run },
];
