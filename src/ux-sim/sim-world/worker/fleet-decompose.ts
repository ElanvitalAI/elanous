// SIM-WORLD worker · FLEET-GOAL-AUTO-DECOMPOSE (0.4.5 P0 · 대표 12-04 05:29). The real graph (graphs/work/goal-decompose.yaml) over
// the real handlers (src/worker/fleet-decompose-graph.ts) with a fake world: a repo of named files, an outcomes ledger, a brain
// that answers scripted plans, a board, a fleet whose children answer `CHILD_RESULT <id> pr=<n>` (or fail), a decision ledger.
// Seven scenes: a big cell → 5 sub-cells in dependency order · a cyclic plan rejected and re-planned · a tiny cell untouched ·
// an open-question cell → decision card, no launch · a sub-cell that fails twice → the parent blocked with the autopsy ·
// a big cell the brain cannot split → indivisible (hand to a tab/Pod · no capsule · no board row · no card) ·
// every board write refused (HQ relay too) → needs a person, no sub-cell launched.
// FLEET-BATCH-NO-REFUSE (대표 12-06 · msb1 4/4 BSIM goals refused, 0 launched): a goal listing its new files launches as is · a small
// listed goal skips the brain even with past failures · a big goal splits over new files the goal lists · indivisible = launched
// as one capsule · a batch of 16 mixed goals launches 13 and says «launched 13 of 16».
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGoalDecompose, type DecomposeCard, type FleetDecomposePorts } from '../../../worker/fleet-decompose-graph.js';
import { decomposeBatchGoals } from '../../../worker/fleet-decompose-batch.js';
import { fleetBatchCliSummary } from '../../../worker/fleet-batch-cli-summary.js';
import { liveFleetDecomposePorts } from '../../../worker/fleet-decompose-live.js';
import { decideFence } from '../../../hq/lease.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hqHosts } from '../../../kit/resource-facts/route.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadFleetDecomposePolicy, subCellVerdict, type DecomposeGoal, type SubCell } from '../../../worker/fleet-decompose.js';
import { graphEndLine } from '../../../worker/child-harness-graph.js';
import { scoreGoalRubric } from '../../../self-dev/goal-rubric.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type Outcome = SimWorldScenarioOutcome;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x);
const same = (name: string, got: unknown, want: unknown): Outcome | null =>
  canon(got) === canon(want) ? null : { ok: false, reason: `${name} mismatch`, diff: `got ${canon(got)} · want ${canon(want)}` };
const first = (...c: (Outcome | null)[]): Outcome => c.find((x) => x !== null) ?? { ok: true };

const REPO = new Set([
  'src/ent/orgs.ts', 'src/ent/members.ts', 'src/ent/billing.ts', 'src/ent/invites.ts', 'src/ent/audit.ts', 'src/ent/migrate.ts', 'src/ent/space.ts',
  'src/util/one-liner.ts',
]);
// importers (depth 1) — orgs.ts is imported by members.ts and billing.ts
const IMPORTERS: Readonly<Record<string, readonly string[]>> = { 'src/ent/orgs.ts': ['src/ent/members.ts', 'src/ent/billing.ts'] };

const sub = (id: string, files: string[], dependsOn: string[] = []): Record<string, unknown> =>
  ({ id, title: `${id} step`, files, done_when: `bun test ${files[0]!.replace(/\.ts$/, '.test.ts')} passes`, depends_on: dependsOn,
    sim: `eln sim new enterprise/${id} --cell ${id} --title "${id} proves its step"` });

const FIVE = { subcells: [
  sub('ENT-LEDGER-UNIFY-1', ['src/ent/orgs.ts']),
  sub('ENT-LEDGER-UNIFY-2', ['src/ent/members.ts'], ['ENT-LEDGER-UNIFY-1']),
  sub('ENT-LEDGER-UNIFY-3', ['src/ent/invites.ts']),
  sub('ENT-LEDGER-UNIFY-4', ['src/ent/migrate.ts'], ['ENT-LEDGER-UNIFY-2', 'ENT-LEDGER-UNIFY-3']),
  sub('ENT-LEDGER-UNIFY-5', ['src/ent/space.ts'], ['ENT-LEDGER-UNIFY-4']),
] };
const CYCLIC = { subcells: [
  sub('ENT-LEDGER-UNIFY-1', ['src/ent/orgs.ts'], ['ENT-LEDGER-UNIFY-2']),
  sub('ENT-LEDGER-UNIFY-2', ['src/ent/members.ts'], ['ENT-LEDGER-UNIFY-1']),
] };
const TWO = { subcells: [
  sub('ENT-LEDGER-UNIFY-1', ['src/ent/orgs.ts']),
  sub('ENT-LEDGER-UNIFY-2', ['src/ent/members.ts'], ['ENT-LEDGER-UNIFY-1']),
] };

