// GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF (0.4.17 P1 · Claude OP 12-15 02:3x landing audit).
// 12-15 02:2x: five r1-returned PRs (45814 · 45857 · 45910 · 45959 · 45934) sat with no repair owner on their land card — fleet /
// capsule / OP branches whose author was gone — and the day's core repairs were Claude OP hands by hand.
// The scene drives the REAL waiver graph (runReviewWaiver ⊕ the shipped waiver ⊕ triage ⊕ owner policies ⊕ the owner nodes ⊕ the
// live owner ports over an isolated state root: the real receipt ledger door ⊕ PR card projection ⊕ lease ledger reader). Only the
// board status, the fleet batch spawn and the gh close are fakes (they record what they were asked).
//   C1 / U1  tick 1 (gate cell yellow): a fleet-branch PR with an r1 core FAIL and no live author → the same tick writes its core-only
//            r2 goal ({goal, pr, cell, files} · the two blocking findings, not the delegated third · the generated file read by the
//            batch door's own parseGoalsText, then its contract and test-file lints) and the PR card shows
//            repair {requested · FLEET-BATCH · batch id} · no spawn while FLEET-BATCH-PR-REPAIR-NO-COMMIT is open.
//            tick 2 (gate cell green): the requested PR is launched through the fleet batch door once (card «launching» written before
//            the spawn) · card {launched · FLEET-BATCH#pid}.
//            tick 3: the launched PR is not launched again.
//   E1       a hand-branch PR (its author's hand) · a capsule PR whose repair cell has a live lease · an OP PR inside its grace → no
//            owner, no goal · a PR whose named cell is already green → closed with a reason (card closed) · an edge-only FAIL →
//            delegated, never a repair goal.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { loadReviewTriagePolicy } from '../../../land-graph/review-finding-triage.js';
import { loadReviewWaiverPolicy, runReviewWaiver, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import { headPushTimes, liveRepairOwnerPorts } from '../../../land-graph/review-reject-owner-live.js';
import { loadRepairOwnerPolicy } from '../../../land-graph/review-reject-owner.js';
import { appendReceiptRow, readReceiptPrCard } from '../../../kit/receipt/index.js';
import { contractFromGoal } from '../../../kit/goal-contract/index.js';
import { testFileGap } from '../../../kit/goal-contract/test-file-gap.js';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import type { SimWorldScenario } from '../types.js';
import { SAMPLES_1212 } from './review-fail-auto-classify.js';
import { EDGE_ONLY } from './review-triage-default-not-edge.js';

/** #45845's three findings of 12-12 (verbatim): the triage blocks the first two (core) and delegates the third (an unused field). */
const CORE = SAMPLES_1212.find(s => s.pr === 45845)!.findings;
const GATE = 'FLEET-BATCH-PR-REPAIR-NO-COMMIT';

export interface SimPr { readonly info: PrInfo; readonly findings: readonly string[]; readonly failAgoMin: number }
export const simPr = (number: number, headRef: string, title: string, findings: readonly string[], failAgoMin = 120, files = ['src/sim/feature.ts', 'src/sim/feature.test.ts']): SimPr => ({
  info: { number, head: String(number).padEnd(40, 'a'), base: 'main', draft: false, state: 'OPEN', title, author: 'sim-author', files, headRef, mergeableNow: true }, findings, failAgoMin });

export const PRS = {
  fleet: simPr(46601, 'fleet/implement-sim-open-cell', 'fix(sim): open cell work (SIM-OPEN-CELL)', CORE, 120, ['src/sim/feature.ts']),
  hand: simPr(46602, 'hand-09/sim-hand-work', '[HAND-09] SIM-HAND-CELL — hand work', CORE),
  leased: simPr(46603, 'capsule/5f1e2d3c-sim', 'fix(sim): capsule work (SIM-LEASED-CELL)', CORE),
  capsule: simPr(46608, 'capsule/abcd1234-unleased', 'fix(sim): unleased capsule (SIM-CAPSULE-CELL)', CORE),
  edgeOnly: simPr(46604, 'fleet/implement-sim-edge', 'fix(sim): edge-only verdict (SIM-EDGE-CELL)', EDGE_ONLY.findings),
  landed: simPr(46605, 'self-impl/sim-done-cell-r1', '[OP] SIM-DONE-CELL — work that landed elsewhere', CORE),
  opGrace: simPr(46606, 'OP/sim-fresh-fail', '[OP] SIM-FRESH-CELL — the OP hand is still on it', CORE, 10),
  /** REVIEW-REJECT-OWNER-IDEMPOTENT C2: an OP PR past its FAIL grace whose author keeps committing (the #46625 shape) */
  opPushing: simPr(46607, 'OP/sim-supervisor-at-work', '[OP] SIM-PUSHING-CELL — the supervisor is still pushing', CORE, 120),
} as const;

const BOARD: Record<string, string> = { 'SIM-CAPSULE-CELL': 'yellow', 'SIM-PUSHING-CELL': 'yellow', 'SIM-OPEN-CELL': 'yellow', 'SIM-HAND-CELL': 'yellow', 'SIM-LEASED-CELL': 'yellow', 'SIM-EDGE-CELL': 'yellow', 'SIM-DONE-CELL': 'green', 'SIM-FRESH-CELL': 'yellow' };

/** One goal of a written goals file as the fleet batch door reads it · `parse` = the parser's error (row null). */
export interface GoalRead { readonly row: ReturnType<typeof parseGoalsText>[number] | null; readonly lint: string | null; readonly parse: string | null }

export interface OwnerWorld {
  readonly root: string;
  readonly launches: { goalsFile: string; argv: readonly string[] }[];
  readonly closes: { pr: number; comment: string }[];
  tick(gate: 'yellow' | 'green'): Promise<Awaited<ReturnType<typeof runReviewWaiver>>>;
  card(n: number): ReturnType<typeof readReceiptPrCard>;
  /** The goals files written for PR n, read the way the fleet batch door reads them (parseGoalsText → its lints) · `parse` = its error. */
  goals(n: number): GoalRead[];
}

/** One isolated land state root · the waiver graph run tick by tick over the six PRs (a closed PR leaves the open list). */
/** World options: `ownDiffId` = the identity door (default: a 40-hex odi) · `pushedAgoMin` = minutes since each PR's head commit. */
export interface OwnerWorldOptions { readonly onlyPr?: number;
  /** The open PRs instead of `PRS` · `landsAfterPlan` = PRs that merge after the owner plan read them and before it launches. */
  readonly prs?: readonly SimPr[]; readonly landsAfterPlan?: readonly number[];
  /** No policy port: the owner nodes load the shipped policy with this world's operating values, as the live run does. */
  readonly shippedPolicy?: boolean;
  readonly notice?: (to: string, text: string, correlationId: string) => void;
  readonly failFirstSpawn?: boolean; readonly activityReads?: number[][]; readonly ownDiffId?: (head: string) => string | null; readonly pushedAgoMin?: Readonly<Record<number, number>> }

export function ownerWorld(root: string, o: OwnerWorldOptions = {}): OwnerWorld {
  mkdirSync(join(root, 'review-results'), { recursive: true });
  mkdirSync(join(root, 'nexus'), { recursive: true });
  // a live writer on #46603's repair cell (a hand pulled LAND-REPAIR-46603 a minute ago)
  writeFileSync(join(root, 'nexus', 'cell-writer-leases.jsonl'), `${JSON.stringify({ cell: 'LAND-REPAIR-46603', version: '0.4.17', seat: 'HAND-12', worktree: '/sim/HAND-12', head: 'unknown',
    startedAt: new Date(Date.now() - 60_000).toISOString(), endedAt: null, lastReceiptAt: null, lastReceipt: null })}\n`);
  let now = new Date('2026-12-15T03:00:00Z');
  const hold = loadReviewHoldPolicy(); const policy = loadReviewWaiverPolicy();
  const all = o.prs ?? Object.values(PRS).filter(p => o.onlyPr === undefined ? p.info.number !== PRS.capsule.info.number : p.info.number === o.onlyPr);
  const byPr = new Map(all.map(p => [p.info.number, p]));
  const failAt = (n: number) => new Date(now.getTime() - byPr.get(n)!.failAgoMin * 60_000).toISOString();
  const closed = new Set<number>(); const merged = new Set<number>();
  const launches: OwnerWorld['launches'] = []; const closes: OwnerWorld['closes'] = [];
  let gate: 'yellow' | 'green' = 'yellow';
  const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => now, resolveVersion: () => ({ released: '0.4.16', dev: '0.4.17' }) as never });
  const live = liveRepairOwnerPorts({ stateRoot: root, repoCwd: root, slug: null, ownDiffId: o.ownDiffId ?? (head => head.split('').reverse().join('')) });
  const open = () => all.filter(p => !closed.has(p.info.number) && !merged.has(p.info.number)).map(p => p.info);
  const ports: ReviewWaiverPorts = {
    now: () => now, stateRoot: root, listPrs: async () => open(),
    admission: p => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
      pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, reviews: [{ head: p.head, verdict: 'FAIL', reviewer: 'terra', at: failAt(p.number),
        must: byPr.get(p.number)!.findings.length, proof: { findings: byPr.get(p.number)!.findings.map(text => ({ text, class: 'core' as const })) } }],
      waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'different' }) }, hold),
    pregate: p => ({ status: 'GREEN', head: p.head, carried: false }),
    review: n => ({ securityFindings: [], mustFix: [...byPr.get(n)!.findings], reviewer: 'terra', failAt: failAt(n) }),
    securityPathContact: () => false,
    comments: async () => [], comment: async () => true,
    prState: async n => (closed.has(n) ? 'CLOSED' : 'OPEN'), prNow: async n => { const info = closed.has(n) ? null : byPr.get(n)?.info ?? null; return info && merged.has(n) ? { ...info, state: 'MERGED' as const } : info; }, prUrl: () => null,
    diffStats: () => '2 files changed, 40 insertions(+), 4 deletions(-)',
    ledger, cardMessage: () => null, cardStatus: () => {}, crownIds: () => [],
    sendBack: async () => ({ mailed: false, commented: false }), digest: async () => true,
    reviewHoldPolicy: () => hold, callLLM: null, reviewTriagePolicy: () => loadReviewTriagePolicy(),
    repairOwner: {
      ...live,
      ...(o.notice ? { notice: o.notice } : {}),
      // REPAIR-GATE-OPEN (12-15): the shipped policy has no gate · the scene keeps proving the gated path on a gated copy
      ...(o.shippedPolicy ? {} : { policy: () => { const p = loadRepairOwnerPolicy(); return { ...p, launch: { ...p.launch, gateCell: GATE } }; } }),
      cellStatus: id => {
        if (id !== GATE) return BOARD[id] ?? null;
        for (const n of o.landsAfterPlan ?? []) merged.add(n); // the plan asks for the gate first
        return gate;
      },
      // the live door opens <dir>/batch.log before the spawn — the sim does the same (a launched request is known by it)
      launch: (argv, goalsFile, logFile) => {
        launches.push({ goalsFile, argv });
        writeFileSync(logFile, '', { flag: 'a' });
        if (o.failFirstSpawn && launches.length === 1) return { ok: false, detail: 'spawn failed (no pid)' };
        if (o.failFirstSpawn) writeFileSync(logFile, 'batch started', { flag: 'a' });
        return { ok: true, pid: 4242 + launches.length };
      },
      pushedAt: prs => {
        o.activityReads?.push(prs.map(pr => pr.number).sort());
        return headPushTimes(prs, all.flatMap(({ info }) => {
          const m = o.pushedAgoMin?.[info.number];
          return m === undefined ? [] : [{ activity_type: 'push', after: info.head, ref: `refs/heads/${info.headRef}`,
            timestamp: new Date(now.getTime() - m * 60_000).toISOString() }];
        }));
      },
      close: async (n, comment) => { closes.push({ pr: n, comment }); closed.add(n); return true; },
    },
  };
  const ledgerPath = join(root, 'land-graph', 'receipts.jsonl');
  return {
    root, launches, closes,
    async tick(g) {
      if (o.failFirstSpawn && launches.length === 1) now = new Date(+now + loadRepairOwnerPolicy().relaunch.refusedAfterMin * 60_000);
      gate = g; return runReviewWaiver(ports, policy, { root: join(root, 'graph-state') });
    },
    card: n => readReceiptPrCard(ledgerPath, n),
    goals(n) {
      const dir = join(root, loadRepairOwnerPolicy().launch.dir);
      if (!existsSync(dir)) return [];
      return readdirSync(dir).filter(b => b.startsWith(`rro-${n}-`)).flatMap((b): GoalRead[] => {
        // #46593 r1 core: the batch door's own parser over the generated file (src/cli/fleet-cli.ts `eln fleet batch --goals-file`)
        let rows: ReturnType<typeof parseGoalsText>;
        try { rows = parseGoalsText(readFileSync(join(dir, b, 'goals.json'), 'utf8')); } catch (e) { return [{ row: null, lint: null, parse: String(e).slice(0, 200) }]; }
        if (!rows.length) return [{ row: null, lint: null, parse: 'parseGoalsText returned no goal' }];
        return rows.map((row): GoalRead => {
          const c = contractFromGoal(row);
          return { row, lint: 'error' in c ? c.error : testFileGap(row.goal, row.files ?? []), parse: null };
        });
      });
    },
  };
}

