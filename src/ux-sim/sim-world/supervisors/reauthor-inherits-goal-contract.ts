// SIM-WORLD supervisors · REAUTHOR-INHERITS-GOAL-CONTRACT (0.4.13 P0).
// Done-when: a recarded or rewritten conductor goal keeps the contract it was placed with when its board cell has none.
//
// S: 12-12 감사 (seat-state/OP/goal-authoring-audit-1212) — 24h goal-rejected 135, 38 of them a recard / rewrite_on_retry that
//    dropped the stored goal text and read the contract only from the board: dsp-supply-refill rows (contract only in the goal
//    text, no row.contract) 18 · LAND-REPAIR rows (old board cells with no contract) 20.
// The scene drives the REAL node bodies (autopsy → read → route → write → verify · src/kit/fleet-conductor/graph-nodes.ts) and the
// shipped policies (fleet-conductor.yaml · principles-lint.yaml) with fake ports (a board whose cells carry NO contract · no host),
// then runs the SAME launch lint `eln mission run` runs over every verified goal. Every expectation is a literal.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeRead, nodeRoute, nodeVerify, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal, type BoardItem } from '../../../kit/fleet-conductor/index.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import { lintPrinciples, loadPrinciplesPolicy } from '../../../kit/principles-lint/index.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-12T05:00:00.000Z');
/** a supply-refill goal: its contract rides only the goal text — the board cell has none · recarded (goal timeout) */
const REFILL = 'SIM-REFILL-RECARD';
/** a LAND-REPAIR goal whose launch was refused: rewrite_on_retry (contract only in the stored text) */
const REWRITE = 'LAND-REPAIR-91001';
/** an old LAND-REPAIR row with no contract anywhere → the kind's common template */
const TEMPLATE = 'LAND-REPAIR-91002';
/** a contractless cell with no contract in its text either → still refused at verify (never a silent pass) */
const BARE = 'SIM-BARE-RECARD';
/** its stored text carries contract A, its board cell a DIFFERENT complete contract B → the goal keeps A (goal before board) */
const DIFFERS = 'SIM-BOARD-DIFFERS';
/** re-authorings spent in total (autopsy.reauthor_max) → stays a card */
const SPENT = 'SIM-SPENT-RECARD';
const TIMEOUT = 'over 40 min · incomplete blocked · stopped: goal timeout: over 40 min · turns 9';
const LAUNCH_REFUSED = 'mission startup failed before receipt: PrinciplesRefusedError principles-lint core-edge-proof @launch · Add one ## CONTRACT section';

const launchRefusals = (goal: string): string[] =>
  lintPrinciples('launch', { subject: 'goal', id: 'mission run', evidenceTags: [], contract: contractFromDocument(goal), goalText: goal, repoRoot: process.cwd() },
    loadPrinciplesPolicy(), { now: NOW }).filter(f => f.level === 'refuse').map(f => f.rule);

export interface ReauthorResult {
  readonly status: Record<string, string>;
  readonly launchRefusals: Record<string, string[]>;
  readonly contractFrom: Record<string, string | null>;
  readonly rejected: string[];
  readonly spentWhy: string;
  /** the first core claim of each verified goal's ## CONTRACT — which contract it kept, not only that it has one */
  readonly claims: Record<string, string>;
}