export const BIG_GOAL: DecomposeGoal = { id: 'g1', cellId: 'ENT-LEDGER-UNIFY', goal: [
  'ENT-LEDGER-UNIFY — one orgs table — five modules (src/ent/members.ts · src/ent/billing.ts · src/ent/invites.ts · src/ent/audit.ts) · migration',
  '',
  'Done-when (cell): five modules read and write one member DB',
  '',
  'Rules (read AGENTS.md):',
  '- Last line: `CHILD_RESULT ENT-LEDGER-UNIFY pr=<number>`',
].join('\n') };
const TINY_GOAL: DecomposeGoal = { id: 'g2', cellId: 'ONE-LINER-FIX', goal: 'ONE-LINER-FIX — trim the trailing space in `src/util/one-liner.ts`\n\nDone-when (cell): bun test src/util/one-liner.test.ts passes' };
const DESIGN_GOAL: DecomposeGoal = { id: 'g3', cellId: 'ENT-SIGNUP-ORG-STEP', goal: [
  'ENT-SIGNUP-ORG-STEP — ask the company at signup',
  '',
  'Done-when (cell): signup asks the company code',
  'Open questions:',
  '- one company code per org, or one per invite?',
  '- does a personal account skip the step?',
].join('\n') };

export interface World {
  readonly ports: FleetDecomposePorts;
  readonly prompts: string[];
  readonly registered: string[];
  readonly launches: string[];
  readonly cards: DecomposeCard[];
  readonly blocked: string[];
  readonly root: string;
}

function world(opts: { plans: unknown[]; planFor?: (user: string) => unknown; pastFailures?: Record<string, number>; failAlways?: readonly string[]; boardRefuses?: boolean; graphChildren?: boolean; maxReplans?: number; random: () => number }): World {
  const policy = loadFleetDecomposePolicy();
  const root = mkdtempSync(join(tmpdir(), 'sim-fleet-decompose-'));
  const prompts: string[] = []; const registered: string[] = []; const launches: string[] = []; const cards: DecomposeCard[] = []; const blocked: string[] = [];
  let answer = 0;
  let pr = 43000 + Math.floor(opts.random() * 100) * 10;
  const ports: FleetDecomposePorts = {
    policy: opts.maxReplans === undefined ? policy : { ...policy, plan: { ...policy.plan, maxReplans: opts.maxReplans } },
    fileExists: (p) => REPO.has(p),
    pathState: (p) => (REPO.has(p) ? 'file' : [...REPO].some((f) => f.startsWith(`${p}/`)) ? 'dir' : 'missing'),
    listFiles: () => [...REPO],
    radiusOf: (files) => files.flatMap((f) => IMPORTERS[f] ?? []),
    pastFailures: (cell) => opts.pastFailures?.[cell] ?? 0,
    llm: async (system, user) => { prompts.push(`${system}\n${user}`); return JSON.stringify(opts.planFor ? opts.planFor(user) : opts.plans[Math.min(answer++, opts.plans.length - 1)]); },
    register: async (s: SubCell, parent) => {
      if (opts.boardRefuses) return { ok: false, detail: '원장 쓰기는 지금 본부로 보내라 (relay: ssh exit 255)' };
      registered.push(`${s.id}<${parent.cellId}${s.dependsOn.length ? `|after ${s.dependsOn.join('+')}` : ''}`); return { ok: true, detail: 'added' }; },
    runSubCell: async (s, attempt) => {
      launches.push(`${s.id}#${attempt}`);
      if (opts.graphChildren) {
        // the capsule's real end line (graphEndLine) judged by the live port's real verdict (subCellVerdict) — no hand-written ok
        const fail = opts.failAlways?.includes(s.id) === true;
        if (!fail) pr += 1;
        const summary = graphEndLine({ stage: fail ? 'gate-failed' : 'pr-opened', ok: !fail, runId: `run-${s.id}-${attempt}`, prUrl: fail ? null : `https://github.com/o/r/pull/${pr}`,
          prNumber: fail ? null : pr, branch: null, detail: fail ? 'gate failed after main-sync (clean-merge integration break)' : null, engine: 'graph', graphRunId: `si-run-${s.id}-${attempt}` },
          'kinds agent 3 · gate 4 · git 2 · judge 1');
        return { ...subCellVerdict(fail ? 'blocked' : 'done', summary, s.id), summary };
      }
      if (opts.failAlways?.includes(s.id)) return { ok: false, pr: null, summary: `tool budget spent before ${s.files[0]}` };
      pr += 1;
      return { ok: true, pr, summary: `CHILD_RESULT ${s.id} pr=${pr} head=abcdefabcdef tests=3/0 done` };
    },
    verifyParent: async () => ({ verdict: 'pass', detail: 'sim enterprise/ENT-LEDGER-UNIFY 5/0' }),
    raiseCard: async (card) => { cards.push(card); return { ok: true, id: `D-${cards.length}`, detail: 'raised' }; },
    markBlocked: async (parent, autopsy) => { blocked.push(`${parent.cellId}: ${autopsy}`); return { ok: true, detail: 'marked' }; },
  };
  return { ports, prompts, registered, launches, cards, blocked, root };
}

async function inWorld(opts: Parameters<typeof world>[0], goal: DecomposeGoal, check: (w: World, out: Awaited<ReturnType<typeof runGoalDecompose>>) => Outcome): Promise<Outcome> {
  const w = world(opts);
  try { return check(w, await runGoalDecompose(goal, w.ports, { root: w.root })); } finally { rmSync(w.root, { recursive: true, force: true }); }
}