export async function ownerScene(root: string) {
  const w = ownerWorld(root, { pushedAgoMin: { [PRS.opPushing.info.number]: 10 } });
  const n = (k: keyof typeof PRS) => PRS[k].info.number;
  const repairOf = (k: keyof typeof PRS) => { const r = w.card(n(k))?.repair; return r ? { s: r.s, owner: r.owner ?? null, batch: (r.batch ?? '').replace(/-\d{14}$/u, '-<stamp>') } : null; };
  const t1 = await w.tick('yellow');
  const g1 = w.goals(n('fleet'));
  const tick1 = {
    status: t1.status, fleetCard: repairOf('fleet'), fleetGoals: g1.length,
    fleetGoalShape: g1.map(g => ({ parse: g.parse, id: g.row?.id ?? null, pr: g.row?.pr ?? null, cell: g.row?.cellId ?? null, files: g.row?.files ?? null, indivisible: g.row?.indivisible ?? null,
      lint: g.lint, r2: (g.row?.goal ?? '').startsWith(`[r2 · core only] Repair PR #${n('fleet')} `), branch: (g.row?.goal ?? '').includes(`own branch \`${PRS.fleet.info.headRef}\``),
      findingsInGoal: CORE.map(f => (g.row?.goal ?? '').includes(f.slice(0, 40))) })),
    launches: w.launches.length,
    handCard: repairOf('hand'), handGoals: w.goals(n('hand')).length,
    leasedCard: repairOf('leased'), leasedGoals: w.goals(n('leased')).length,
    opGraceCard: repairOf('opGrace'), opGraceGoals: w.goals(n('opGrace')).length,
    edgeWaived: t1.waived.map(x => x.pr).includes(n('edgeOnly')), edgeCard: repairOf('edgeOnly'), edgeGoals: w.goals(n('edgeOnly')).length,
    landedClosed: w.closes.map(c => c.pr), landedReason: w.closes[0]?.comment.includes('SIM-DONE-CELL') ?? false, landedCard: repairOf('landed')?.s ?? null,
    owners: Object.fromEntries((t1.owners ?? []).map(o => [o.pr, o.kind])),
  };
  const t2 = await w.tick('green');
  const tick2 = {
    status: t2.status, launches: w.launches.map(l => ({ goals: l.goalsFile.includes(`rro-${n('fleet')}-`), argv: l.argv.join(' ') })), fleetCard: repairOf('fleet'),
    handCard: repairOf('hand'), leasedCard: repairOf('leased'), closes: w.closes.length,
  };
  await w.tick('green');
  const tick3 = { launches: w.launches.length, fleetCard: repairOf('fleet')?.s ?? null };
  return { observed: { tick1, tick2, tick3 }, expected: {
    tick1: {
      status: 'done', fleetCard: { s: 'requested', owner: 'FLEET-BATCH', batch: `rro-${n('fleet')}-${PRS.fleet.info.head.slice(0, 8)}-<stamp>` }, fleetGoals: 1,
      fleetGoalShape: [{ parse: null, id: `LAND-REPAIR-${n('fleet')}`, pr: n('fleet'), cell: `LAND-REPAIR-${n('fleet')}`, files: ['src/sim/feature.ts', 'src/sim/feature.test.ts'], indivisible: true,
        lint: null, r2: true, branch: true, findingsInGoal: [true, true, false] }],
      launches: 0,
      handCard: null, handGoals: 0, leasedCard: null, leasedGoals: 0, opGraceCard: null, opGraceGoals: 0,
      edgeWaived: true, edgeCard: null, edgeGoals: 0,
      landedClosed: [n('landed')], landedReason: true, landedCard: 'closed',
      owners: { [n('fleet')]: 'assign', [n('hand')]: 'alive', [n('leased')]: 'alive', [n('landed')]: 'landed', [n('opGrace')]: 'alive', [n('opPushing')]: 'alive' },
    },
    tick2: {
      status: 'done', launches: [{ goals: true, argv: 'fleet batch --json --no-decompose' }], fleetCard: { s: 'launched', owner: 'FLEET-BATCH#4243', batch: `rro-${n('fleet')}-${PRS.fleet.info.head.slice(0, 8)}-<stamp>` },
      handCard: null, leasedCard: null, closes: 1,
    },
    tick3: { launches: 1, fleetCard: 'launched' },
  } };
}

