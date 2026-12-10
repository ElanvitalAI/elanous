// FLEET-SCAFFOLD-PR-FILTER — three capsule goals (one real scene · one scaffold-only · one scaffold ⊕ real work) end as
// 1 ready PR · 0 PR ⊕ a «scaffold» stop row on a salvage branch · 1 draft labelled scaffold-partial, and the conductor's harvest
// reports yield = usable PRs / goals = 1/3.
// Real git worktrees (origin = a local bare repo) · the same judge the orchestrator's openPr wrapper calls · the real nodeHarvest.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_NO_PROGRESS_CLASS } from '../../../kit/failure-class/run.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { salvageBranchForRun } from '../../../self-implement/blocked-draft-policy.js';
import { recordRunStop } from '../../../self-implement/run-stop.js';
import type { RunLedgerEntry } from '../../../self-implement/run-ledger.js';
import {
  SCAFFOLD_MARKER, SCAFFOLD_ONLY_TOKEN, SCAFFOLD_PARTIAL_LABEL, checkWorktreeScaffold, decideScaffoldPr, type GitRun, type OpenPrArgs,
} from '../../../self-implement/scaffold-pr-filter.js';
import type { SimWorldScenario } from '../types.js';

const git: GitRun = (cwd, args) => {
  const r = spawnSync('git', [...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' } });
  return { status: r.status, stdout: r.stdout ?? '' };
};
const must = (cwd: string, args: string[]): string => {
  const r = git(cwd, args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}`);
  return r.stdout.trim();
};
const put = (root: string, path: string, text: string): void => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };

const realScene = (id: string): string => `export const simWorldScenarios = [{ id: '${id}', title: '${id}', async run(ctx) { ctx.recorder.event('drove', {}); return { ok: true }; } }];\n`;
const scaffoldScene = (id: string): string => `export const simWorldScenarios = [{ id: '${id}', title: '${id}', async run(ctx) { return { ok: false, diff: 'scaffold: ${SCAFFOLD_MARKER}', reason: 'scaffold: ${SCAFFOLD_MARKER}' }; } }];\n`;

export const fleetScaffoldPrFilterScene: SimWorldScenario = {
  id: 'FLEET-SCAFFOLD-PR-FILTER',
  title: 'Scaffold-only capsule → no PR ⊕ scaffold row · partial → draft scaffold-partial · batch yield = usable PRs / goals',
  async run(ctx) {
    const root = ctx.universeRoot;
    const origin = join(root, 'origin.git');
    mkdirSync(origin, { recursive: true });
    must(origin, ['init', '--bare', '-q', '-b', 'main']);
    const seed = join(root, 'seed');
    mkdirSync(seed, { recursive: true });
    must(seed, ['init', '-q', '-b', 'main']);
    put(seed, 'README.md', 'sim\n');
    must(seed, ['add', '-A']); must(seed, ['commit', '-q', '-m', 'seed']);
    must(seed, ['remote', 'add', 'origin', origin]); must(seed, ['push', '-q', 'origin', 'main']);

    // the three capsule worktrees — what each agy batch left behind before it opened its PR (uncommitted · the seam commits)
    const goals = [
      { id: 'SIM-REAL', files: { 'src/ux-sim/sim-world/fleet/sim-real.ts': realScene('SIM-REAL'), 'src/ux-sim/worlds/expect/fleet/sim-real.json': '{}\n' } },
      { id: 'SIM-SCAFFOLD', files: { 'src/ux-sim/sim-world/fleet/sim-scaffold.ts': scaffoldScene('SIM-SCAFFOLD'), 'src/ux-sim/worlds/packs/fleet/sim-scaffold.yaml': 'schema: 1\n' } },
      { id: 'SIM-PARTIAL', files: { 'src/ux-sim/sim-world/fleet/sim-partial-a.ts': realScene('SIM-PARTIAL-A'), 'src/ux-sim/sim-world/fleet/sim-partial-b.ts': scaffoldScene('SIM-PARTIAL-B'), 'src/kit/sim-fix.ts': 'export const fixed = true;\n' } },
    ] as const;
    const opened: OpenPrArgs[] = [];
    const stops: RunLedgerEntry[] = [];
    const salvaged: string[] = [];
    const summaries: Record<string, string> = {};
    let nextPr = 7001;
    for (const goal of goals) {
      const wt = join(root, goal.id);
      must(root, ['clone', '-q', origin, wt]);
      must(wt, ['checkout', '-q', '-b', `OP/${goal.id.toLowerCase()}`]);
      for (const [path, text] of Object.entries(goal.files)) put(wt, path, text);
      const runId = `run-${(0xa1b2c0 + goals.indexOf(goal)).toString(16)}`;
      const asked: OpenPrArgs = { title: goal.id, body: `goal ${goal.id}`, head: `OP/${goal.id.toLowerCase()}`, draft: false, cwd: wt, runId };
      // the orchestrator's openPr wrapper, step for step
      const decision = decideScaffoldPr(asked, checkWorktreeScaffold(wt, 'main', git));
      if (decision.action === 'salvage') {
        const branch = salvageBranchForRun(runId, asked.head);
        must(wt, ['add', '-A']); must(wt, ['commit', '-q', '-m', goal.id]);
        must(wt, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
        salvaged.push(branch);
        recordRunStop({ runId, goalId: goal.id, site: SCAFFOLD_ONLY_TOKEN, class: RUN_NO_PROGRESS_CLASS, cause: decision.cause, evidenceRef: `branch:${branch}`, nextMove: 'implement the scaffold scene' }, (e) => { stops.push(e); });
        summaries[goal.id] = `incomplete blocked · self-implement ${decision.cause} · salvage ${branch}`;
        continue;
      }
      opened.push(decision.args);
      const pr = nextPr++;
      summaries[goal.id] = `CHILD_RESULT ${goal.id} pr=${pr} head=abcdef012345${decision.args.labels?.includes(SCAFFOLD_PARTIAL_LABEL) ? ` ${SCAFFOLD_PARTIAL_LABEL}` : ''}`;
    }
    const prs = opened.map((a) => ({ title: a.title, draft: a.draft === true, labels: a.labels ?? [] }));
    ctx.recorder.event('fleet.scaffold.prs', { prs, salvaged, stops: stops.map((s) => ({ goal: s.goalId, data: s.data })) });

    // the conductor harvests the batch those three capsules ran in
    const policy = loadFleetConductorPolicy();
    const now = new Date('2026-12-10T03:00:00Z');
    const batchId = 'fc-sim-scaffold';
    const ports = {
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 3 } }, envelopes: goals.map((g) => ({ id: g.id, state: summaries[g.id]!.startsWith('CHILD_RESULT') ? 'done' : 'failed', summary: summaries[g.id] })) }),
      prView: () => null, pregateStart: () => ({ ok: false, detail: 'no pregate in this scene' }), pregatePoll: () => null,
      prReady: () => false, mail: () => false, boards: () => [], boardList: () => [], boardSet: () => false,
      throughput: () => ({ lands: null, target: null }), brain: async () => null, hosts: () => [], accountPin: () => ({ account: null, why: 'sim' }),
      launch: () => ({ ok: false, detail: 'no launch in this scene' }),
    } as unknown as ConductorPorts;
    const deps: ConductorDeps = { now, dir: join(root, 'conductor'), runId: 'sim-conductor', policy, ports };
    mkdirSync(deps.dir, { recursive: true });
    const ledger: Ledger = {
      goals: Object.fromEntries(goals.map((g) => [g.id, {
        id: g.id, version: '0.4.12', kind: policy.board.eligible.dispatchKinds[0] ?? '', world: 'fleet', priority: policy.board.priorities[0] ?? '',
        title: g.id, done: 'scene backfill', route: 'goal', why: 'sim', status: 'placed', attempts: 1, at: now.toISOString(), goal: g.id,
        triedHosts: ['sim-host'], batch: batchId,
      }])) as unknown as Ledger['goals'],
      batches: { [batchId]: { id: batchId, host: 'sim-host', goals: goals.map((g) => g.id), state: 'placed', at: now.toISOString() } } as unknown as Ledger['batches'],
      pregates: {},
    };
    writeFileSync(ledgerPath(deps), JSON.stringify(ledger));
    const harvested = nodeHarvest(deps) as { yield?: { goals: number; usable: number; scaffold: number; partial: number; ratio: number } };
    const observed = readLedger(deps);
    ctx.recorder.event('fleet.scaffold.yield', { yield: harvested.yield ?? null, batch: observed.batches[batchId]?.state ?? null });

    const expected = {
      prs: [{ title: 'SIM-REAL', draft: false, labels: [] }, { title: 'SIM-PARTIAL', draft: true, labels: [SCAFFOLD_PARTIAL_LABEL] }],
      salvaged: ['salvage/run-a1b2c1/OP-sim-scaffold'],
      stop: { goal: 'SIM-SCAFFOLD', class: 'no-progress', site: 'scaffold-only' },
      yield: { goals: 3, usable: 1, scaffold: 1, partial: 1, ratio: 0.333 },
    };
    const actual = {
      prs, salvaged,
      stop: stops.length === 1 ? { goal: stops[0]!.goalId, class: stops[0]!.data.class, site: stops[0]!.data.site } : stops.length,
      yield: harvested.yield ?? null,
    };
    const remoteSalvage = git(origin, ['rev-parse', '--verify', `refs/heads/${expected.salvaged[0]}`]).status === 0;
    if (JSON.stringify(actual) !== JSON.stringify(expected) || !remoteSalvage) {
      return { ok: false, diff: `expected ${JSON.stringify(expected)} · got ${JSON.stringify(actual)} · salvage on origin=${remoteSalvage}` };
    }
    return { ok: true };
  },
};

export const simWorldScenarios = [fleetScaffoldPrFilterScene];