/** past failures 4 → big → five sub-cells: 1 → 2 · 3 · (2,3) → 4 → 5 — four dependency waves: {1 ∥ 3} → 2 → 4 → 5. */
async function bigFiveScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  return inWorld({ plans: [FIVE], pastFailures: { 'ENT-LEDGER-UNIFY': 4 }, random: ctx.random }, BIG_GOAL, (w, out) => first(
    same('terminal', out.terminal, 'decomposed'),
    same('path', out.path, ['size', 'route', 'scout', 'decompose', 'verify-plan', 'register', 'fan-out', 'final-verify', 'decomposed']),
    same('size', [out.size?.size_class, out.size?.past_failures], ['big', 4]),
    same('registered', w.registered, ['ENT-LEDGER-UNIFY-1<ENT-LEDGER-UNIFY', 'ENT-LEDGER-UNIFY-2<ENT-LEDGER-UNIFY|after ENT-LEDGER-UNIFY-1', 'ENT-LEDGER-UNIFY-3<ENT-LEDGER-UNIFY',
      'ENT-LEDGER-UNIFY-4<ENT-LEDGER-UNIFY|after ENT-LEDGER-UNIFY-2+ENT-LEDGER-UNIFY-3', 'ENT-LEDGER-UNIFY-5<ENT-LEDGER-UNIFY|after ENT-LEDGER-UNIFY-4']),
    same('launch order', w.launches, ['ENT-LEDGER-UNIFY-1#1', 'ENT-LEDGER-UNIFY-3#1', 'ENT-LEDGER-UNIFY-2#1', 'ENT-LEDGER-UNIFY-4#1', 'ENT-LEDGER-UNIFY-5#1']),
    same('waves', out.lanes.map((l) => [l.wave, l.subcells]), [[0, ['ENT-LEDGER-UNIFY-1']], [0, ['ENT-LEDGER-UNIFY-3']], [1, ['ENT-LEDGER-UNIFY-2']], [2, ['ENT-LEDGER-UNIFY-4']], [3, ['ENT-LEDGER-UNIFY-5']]]),
    same('prs', Object.keys(out.prs).length, 5),
    same('llm calls', w.prompts.length, 1),
    same('cards', w.cards.length, 0),
  ));
}

/** a cyclic plan → verify names the cycle → the brain plans again with the reason → the second plan runs. */
async function cyclicReplanScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  return inWorld({ plans: [CYCLIC, TWO], pastFailures: { 'ENT-LEDGER-UNIFY': 2 }, random: ctx.random }, BIG_GOAL, (w, out) => first(
    same('terminal', out.terminal, 'decomposed'),
    same('path', out.path, ['size', 'route', 'scout', 'decompose', 'verify-plan', 'decompose', 'verify-plan', 'register', 'fan-out', 'final-verify', 'decomposed']),
    same('llm calls', w.prompts.length, 2),
    same('replan names the cycle', w.prompts[1]?.includes('cycle in depends_on: ENT-LEDGER-UNIFY-1 → ENT-LEDGER-UNIFY-2 → ENT-LEDGER-UNIFY-1') ?? false, true),
    same('launch order', w.launches, ['ENT-LEDGER-UNIFY-1#1', 'ENT-LEDGER-UNIFY-2#1']),
  ));
}

/** a one-file cell with no history → small → launch as is: no brain, no board row, no child from the graph. */
async function tinyUntouchedScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  return inWorld({ plans: [FIVE], random: ctx.random }, TINY_GOAL, (w, out) => first(
    same('terminal', out.terminal, 'launch'),
    same('path', out.path, ['size', 'route', 'launch']),
    same('size', [out.size?.size_class, out.size?.named_files, out.size?.reasons], ['small', 1, []]),
    same('side effects', [w.prompts.length, w.registered.length, w.launches.length, w.cards.length], [0, 0, 0, 0]),
  ));
}

/** open questions in the cell → a 대표 decision card with those questions · no brain · no launch. */
async function needsDesignScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  return inWorld({ plans: [FIVE], random: ctx.random }, DESIGN_GOAL, (w, out) => first(
    same('terminal', out.terminal, 'needs-design'),
    same('path', out.path, ['size', 'route', 'design-card', 'needs-design']),
    same('card', w.cards.map((c) => [c.parent, c.questions]), [['ENT-SIGNUP-ORG-STEP', ['one company code per org, or one per invite?', 'does a personal account skip the step?']]]),
    same('no launch', [w.prompts.length, w.launches.length, w.registered.length], [0, 0, 0]),
    same('card id', out.card, 'D-1'),
  ));
}

/** big, but every plan is one step (no split) → rejected max_replans times → indivisible: the caller launches it as one capsule. */
async function indivisibleScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const one = { subcells: [sub('ENT-LEDGER-UNIFY-1', ['src/ent/orgs.ts', 'src/ent/members.ts'])] };
  return inWorld({ plans: [one], pastFailures: { 'ENT-LEDGER-UNIFY': 2 }, random: ctx.random }, BIG_GOAL, (w, out) => first(
    same('terminal', out.terminal, 'indivisible'),
    same('path', out.path, ['size', 'route', 'scout', 'decompose', 'verify-plan', 'decompose', 'verify-plan', 'decompose', 'verify-plan', 'indivisible']),
    same('llm calls', w.prompts.length, 3),
    same('no side effects', [w.registered.length, w.launches.length, w.cards.length, w.blocked.length], [0, 0, 0, 0]),
    same('summary says one capsule', out.summary.includes('big but indivisible') && out.summary.includes('launchable as one capsule') && !out.summary.includes('no capsule'), true),
  ));
}

