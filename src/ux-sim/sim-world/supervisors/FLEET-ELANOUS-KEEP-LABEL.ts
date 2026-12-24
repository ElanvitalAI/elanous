// FLEET-ELANOUS-KEEP-LABEL — a fleet draft labelled elanous:fleet is counted and classed ready;
// a human elanous:keep draft on a person branch stays excluded. Literals are independent of the kit's verdict.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PR_LABEL_NAMES, PR_LABELS } from '../../../github/pr-labels.js';
import { decideDraft, PROTECTED_LABELS, type DraftTriageInput } from '../../../self-dev/draft-triage-rules.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { subcellGoalText, type DecomposePlan, type SubCell } from '../../../worker/fleet-decompose-plan.js';
import {
  fleetLabeled, parsePrTriagePolicy, prAgingPolicyPath, triageKpi, triageRows, type TriagePr,
} from '../../../kit/pr-aging/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HUMAN_KEEP = 'elanous:keep';
const FLEET_LABEL = 'elanous:fleet';
const GREEN = 'LIGHT_PASS_NOT_FULL_GATE';
const NOW = Date.parse('2026-12-23T03:00:00.000Z');
const HOUR = 3_600_000;
const HEAD = 'a'.repeat(40);

function pr(n: number, labels: readonly string[], headRef: string): TriagePr {
  return {
    pr: n, head: HEAD, base: 'main', draft: true, title: `feat: cell ${n}`, labels,
    headAt: { at: NOW - 30 * HOUR, source: 'commit' }, held: false, green: GREEN, olderReceipt: false,
    redSteps: [], landRefusals: [], cell: { id: `CELL-${n}`, status: 'yellow' }, headRef,
    files: [`src/kit/cell-${n}.test.ts`], body: 'done-when',
  };
}