export async function runReauthorScene(root: string): Promise<ReauthorResult> {
  const policy = loadFleetConductorPolicy();
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const row = (id: string, status: GoalRow['status'], extra: Partial<GoalRow> = {}): GoalRow => ({ id, version: '0.4.13', kind: 'implement', world: 'ops', priority: 'P0',
    title: `${id} title`, done: `${id} works`, route: 'goal', why: 'placed', status, attempts: 1, at: '2026-12-12T04:00:00.000Z', triedHosts: [], ...extra });
  const text = (id: string, kind: string, contract: ReturnType<typeof simCellContract>) =>
    writeGoal({ id, version: '0.4.13', priority: 'P0', title: `${id} title`, done: `${id} works`, kind, world: 'ops', contract }, 'Do it.', policy);
  const ledger = { goals: {
    [REFILL]: row(REFILL, 'carded', { cls: 'unclassified', summary: TIMEOUT, goal: text(REFILL, 'implement', simCellContract(REFILL)) }),
    [REWRITE]: row(REWRITE, 'autopsy', { kind: 'land-repair', attempts: 0, summary: LAUNCH_REFUSED, goal: text(REWRITE, 'land-repair', repairCellContract(REWRITE, 91001, 'pregate-red')) }),
    [TEMPLATE]: row(TEMPLATE, 'routed', { kind: 'land-repair', attempts: 0 }),
    [BARE]: row(BARE, 'carded', { cls: 'unclassified', summary: TIMEOUT, goal: 'old goal text without a contract' }),
    [DIFFERS]: row(DIFFERS, 'carded', { cls: 'unclassified', summary: TIMEOUT, goal: text(DIFFERS, 'implement', simCellContract(DIFFERS)) }),
    [SPENT]: row(SPENT, 'carded', { cls: 'unclassified', summary: TIMEOUT, reauthors: policy.autopsy.reauthorMax ?? 0, goal: text(SPENT, 'implement', simCellContract(SPENT)) }),
  }, batches: {}, pregates: {} };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  // the board: every cell present, none with a contract (the case the old re-author lost the contract in) — but DIFFERS, whose board
  // contract differs from the one its goal was placed with
  const board: BoardItem[] = [REFILL, REWRITE, TEMPLATE, BARE, SPENT, DIFFERS].map(id => ({ id, title: `${id} title`, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, owner: 'TC', dispatchKind: 'code',
    ...(id === DIFFERS ? { contract: simCellContract('SIM-OTHER-CONTRACT') } : {}) }));
  const ports = {
    boards: () => ['0.4.13'], throughput: () => ({ lands: 9, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
    comebackInstallAt: () => '2026-12-12T04:30:00Z', boardDedup: () => ({ mainLog: '', openPrCells: new Set<string>() }),
    brain: async () => null, hosts: () => [], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: false, detail: 'no host in this scene' }),
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
  } as unknown as ConductorPorts;
  const d: ConductorDeps = { now: NOW, dir, runId: 'sim-reauthor', policy, ports };
  nodeAutopsy(d); await nodeRead(d); nodeRoute(d); await nodeWrite(d); nodeVerify(d);
  const l = readLedger(d);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as { kind?: string; id?: string; cell?: string; contract?: string | null; source?: string });
  const from = (id: string): string | null => {
    const e = events.find(x => (x.kind === 'recarded' || x.kind === 'rewrite-on-retry') && x.cell === id);
    if (e) return e.contract ?? null;
    return events.find(x => x.kind === 'contract-template' && x.cell === id)?.source ?? null;
  };
  const ids = [REFILL, REWRITE, TEMPLATE, BARE, SPENT, DIFFERS];
  const claim = (goal: string | undefined): string => { const c = contractFromDocument(goal ?? ''); return 'value' in c ? c.value.core[0]?.claim ?? '' : ''; };
  return {
    status: Object.fromEntries(ids.map(id => [id, l.goals[id]!.status])),
    launchRefusals: Object.fromEntries(ids.filter(id => l.goals[id]!.status === 'verified').map(id => [id, launchRefusals(l.goals[id]!.goal ?? '')])),
    contractFrom: Object.fromEntries(ids.map(id => [id, from(id)])),
    rejected: events.filter(e => e.kind === 'goal-rejected').map(e => e.id ?? '?'),
    spentWhy: l.goals[SPENT]!.why,
    claims: Object.fromEntries(ids.filter(id => l.goals[id]!.status === 'verified').map(id => [id, claim(l.goals[id]!.goal)])),
  };
}

const EXPECTED: ReauthorResult = {
  status: { [REFILL]: 'verified', [REWRITE]: 'verified', [TEMPLATE]: 'verified', [BARE]: 'card', [SPENT]: 'carded', [DIFFERS]: 'verified' },
  launchRefusals: { [REFILL]: [], [REWRITE]: [], [TEMPLATE]: [], [DIFFERS]: [] },
  contractFrom: { [REFILL]: 'goal', [REWRITE]: 'goal', [TEMPLATE]: 'template', [BARE]: null, [SPENT]: null, [DIFFERS]: 'goal' },
  rejected: [BARE],
  spentWhy: 'goal-timeout · re-authorings spent (autopsy.reauthor_max)',
  claims: {
    [REFILL]: `${REFILL} meets its done-when`,
    [REWRITE]: 'What #91001 changes works together with main\'s newer code, and #91001 is no longer refused for pregate-red · proved by running the repaired behaviour, never by a commit or a merge of the branch',
    [TEMPLATE]: 'What #91002 changes works together with main\'s newer code, and #91002 is no longer refused for land-repair · proved by running the repaired behaviour, never by a commit or a merge of the branch',
    [DIFFERS]: `${DIFFERS} meets its done-when`,
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REAUTHOR-INHERITS-GOAL-CONTRACT',
  title: 'A recarded or rewritten conductor goal keeps the contract it was placed with when its board cell has none · verify passes',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = await runReauthorScene(ctx.universeRoot);
    ctx.recorder.event('conductor.reauthor-inherits-contract', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'reauthor contract', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