/** plans with 4, 3 and 2 faults and then a good one: past max_replans it goes on while a plan is better than all before it ·
 *  2 faults every time: it stops at max_replans and the cell runs whole · max_replans 0: the first rejected plan is the last. */
async function replanWhileBetterScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const faulty = (n: number) => ({ subcells: [...TWO.subcells, ...Array.from({ length: n }, (_, i) => sub(`ENT-LEDGER-UNIFY-${i + 3}`, [`src/nowhere/${i}.ts`]))] });
  const run = (plans: Record<string, unknown>[], calls: number, terminal: string, maxReplans?: number) => inWorld({ plans, maxReplans, pastFailures: { 'ENT-LEDGER-UNIFY': 2 }, random: ctx.random }, BIG_GOAL,
    (w, out) => first(same('terminal', out.terminal, terminal), same('llm calls', w.prompts.length, calls), same('cards', w.cards.length, 0)));
  const better = await run([faulty(4), faulty(3), faulty(2), TWO], 4, 'decomposed');
  const stuck = better.ok ? await run([faulty(2)], 3, 'indivisible') : better;
  return stuck.ok ? run([faulty(2), TWO], 1, 'indivisible', 0) : stuck;
}

/** every board write refused (the HQ relay too) → unregistered → needs a person · not one sub-cell launched. */
async function boardUnregisteredScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  return inWorld({ plans: [FIVE], pastFailures: { 'ENT-LEDGER-UNIFY': 4 }, boardRefuses: true, random: ctx.random }, BIG_GOAL, (w, out) => first(
    same('terminal', out.terminal, 'needs-human'),
    same('path', out.path, ['size', 'route', 'scout', 'decompose', 'verify-plan', 'register', 'needs-human']),
    same('no launch', [w.launches.length, w.registered.length, w.cards.length], [0, 0, 0]),
    same('summary names the rows', out.summary.includes('board rows not written: ENT-LEDGER-UNIFY-1') && out.summary.includes('no sub-cell launched'), true),
  ));
}

/** sub-cell 2 fails both tries → its wave fails → 4 (next wave) never starts → the parent is blocked with the autopsy · 3 (wave 0) ran. */
/** FLEET-DECOMPOSE-GRAPH-PR (12-07 night batch A · 5 parents blocked, 6 sub-cell PRs opened — one merged — all counted failed):
 *  children that end on the graph engine's `graph pr-opened · … · pr <url>` line count as done the first time — one launch per
 *  sub-cell, no duplicate PR, the dependants start, the parent decomposes. A gate-failed graph child still fails and blocks. */
async function graphChildPrScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const plan = { subcells: [
    sub('ENT-LEDGER-UNIFY-1', ['src/ent/orgs.ts']),
    sub('ENT-LEDGER-UNIFY-2', ['src/ent/members.ts'], ['ENT-LEDGER-UNIFY-1']),
    sub('ENT-LEDGER-UNIFY-3', ['src/ent/audit.ts']),
  ] };
  const ok = await inWorld({ plans: [plan], pastFailures: { 'ENT-LEDGER-UNIFY': 3 }, graphChildren: true, random: ctx.random }, BIG_GOAL, (w, out) => first(
    same('terminal', out.terminal, 'decomposed'),
    same('one launch per sub-cell', [...w.launches].sort(), ['ENT-LEDGER-UNIFY-1#1', 'ENT-LEDGER-UNIFY-2#1', 'ENT-LEDGER-UNIFY-3#1']),
    same('prs named', Object.values(out.prs).every((n) => typeof n === 'number' && n > 0) && Object.keys(out.prs).length === 3, true),
    same('blocked rows', w.blocked.length, 0),
  ));
  if (!ok.ok) return ok;
  return inWorld({ plans: [plan], pastFailures: { 'ENT-LEDGER-UNIFY': 3 }, graphChildren: true, failAlways: ['ENT-LEDGER-UNIFY-1'], random: ctx.random }, BIG_GOAL, (w, out) => first(
    same('terminal (gate-failed child)', out.terminal, 'blocked'),
    same('gate-failed tries', w.launches.filter((l) => l.startsWith('ENT-LEDGER-UNIFY-1#')), ['ENT-LEDGER-UNIFY-1#1', 'ENT-LEDGER-UNIFY-1#2']),
    same('dependant never started', w.launches.some((l) => l.startsWith('ENT-LEDGER-UNIFY-2#')), false),
  ));
}