const scenario: SimWorldScenario = {
  id: 'FLEET-ELANOUS-KEEP-LABEL',
  title: 'Fleet drafts use elanous:fleet and land triage counts them; a human keep stays excluded',
  async run(ctx) {
    const pol = parsePrTriagePolicy(readFileSync(prAgingPolicyPath(resolve(import.meta.dir, '../../../..')), 'utf8'));
    const fleet = pr(701, [FLEET_LABEL], 'fleet/implement-cell-701');
    const human = pr(702, [HUMAN_KEEP], 'person/keep-702');
    const heldFleet = pr(703, [FLEET_LABEL, 'hold:review'], 'fleet/implement-cell-703');
    const doNotLand = pr(704, [FLEET_LABEL, 'elanous:do-not-land'], 'fleet/implement-cell-704');
    const leftoverKeep = pr(705, [FLEET_LABEL, HUMAN_KEEP], 'fleet/implement-cell-705');
    const oldHumanKeep = { ...pr(708, [FLEET_LABEL, HUMAN_KEEP], 'fleet/implement-cell-708'), headAt: { at: NOW - 200 * HOUR, source: 'commit' as const }, green: null, cell: { id: 'CELL-708', status: 'done' } };
    const legacy = pr(706, [HUMAN_KEEP], 'fleet/implement-cell-706');
    const unknownAge = { ...pr(707, [HUMAN_KEEP], 'fleet/implement-cell-707'), headAt: null };
    if (pol.fleetLabels.join(',') !== FLEET_LABEL) return simWorldFailure('fleet_labels is not elanous:fleet');
    if (pol.keepLabels.includes(FLEET_LABEL)) return simWorldFailure('elanous:fleet must not be a keep label');
    if (!pol.keepLabels.includes(HUMAN_KEEP)) return simWorldFailure('elanous:keep must stay a keep label');

    const ship = loadFleetConductorPolicy().ship.labels;
    if (ship.join(',') !== FLEET_LABEL || ship.includes(HUMAN_KEEP)) return simWorldFailure(`ship.labels=${ship.join(',')}`);
    const policyText = readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/fleet-conductor.yaml'), 'utf8');
    if (policyText.includes('--label elanous:keep')) return simWorldFailure('a goal template still asks for elanous:keep');
    if (!policyText.includes('--label elanous:fleet')) return simWorldFailure('goal templates do not ask for elanous:fleet');

    const sub: SubCell = { id: 'CELL-1', title: 'piece', files: ['src/a.ts'], doneWhen: 'bun test a.test.ts passes', dependsOn: [], sim: 'eln sim new fleet/CELL-1 --cell CELL-1' };
    const plan: DecomposePlan = { subcells: [sub] };
    const goal = subcellGoalText({ id: 'g', cellId: 'PARENT', goal: 'PARENT — parent' }, sub, plan);
    if (!goal.includes('--label elanous:fleet') || goal.includes('--label elanous:keep')) return simWorldFailure('decompose goal still uses the human keep label');

    const registry = PR_LABELS.find(l => l.name === PR_LABEL_NAMES.fleet);
    const keep = PR_LABELS.find(l => l.name === PR_LABEL_NAMES.keep);
    if (!registry || registry.sweep.action !== 'none') return simWorldFailure('elanous:fleet sweep is not none');
    if (!keep || keep.sweep.action !== 'exclude') return simWorldFailure('elanous:keep sweep exclude was dropped');
    if (PROTECTED_LABELS.has(FLEET_LABEL)) return simWorldFailure('sweep protects the fleet label');
    if (!PROTECTED_LABELS.has(HUMAN_KEEP)) return simWorldFailure('sweep no longer protects elanous:keep');

    const sweep = (labels: readonly string[]) => decideDraft({
      draft: { number: 1, title: 'fleet draft', branch: 'self-impl/x-goalid-a1b2c3-run', labels, body: '', createdAt: '2026-10-01T00:00:00Z' },
      runStatus: 'completed', mergedTwins: [], ageHours: 48, liveBranches: new Set(),
    } satisfies DraftTriageInput);
    if (sweep([FLEET_LABEL]).reason.startsWith('label:')) return simWorldFailure(`sweep excluded a fleet draft: ${sweep([FLEET_LABEL]).reason}`);
    if (sweep([HUMAN_KEEP]).reason !== 'label:elanous:keep') return simWorldFailure(`human keep sweep=${sweep([HUMAN_KEEP]).reason}`);

    if (!fleetLabeled(fleet, pol) || fleetLabeled(human, pol)) return simWorldFailure('fleetLabeled misclassified the two drafts');
    const rows = triageRows([fleet, human, heldFleet, doNotLand, leftoverKeep, legacy, unknownAge, oldHumanKeep], pol, NOW);
    const cls = (n: number) => rows.find(r => r.pr === n);
    const fleetRow = cls(701);
    const humanRow = cls(702);
    if (fleetRow?.cls !== 'ready') return simWorldFailure(`fleet draft class=${fleetRow?.cls ?? 'missing'} why=${fleetRow?.why ?? ''}`);
    if (humanRow?.cls !== 'keep') return simWorldFailure(`human keep class=${humanRow?.cls ?? 'missing'}`);
    if (cls(703)?.cls !== 'keep') return simWorldFailure(`fleet+hold:review class=${cls(703)?.cls ?? 'missing'}`);
    if (cls(704)?.cls !== 'keep') return simWorldFailure(`fleet+do-not-land class=${cls(704)?.cls ?? 'missing'}`);
    if (cls(705)?.cls !== 'keep') return simWorldFailure(`fleet+elanous:keep class=${cls(705)?.cls ?? 'missing'} why=${cls(705)?.why ?? ''}`);
    if (cls(708)?.cls !== 'keep') return simWorldFailure(`old fleet+elanous:keep class=${cls(708)?.cls ?? 'missing'} why=${cls(708)?.why ?? ''}`);
    if (cls(706)?.cls !== 'ready') return simWorldFailure(`legacy agent keep class=${cls(706)?.cls ?? 'missing'} why=${cls(706)?.why ?? ''}`);
    if (cls(707)?.cls !== 'keep' || !cls(707)?.why.includes('age unknown')) return simWorldFailure(`unknown age class=${cls(707)?.cls ?? 'missing'} why=${cls(707)?.why ?? ''}`);
    const kpi = triageKpi([fleet, human, heldFleet, doNotLand, leftoverKeep], pol, NOW);
    if (kpi.green_draft_prs !== 1) return simWorldFailure(`green_draft_prs=${kpi.green_draft_prs}`);

    ctx.recorder.event('fleet-label', { fleet: fleetRow.cls, human: humanRow.cls, green_draft_prs: kpi.green_draft_prs });
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 0, costUsd: 0, timeMs: 0 });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'GOAL-LAND-REPAIR-52171-PROOF' },
];