/** The capsule branch has no writer lease; exercise the live ledger and waiver graph in isolation. */
export async function capsuleScene(root: string) {
  const n = PRS.capsule.info.number;
  const w = ownerWorld(root, { onlyPr: n });
  const first = await w.tick('yellow');
  const card = w.card(n)?.repair;
  const goals = w.goals(n);
  const requested = { status: first.status, ownerKind: first.owners?.find(o => o.pr === n)?.kind,
    state: card?.s, owner: card?.owner, batch: (card?.batch ?? '').replace(/-\d{14}$/u, '-<stamp>'),
    goals: goals.length, parse: goals[0]?.parse, lint: goals[0]?.lint, pr: goals[0]?.row?.pr,
    cell: goals[0]?.row?.cellId, branch: goals[0]?.row?.goal.includes(`own branch \`${PRS.capsule.info.headRef}\``), launches: w.launches.length };
  await w.tick('green');
  const launchedCard = w.card(n)?.repair;
  const launched = { state: launchedCard?.s, owner: launchedCard?.owner, batch: launchedCard?.batch === card?.batch, launches: w.launches.length };
  await w.tick('green');
  return { observed: { capsuleRequested: requested, capsuleLaunched: launched, capsuleAgain: { launches: w.launches.length } }, expected: {
    capsuleRequested: { status: 'done', ownerKind: 'assign', state: 'requested', owner: 'FLEET-BATCH', batch: `rro-${n}-${PRS.capsule.info.head.slice(0, 8)}-<stamp>`, goals: 1, parse: null, lint: null, pr: n, cell: `LAND-REPAIR-${n}`, branch: true, launches: 0 },
    capsuleLaunched: { state: 'launched', owner: 'FLEET-BATCH#4243', batch: true, launches: 1 }, capsuleAgain: { launches: 1 },
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF',
  title: 'An r1 core-returned PR with no live author gets a fleet batch repair owner on its card in one tick · live authors, edge-only verdicts and landed cells are never assigned',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `review-reject-owner-s${ctx.seed}-`));
    try {
      const first = await ownerScene(root);
      const idem = await idempotencyScene(join(root, 'idempotent'));
      const capsule = await capsuleScene(join(root, 'capsule'));
      const observed = { ...first.observed, ...idem.observed, ...capsule.observed } as Record<string, unknown>;
      const expected = { ...first.expected, ...idem.expected, ...capsule.expected } as Record<string, unknown>;
      ctx.recorder.event('review.reject-owner', { observed });
      const wrong = Object.keys(expected).flatMap(t => Object.keys(expected[t] as Record<string, unknown>).filter(k =>
        JSON.stringify((observed[t] as Record<string, unknown>)[k]) !== JSON.stringify((expected[t] as Record<string, unknown>)[k])).map(k => `${t}.${k}`));
      if (wrong.length) {
        const pick = (path: string, from: Record<string, Record<string, unknown>>) => { const [t, k] = path.split('.') as [string, string]; return JSON.stringify(from[t]?.[k]); };
        return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(p => `${p}=${pick(p, observed as never)} (want ${pick(p, expected as never)})`).join(' · ').slice(0, 1500) };
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];

// ── REVIEW-REJECT-OWNER-IDEMPOTENT (0.4.16 P1 · 12-15 13:49~19:5x: 200 rro dirs · #46257 ×37 · #46177 ×36 · #46602 ×17 on unchanged heads ·
// the worker-unify supervisor's own #46625 ×15). Root: the identity door's key is no 40-hex odi (lines-equal policy) and `??` never fell
// back → every card write failed → each tick saw «no owner» and wrote a new request. The request is now the dir on disk (one per PR
// head · later duplicates fold into the oldest · batch.log = launched once) and the card falls back to the head's own receipt odi.
//   A  C1/U1  the 12-15 door + a receipt row of the head: 20 shut ticks → one dir · card requested · gate opens → launched once · 3 more
//            ticks → still once.
//   B  C1/E1  cards unwritable + two duplicate dirs of 13:49/13:59: 20 shut ticks → no new dir · gate opens with the card still
//            unwritable → no launch · the card writable again → launched once, from the oldest dir · 2 more ticks → still once.
//   C  E1     an old duplicate that was launched (batch.log) and no card row → never launched again.
//   C2        an OP PR past its grace whose head commit is 10 min old → no request in every world.
const NO_ODI = 'f'.repeat(64);
const dirsOf = (root: string, pr: number): string[] => {
  const dir = join(root, loadRepairOwnerPolicy().launch.dir);
  return existsSync(dir) ? readdirSync(dir).filter(b => b.startsWith(`rro-${pr}-`)).sort() : [];
};
const seed = (root: string, pr: number, stamp: string, launched = false): string => {
  const b = `rro-${pr}-${PRS.fleet.info.head.slice(0, 8)}-${stamp}`;
  const dir = join(root, loadRepairOwnerPolicy().launch.dir, b);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'goals.json'), '[]\n');
  if (launched) writeFileSync(join(dir, 'batch.log'), '');
  return b;
};