async function subcellFailsTwiceScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const plan = { subcells: [
    sub('ENT-LEDGER-UNIFY-1', ['src/ent/orgs.ts']),
    sub('ENT-LEDGER-UNIFY-2', ['src/ent/members.ts'], ['ENT-LEDGER-UNIFY-1']),
    sub('ENT-LEDGER-UNIFY-3', ['src/ent/audit.ts']),
    sub('ENT-LEDGER-UNIFY-4', ['src/ent/migrate.ts'], ['ENT-LEDGER-UNIFY-2']),
  ] };
  return inWorld({ plans: [plan], pastFailures: { 'ENT-LEDGER-UNIFY': 3 }, failAlways: ['ENT-LEDGER-UNIFY-2'], random: ctx.random }, BIG_GOAL, (w, out) => first(
    same('terminal', out.terminal, 'blocked'),
    same('path', out.path, ['size', 'route', 'scout', 'decompose', 'verify-plan', 'register', 'fan-out', 'block', 'blocked']),
    same('sub-cell 2 tries', w.launches.filter((l) => l.startsWith('ENT-LEDGER-UNIFY-2#')), ['ENT-LEDGER-UNIFY-2#1', 'ENT-LEDGER-UNIFY-2#2']),
    same('never started', w.launches.some((l) => l.startsWith('ENT-LEDGER-UNIFY-4#')), false),
    same('independent lane ran', w.launches.includes('ENT-LEDGER-UNIFY-3#1'), true),
    same('blocked rows', w.blocked.length, 1),
    same('autopsy', (w.blocked[0] ?? '').includes('ENT-LEDGER-UNIFY-2 failed 2/2 tries') && (w.blocked[0] ?? '').includes('not started: ENT-LEDGER-UNIFY-4'), true),
  ));
}

// ---------- FLEET-BATCH-NO-REFUSE ----------

/** The 12-06 msb1 goal shape: one line, many commas (title_scope_items ≫ 4), two NEW files in a NEW directory. */
const bsim = (n: string): DecomposeGoal => ({ id: `BSIM-${n}`, cellId: `BSIM-${n}`, files: [`src/sim/browser/${n.toLowerCase()}.ts`, `src/sim/browser/${n.toLowerCase()}.sim.test.ts`],
  goal: `Add a sim-world browser device for ${n} to src/sim/browser/${n.toLowerCase()}.ts (+ .sim.test.ts): tabs, history, find-in-page, zoom memory, downloads, bookmarks, window bounds. Scenes cover each edge. Done when: the new .sim.test.ts passes.` });

/** a goal listing two new files (dir missing too) → launch as is: the size node never sends it to the brain. */
async function newFileGoalScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  return inWorld({ plans: [FIVE], random: ctx.random }, bsim('CHROME-OPS'), (w, out) => first(
    same('terminal', out.terminal, 'launch'),
    same('path', out.path, ['size', 'route', 'launch']),
    same('size', [out.size?.size_class, out.size?.as_is, out.size?.listed_files, out.size?.reasons], ['small', true, 2, []]),
    same('title alone would be big', (out.size?.title_scope_items ?? 0) >= 4, true),
    same('no brain · no board · no card', [w.prompts.length, w.registered.length, w.cards.length], [0, 0, 0]),
  ));
}

/** a goal listing 3 existing files with 4 past failures → still small (as is ≤ size.as_is_max_listed_files) → no decompose. */
async function smallSkipsDecomposeScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const goal: DecomposeGoal = { ...BIG_GOAL, files: ['src/ent/orgs.ts', 'src/ent/members.ts', 'src/ent/billing.ts'] };
  return inWorld({ plans: [FIVE], pastFailures: { 'ENT-LEDGER-UNIFY': 4 }, random: ctx.random }, goal, (w, out) => first(
    same('terminal', out.terminal, 'launch'),
    same('path', out.path, ['size', 'route', 'launch']),
    same('size', [out.size?.size_class, out.size?.as_is, out.size?.past_failures], ['small', true, 4]),
    same('no brain', w.prompts.length, 0),
  ));
}

/** a goal listing 4 NEW files (> as is bound) with a big title → decompose → the plan names those new files → verify accepts →
 *  two sub-cells run. Before 12-06 every such plan was rejected «does not exist and neither does src/sim/browser/». */
async function bigNewFilesSplitScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const files = ['src/sim/browser/a.ts', 'src/sim/browser/b.ts', 'src/sim/browser/c.ts', 'src/sim/browser/d.ts'];
  const goal: DecomposeGoal = { id: 'BSIM-PAIR', cellId: 'BSIM-PAIR', files, goal: 'BSIM-PAIR — two browser devices — a, b, c, d, e\n\nDone-when (cell): both sim tests pass' };
  const plan = { subcells: [sub('BSIM-PAIR-1', files.slice(0, 2)), sub('BSIM-PAIR-2', files.slice(2), ['BSIM-PAIR-1'])] };
  return inWorld({ plans: [plan], random: ctx.random }, goal, (w, out) => first(
    same('terminal', out.terminal, 'decomposed'),
    same('path', out.path, ['size', 'route', 'scout', 'decompose', 'verify-plan', 'register', 'fan-out', 'final-verify', 'decomposed']),
    same('size', [out.size?.size_class, out.size?.as_is, out.size?.listed_files], ['big', false, 4]),
    same('launches', w.launches, ['BSIM-PAIR-1#1', 'BSIM-PAIR-2#1']),
  ));
}