export async function idempotencyScene(root: string) {
  const fleet = PRS.fleet.info.number; const pushing = PRS.opPushing.info.number;
  const at = { [pushing]: 10 };
  // A — the odi fallback: the door answers a non-odi key, the head's pregate receipt row carries the odi
  const a = join(root, 'a'); mkdirSync(join(a, 'land-graph'), { recursive: true });
  appendReceiptRow(join(a, 'land-graph', 'receipts.jsonl'), { kind: 'pregate', goal: null, pr: fleet, odi: 'a1'.repeat(20), head: PRS.fleet.info.head, status: 'GREEN', at: '2026-12-15T01:00:00Z' });
  const wa = ownerWorld(a, { ownDiffId: () => NO_ODI, pushedAgoMin: at });
  for (let i = 0; i < 20; i++) await wa.tick('yellow');
  const aShut = { dirs: dirsOf(a, fleet).length, card: wa.card(fleet)?.repair?.s ?? null, launches: wa.launches.length, pushingDirs: dirsOf(a, pushing).length };
  for (let i = 0; i < 4; i++) await wa.tick('green');
  const aOpen = { launches: wa.launches.length, card: wa.card(fleet)?.repair?.s ?? null, dirs: dirsOf(a, fleet).length };
  // B — cards unwritable (no receipt row · non-odi door) and two duplicates the 12-15 ticks left behind
  const b = join(root, 'b');
  const oldest = seed(b, fleet, '20261215044900'); seed(b, fleet, '20261215045900');
  let door: (h: string) => string | null = () => NO_ODI;
  const wb = ownerWorld(b, { ownDiffId: h => door(h), pushedAgoMin: at });
  for (let i = 0; i < 20; i++) await wb.tick('yellow');
  const bShut = { dirs: dirsOf(b, fleet).length, launches: wb.launches.length };
  await wb.tick('green');
  const bUnwritable = { launches: wb.launches.length };
  door = h => h.split('').reverse().join('');
  for (let i = 0; i < 3; i++) await wb.tick('green');
  const bOpen = { launches: wb.launches.length, fromOldest: wb.launches.every(l => l.goalsFile.includes(oldest)), dirs: dirsOf(b, fleet).length, pushingDirs: dirsOf(b, pushing).length };
  // C — an old duplicate already launched before the fix (batch.log · no card row)
  const c = join(root, 'c'); seed(c, fleet, '20261215044900', true); seed(c, fleet, '20261215045900');
  const wc = ownerWorld(c, { pushedAgoMin: at });
  for (let i = 0; i < 3; i++) await wc.tick('green');
  const cOpen = { launches: wc.launches.length, dirs: dirsOf(c, fleet).length };
  // C1/U1: the live log exists before spawn, and the same ledger and request survive all three ticks.
  const activityReads: number[][] = [];
  const wd = ownerWorld(join(root, 'retry'), { pushedAgoMin: at, failFirstSpawn: true, activityReads });
  const ticks = [];
  for (const gate of ['green', 'green', 'green'] as const) {
    await wd.tick(gate);
    ticks.push([wd.card(fleet)?.repair?.s, wd.launches.length]);
  }
  return {
    observed: { aShut, aOpen, bShut, bUnwritable, bOpen, cOpen, retry: { ticks, activityReads, dirs: dirsOf(wd.root, fleet).length } },
    expected: {
      aShut: { dirs: 1, card: 'requested', launches: 0, pushingDirs: 0 }, aOpen: { launches: 1, card: 'launched', dirs: 1 },
      bShut: { dirs: 2, launches: 0 }, bUnwritable: { launches: 0 }, bOpen: { launches: 1, fromOldest: true, dirs: 2, pushingDirs: 0 },
      cOpen: { launches: 0, dirs: 2 },
      retry: { activityReads: Array(3).fill([PRS.opGrace.info.number, pushing]), ticks: [['launch-failed', 1], ['relaunched', 2], ['relaunched', 2]], dirs: 2 },
    },
  };
}