/** Run the real batch door and registry with a synthetic child driver. */
async function runSyntheticBatch(goals: Parameters<typeof runFleetBatch>[0]['goals']) {
  const spawnLog: string[] = []; let seq = 0;
  const driver: FleetDriver = {
    id: 'child-harness',
    async spawn(input) { const ref = `c${++seq}`; spawnLog.push(input.goal!); return { ref, registryId: `capsule:${ref}`, adopt: false }; },
    async collect() { return { tail: 'done', result: { ok: true, summary: 'did it' } }; },
    async stop() { return 'stopped'; },
    async cleanup(ref) { return { salvaged: [], removed: [`.worktrees/capsule/${ref}`], left: [] }; },
  };
  const store = new WorkerRegistryStore(':memory:', () => new Date('2026-12-06T00:00:00.000Z'));
  try {
    const cellDoor = { claim: () => ({ ok: true as const }), bind: () => {}, release: () => {} };
    const batch = await runFleetBatch({ goals, cellDoor, kind: 'child-harness', params: { repo: '/sim/repo' }, owner: 'sim',
      fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 },
      policy: loadFleetBatchPolicy(), sleep: async () => { await Promise.resolve(); } });
    return { batch, spawnLog };
  } finally { store.close(); }
}

/** 16 goals through the batch split: 6 listed new-file · 4 tiny · 2 big split · 2 indivisible · 1 open question · 1 non-code →
 *  launched 13 (6 + 4 + 2 indivisible as one capsule each + 1 non-code) · handled 3 (2 decomposed · 1 needs-design) · 0 refused. */
async function batchSixteenScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const one = (id: string): unknown => ({ subcells: [sub(`${id}-1`, ['src/ent/orgs.ts', 'src/ent/members.ts'])] });
  const two = (id: string): unknown => ({ subcells: [sub(`${id}-1`, ['src/ent/orgs.ts']), sub(`${id}-2`, ['src/ent/members.ts'], [`${id}-1`])] });
  const big = (id: string): DecomposeGoal => ({ ...BIG_GOAL, id, cellId: id, goal: BIG_GOAL.goal.replaceAll('ENT-LEDGER-UNIFY', id) });
  const goals: DecomposeGoal[] = [
    ...['A', 'B', 'C', 'D', 'E', 'F'].map((n) => bsim(n)),
    ...[1, 2, 3, 4].map((n) => ({ ...TINY_GOAL, id: `TINY-${n}`, cellId: `TINY-${n}` })),
    big('SPLIT-1'), big('SPLIT-2'), big('INDIV-1'), big('INDIV-2'),
    { ...DESIGN_GOAL, id: 'DESIGN-1', cellId: 'DESIGN-1' },
    { id: 'DOC-1', goal: 'write the release note' },
  ];
  const w = world({ plans: [], planFor: (user) => { const id = /SPLIT-\d|INDIV-\d/.exec(user)?.[0] ?? 'X'; return id.startsWith('SPLIT') ? two(id) : one(id); },
    pastFailures: { 'SPLIT-1': 4, 'SPLIT-2': 4, 'INDIV-1': 4, 'INDIV-2': 4 }, random: ctx.random });
  try {
    const split = decomposeBatchGoals(goals.map((g) => ({ goal: g.goal, id: g.id, ...(g.cellId ? { cellId: g.cellId } : {}), ...(g.files ? { files: [...g.files] } : {}),
    })), (g, onRouted) => runGoalDecompose(g, w.ports, { root: w.root, onRouted }), (g) => g.id === 'DOC-1');
    const launch = await split.launch;
    const done = await split.done;
    const { batch, spawnLog } = await runSyntheticBatch(launch);
    const summary = fleetBatchCliSummary(goals.length, batch.envelopes, batch.summary, done.handled,
      done.outcomes.filter((o) => o.terminal === 'indivisible').map((o) => o.goal));
    return first(
      same('launched', launch.map((g) => g.id), ['BSIM-A', 'BSIM-B', 'BSIM-C', 'BSIM-D', 'BSIM-E', 'BSIM-F', 'TINY-1', 'TINY-2', 'TINY-3', 'TINY-4', 'INDIV-1', 'INDIV-2', 'DOC-1']),
      same('handled', done.handled.map((e) => [e.id, e.lane, e.state]), [['SPLIT-1', 'decompose:decomposed', 'done'], ['SPLIT-2', 'decompose:decomposed', 'done'], ['DESIGN-1', 'decompose:needs-design', 'refused']]),
      same('no indivisible refusal', done.handled.some((e) => e.lane === 'decompose:indivisible'), false),
      same('spawned by the batch door', [spawnLog.length, batch.envelopes.filter((e) => e.state === 'done').length], [13, 13]),
      same('summary opens with launched K', summary.startsWith('launched 13 of 16 · ') && summary.includes('indivisible → one capsule: INDIV-1, INDIV-2'), true),
    );
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}

const ATOMIC_CELL = 'GOAL-RUBRIC-ATOMIC-MULTI-MODULE';

async function atomicMultiModuleScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const files = ['src/ent/orgs.ts', 'src/worker/dispatch.ts', 'src/util/one-liner.ts'];
  const cases = [
    { id: 'ATOMIC', scope: 'Rename the event field across producer, dispatcher and consumer',
      acceptance: 'Atomic change: The producer, dispatcher and consumer must agree on the event field.\nDone-when: the renamed event reaches the consumer' },
    { id: 'INDEPENDENT', scope: 'Rename an org field, tune dispatch, trim a notice',
      acceptance: 'Done-when: org field renamed; dispatch tuned; notice trimmed' },
  ];
  const goals = cases.map(({ id, scope, acceptance }) => ({
    id, files, goal: `${scope} (${files.join(' ')})\n${acceptance}`,
  }));
  const plan = { subcells: files.map((file, i) => sub(`INDEPENDENT-${i + 1}`, [file])) };
  const w = world({ plans: [plan], pastFailures: { ATOMIC: 4, INDEPENDENT: 4 }, random: ctx.random });
  try {
    const ports = { ...w.ports, fileExists: (path: string) => files.includes(path) || w.ports.fileExists(path) };
    const batch = decomposeBatchGoals(goals, (goal, onRouted) => runGoalDecompose(goal, ports, { root: w.root, onRouted }));
    const [launch, done] = await Promise.all([batch.launch, batch.done]);
    const spawned = await runSyntheticBatch(launch);
    const atomicRubric = scoreGoalRubric({
      document: goals[0]!.goal,
      targetPaths: files,
      pieces: [`Rename the event field end to end\n대상 경로: ${files.join(' ')}`],
    });
    const independentRubric = scoreGoalRubric({
      document: goals[1]!.goal,
      targetPaths: files,
      pieces: files.map((file) => `Update ${file}`),
    });
    return first(
      same('rubric verdicts', [atomicRubric.verdict, atomicRubric.fu, independentRubric.verdict], ['launch', [], 'split']),
      same('one intact CORE enters the launch batch', launch, [goals[0]]),
      same('one parent capsule starts with the original goal', spawned.spawnLog, [goals[0]!.goal]),
      same('parent capsule finishes', spawned.batch.envelopes.map((envelope) => envelope.state), ['done']),
      same('graph terminals', done.outcomes.map((out) => out.terminal), ['launch', 'decomposed']),
      same('recorded invariant', done.outcomes[0]?.size?.atomic_invariant, 'The producer, dispatcher and consumer must agree on the event field.'),
      same('atomic size signals remain observable', done.outcomes[0]?.size?.reasons.some((reason) => reason.startsWith('past_failures')), true),
      same('only independent change asks the planner', w.prompts.length, 1),
      same('atomic route bypasses the planner', done.outcomes[0]?.path, ['size', 'route', 'launch']),
      same('only independent sub-cells are registered', w.registered.map((row) => row.split('<')[0]), ['INDEPENDENT-1', 'INDEPENDENT-2', 'INDEPENDENT-3']),
      same('independent child launches', w.launches, ['INDEPENDENT-1#1', 'INDEPENDENT-2#1', 'INDEPENDENT-3#1']),
    );
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}

export async function registerOffHqScene(ctx: SimWorldScenarioContext): Promise<Outcome> {
  const w = world({ plans: [TWO], pastFailures: { 'ENT-LEDGER-UNIFY': 4 }, random: ctx.random });
  const hq = 'synthetic-hq';
  const facts = resolveFacts({ actors: [], policy: { hosts: { [hq]: { hq: true } } }, hqHost: null });
  const writes: string[] = [];
  let refusals = 0;
  try {
    const { register } = await liveFleetDecomposePorts({
      policy: w.ports.policy, repo: w.root, eln: ['fake-local-eln'],
      ledgerPorts: {
        fence: () => decideFence({ me: 'synthetic-worker', now: 1, local: {}, record: 'unreachable' }),
        hqHosts: () => hqHosts(facts),
        run: async (argv, stdin) => {
          const command = argv[4] ?? '';
          const cell = /^'eln' 'release' 'checklist' 'add' '([^']+)'/.exec(command)?.[1];
          if (argv[0] !== 'ssh' || argv[3] !== hq || !cell || !command.endsWith("'--contract' '-'") ||
              !stdin || JSON.parse(stdin).core[0].proof.ref !== `enterprise/${cell}`) {
            refusals++;
            return { ok: false, out: 'Ledger write refused: HQ holder and generation unknown' };
          }
          writes.push(cell);
          return { ok: true, out: 'Added to HQ ledger' };
        },
      },
    });
    const batch = decomposeBatchGoals([{ goal: BIG_GOAL.goal, id: BIG_GOAL.id, ...(BIG_GOAL.cellId ? { cellId: BIG_GOAL.cellId } : {}), ...(BIG_GOAL.files ? { files: [...BIG_GOAL.files] } : {}) }], (goal, onRouted) =>
      runGoalDecompose(goal, { ...w.ports, register }, { root: w.root, onRouted }));
    const result = await batch.done;
    return first(
      same('register success nodes', result.outcomes.filter((o) => o.path.includes('fan-out')).length, 1),
      same('HQ ledger rows', writes, ['ENT-LEDGER-UNIFY-1', 'ENT-LEDGER-UNIFY-2']),
      same('ledger refusals', refusals, 0),
      same('needs-human outcomes', result.outcomes.filter((o) => o.terminal === 'needs-human').length, 0),
      same('capsule launches', w.launches, ['ENT-LEDGER-UNIFY-1#1', 'ENT-LEDGER-UNIFY-2#1']),
      same('batch state', result.handled.map((e) => e.state), ['done']),
    );
  } finally {
    rmSync(w.root, { recursive: true, force: true });
  }
}

/** The scripted repo, brain and children of BIG_GOAL's split, for a scene that runs the batch command itself. The parent has a contract, so each piece names
 *  the part of it that it carries. */
export const splitWorld = (random: () => number): World => world({ plans: [{ subcells: TWO.subcells.map((s) => ({ ...s, core_id: 'C1', edge_ids: ['E1'] })) }], pastFailures: { 'ENT-LEDGER-UNIFY': 4 }, random });

/** SPLIT-CARRIED-TO-HQ: the real worker ports on a host whose facts name no HQ (828a, 12-22) → the batch result it leaves. */
export async function noHqBatchResult(random: () => number): Promise<{ batch: string; launched: number; boardCalls: number }> {
  const w = world({ plans: [TWO], pastFailures: { 'ENT-LEDGER-UNIFY': 4 }, random });
  let boardCalls = 0;
  try {
    const { register } = await liveFleetDecomposePorts({ policy: w.ports.policy, repo: w.root, eln: ['fake-local-eln'], ledgerPorts: {
      fence: () => decideFence({ me: 'synthetic-worker', now: 1, local: {}, record: 'unreachable' }), hqHosts: () => [],
      run: async () => { boardCalls++; return { ok: true, out: '' }; } } });
    const split = decomposeBatchGoals([{ goal: BIG_GOAL.goal, id: BIG_GOAL.cellId!, cellId: BIG_GOAL.cellId! }], (goal, onRouted) => runGoalDecompose(goal, { ...w.ports, register }, { root: w.root, onRouted }));
    const { handled } = await split.done;
    return { batch: JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: handled }), launched: w.launches.length, boardCalls };
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ATOMIC_CELL, title: 'One cross-module invariant launches as a single CORE while independent changes split', run: atomicMultiModuleScene },
  { id: 'DECOMPOSE-BIG-FIVE', title: 'goal-decompose: a big cell → 5 sub-cells registered under the parent · launched in dependency waves ({1 ∥ 3} → 2 → 4 → 5) · decomposed', run: bigFiveScene },
  { id: 'DECOMPOSE-CYCLE-REPLAN', title: 'goal-decompose: a cyclic plan is rejected with the cycle named · re-planned · the second plan runs', run: cyclicReplanScene },
  { id: 'DECOMPOSE-TINY-UNTOUCHED', title: 'goal-decompose: a tiny cell → launch as is · no brain · no board row · no child', run: tinyUntouchedScene },
  { id: 'DECOMPOSE-NEEDS-DESIGN', title: 'goal-decompose: open questions → a decision card with them · no launch', run: needsDesignScene },
  { id: 'DECOMPOSE-INDIVISIBLE', title: 'goal-decompose: a big cell with no valid split after max_replans → indivisible (launched as one capsule) · no board row · no child · no card', run: indivisibleScene },
  { id: 'DECOMPOSE-REPLAN-WHILE-BETTER', title: 'goal-decompose: plans with 4, 3 and 2 faults go on to a good one past max_replans · the same faults again and again stop there · max_replans 0 never plans again', run: replanWhileBetterScene },
  { id: 'DECOMPOSE-BOARD-UNREGISTERED', title: 'goal-decompose: every board write refused (HQ relay too) → needs a person · no sub-cell launched', run: boardUnregisteredScene },
  { id: 'DECOMPOSE-GRAPH-CHILD-PR', title: 'goal-decompose: graph-engine children ending «graph pr-opened · … · pr <url>» count as done on the first try (one launch each · no duplicate PR · parent decomposed) · a gate-failed graph child still blocks', run: graphChildPrScene },
  { id: 'DECOMPOSE-SUBCELL-FAILS-TWICE', title: 'goal-decompose: a sub-cell fails twice → dependants never start · parent blocked with the autopsy', run: subcellFailsTwiceScene },
  { id: 'DECOMPOSE-NEW-FILE-GOAL-LAUNCHES', title: 'fleet batch: a one-line goal listing two new files in a new dir → launch as is · no brain', run: newFileGoalScene },
  { id: 'DECOMPOSE-SMALL-SKIPS', title: 'fleet batch: a goal listing ≤ as_is_max_listed_files files skips decompose even with past failures', run: smallSkipsDecomposeScene },
  { id: 'DECOMPOSE-BIG-NEW-FILES-SPLIT', title: 'fleet batch: a big goal listing new files splits · verify accepts the listed new files', run: bigNewFilesSplitScene },
  { id: 'DECOMPOSE-BATCH-SIXTEEN', title: 'fleet batch: 16 mixed goals → launched 13 of 16 (indivisible as one capsule) · 2 decomposed · 1 needs-design · 0 refused for size', run: batchSixteenScene },
];
