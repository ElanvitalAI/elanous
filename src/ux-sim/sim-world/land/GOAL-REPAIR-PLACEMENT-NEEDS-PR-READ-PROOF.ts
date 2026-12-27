// GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF (0.4.17 P0 · Claude OP 12-16 03:2x).
// 12-16 00:17–00:29 KST: after the review-reject repair gate opened, twelve launches did nothing — six were placed on a spot host and
// refused «child-harness spawn: repair target #N: the PR could not be read» (a spot host has no GitHub access by design), four ended
// «repair: stranded <branch> <sha> — not on <PR branch> … (run: terminal gate-failed)» on msb1 — while 51 PRs sat review-held.
// The scene drives the REAL path: the batch door (runFleetBatch ⊕ batchRemoteRoom over guardian world facts ⊕ the CLI's own
// batchNeedsPrAccess) and the REAL review-waiver graph's owner nodes (runReviewWaiver ⊕ shipped policies ⊕ the live owner ports over an
// isolated state root: receipt ledger door ⊕ request dirs ⊕ batch.log). Fakes only at the boundary: the remote host (its GitHub door ⊕
// its capsule's git — the stranded line itself comes from the real repairPushBack/endAfterRepair), the board status, gh close.
//   C1 / U1  two repair goals · one ledger hand host that can read PRs (hand-gh) and a roomier preemptible spot host (spot-x): the batch
//            puts both on hand-gh and names the spot skip · without the PR-access rule the same world picks spot-x and reproduces the
//            12-16 refusal · a batch with no repair goal still uses spot-x.
//   E1       hand-gh quarantined: the owner's launches wait («waiting for room» names both hosts) · one `waiting` card row per PR · no
//            relaunch inside relaunch.refused_after_min · after it (room back) relaunched on hand-gh · a PR whose two earlier heads were
//            only refused is launched at its new head (not «exhausted» at max_rounds 2).
//            A head refused relaunch.max_refusals times is handed on once (one `handed` row ⊕ one notice) — never relaunched forever.
//   C2 / U1  a stranded fix commit → one `stranded` row {host · branch · commit · gate} and a retry whose goal names the commit and that
//            runs on the host holding it (two capable hosts: the retry stays on hand-gh2 though hand-gh now ranks first · the capsule
//            finds the commit there) · stranded again → one `handed` row ⊕ one notice to the supervisor · then nothing more.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { contractFromGoal } from '../../../kit/goal-contract/index.js';
import { appendReceiptRow, readReceiptPrCard, readReceiptRows } from '../../../kit/receipt/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { loadReviewTriagePolicy } from '../../../land-graph/review-finding-triage.js';
import { liveRepairOwnerPorts } from '../../../land-graph/review-reject-owner-live.js';
import { loadRepairOwnerPolicy, repairGoalRow } from '../../../land-graph/review-reject-owner.js';
import { loadReviewWaiverPolicy, runReviewWaiver, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { ChildHarnessContinueResult } from '../../../worker/child-harness-continue.js';
import { endAfterRepair, repairPushBack, repairTargetOf, type RepairTarget } from '../../../worker/capsule-repair-target.js';
import { batchNeedsPrAccess, batchPreferHost, batchRemoteRoom } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchCellDoor, type BatchFleet, type BatchGoal, type BatchRemoteDispatch, type BatchRemoteRoom, type BatchResult } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';
import { SAMPLES_1212 } from '../supervisors/review-fail-auto-classify.js';

/** #45845's findings of 12-12 (verbatim): the triage blocks the first two (core). */
const CORE = SAMPLES_1212.find(s => s.pr === 45845)!.findings;
const HQ = 'hq-studio';
const T0 = Date.parse('2026-12-16T00:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000);

const prInfo = (number: number, headRef: string, cell: string, head = String(number).padEnd(40, 'a')): PrInfo => ({
  number, head, base: 'main', draft: false, state: 'OPEN', mergeableNow: true, title: `fix(sim): repair placement (${cell})`, author: 'sim-author',
  files: [`src/sim/${cell.toLowerCase()}.ts`, `src/sim/${cell.toLowerCase()}.test.ts`], headRef });

export const PRS = {
  a: prInfo(47101, 'fleet/sim-place-a', 'SIM-PLACE-A'),
  b: prInfo(47102, 'fleet/sim-place-b', 'SIM-PLACE-B'),
  /** two earlier heads whose launches were only refused (seeded) — its new head still gets a repair */
  c: prInfo(47103, 'capsule/sim-place-c', 'SIM-PLACE-C'),
  /** refused relaunch.max_refusals − 1 times already (seeded) — one more refusal hands it on instead of relaunching forever */
  d: prInfo(47104, 'fleet/sim-place-d', 'SIM-PLACE-D'),
} as const;
const C_OLD = ['47103'.padEnd(40, 'b'), '47103'.padEnd(40, 'c')];

interface HostRow { readonly host: string; readonly ncpu: number; readonly load1: number; readonly memAvailGb: number; readonly preemptible: boolean }
/** U1's world: a hand host that can read PRs and a roomier preemptible (spot) one. */
const U1_HOSTS: readonly HostRow[] = [
  { host: 'hand-gh', ncpu: 8, load1: 1, memAvailGb: 32, preemptible: false },
  { host: 'spot-x', ncpu: 16, load1: 0, memAvailGb: 64, preemptible: true },
];

/** The guardian's world rows (world-actor meta · the `preemptible` fact) → resource facts. */
function worldFacts(root: string, now: Date, hosts: readonly HostRow[]) {
  const ledgerPath = join(root, 'world.jsonl');
  recordWorldEvents(hosts.map(h => ({
    event: 'world-actor', at: now.toISOString(), by: 'loop:guardian',
    actor: { id: `host:${h.host}`, kind: 'host', mode: 'owner', registered: true, host: h.host, owner: 'RES',
      meta: { roles: ['hand'], health: 'healthy', ncpu: h.ncpu, load1: h.load1, memAvailGb: h.memAvailGb, preemptible: h.preemptible, factsAt: now.toISOString() } },
  })), ledgerPath);
  return resourceFacts({ ledgerPath, policyFile: join(root, 'world-policy.json'), now });
}

/** The remote hosts: a host's GitHub door (none on a preemptible host) and its capsule's end — boundary fakes. */
function remoteHosts(stranded: Map<number, number>) {
  const runs: string[] = [];
  /** fix commits each host's checkout holds (a stranded capsule's local branch) · what a retry found there */
  const commitsOn = new Map<string, Set<string>>();
  const cherry: { host: string; found: boolean }[] = [];
  let fixes = 0;
  const strandedEnd = (host: string, t: RepairTarget, goalId: string): ChildHarnessContinueResult => {
    const fix = `f${String(++fixes).padStart(2, '0')}`.padEnd(40, 'e');
    commitsOn.set(host, new Set([...(commitsOn.get(host) ?? []), fix]));
    const branch = `self-impl/this-capsule-repairs-open-pr-${t.pr}-r${fixes}`;
    // the capsule's checkout holds a fix commit above the PR head · the remote PR branch never moved · the run's gate failed
    const git = (_cwd: string, args: readonly string[]): string => {
      const a = args.join(' ');
      if (a === 'rev-parse HEAD') return `${fix}\n`;
      if (a === 'status --porcelain') return '';
      if (a === 'rev-parse --abbrev-ref HEAD') return `${branch}\n`;
      if (a.startsWith('ls-remote ')) return `${t.head}\trefs/heads/${t.branch}\n`;
      if (a === `merge-base --is-ancestor ${t.head} ${fix}`) return '';
      if (a.startsWith('fetch ')) return '';
      throw new Error(`git ${a}: not an ancestor`);
    };
    const r = repairPushBack({ target: t, checkouts: ['/sim/capsule'], remote: 'origin', repo: '/sim/repo', push: false, ops: { git } });
    return endAfterRepair({ state: 'blocked', turns: 1, sessionId: null, reply: '', reason: 'terminal gate-failed (failed)' }, t, r, goalId);
  };
  const dispatch: BatchRemoteDispatch = {
    leaseMs: 1,
    async ready() { return true; },
    async run(host, goal) {
      const pr = goal.pr;
      runs.push(`${host}#${pr ?? goal.id}`);
      const env = (state: 'done' | 'failed' | 'refused', summary: string) => ({ state: 'finished' as const,
        envelope: { id: goal.id!, goal: goal.goal, lane: '', workerId: state === 'refused' ? null : `capsule:${pr ?? goal.id}`, state, summary, left: [] } });
      if (pr === undefined) return env('done', `built ${goal.id} · CHILD_RESULT ${goal.id} pr=none`);
      // a retry names the stranded commit — does this host's checkout hold it?
      // (the stranded line carries the commit's 12-hex short sha — `git cherry-pick <short>` resolves it in that checkout)
      const named = /`git cherry-pick ([0-9a-f]{7,40})`/u.exec(goal.goal)?.[1];
      if (named) cherry.push({ host, found: [...(commitsOn.get(host) ?? [])].some(c => c.startsWith(named)) });
      const info = Object.values(PRS).find(p => p.number === pr) ?? prInfo(pr, `fleet/sim-${pr}`, `SIM-${pr}`);
      // capsule-repair-target.ts: the spawn reads the PR through the host's gh — a preemptible host has no GitHub login (null)
      const t = repairTargetOf(pr, host.startsWith('spot-') ? null : { branch: info.headRef!, head: info.head, state: 'OPEN', crossRepository: false });
      if ('refused' in t) return env('refused', `child-harness spawn: ${t.refused}`);
      const left = stranded.get(pr) ?? 0;
      if (left > 0) {
        stranded.set(pr, left - 1);
        return env('failed', `incomplete blocked · ${strandedEnd(host, t.target, goal.id!).reason} · turns 1`);
      }
      return env('done', `repair pushed to ${t.target.branch}: ${t.target.head.slice(0, 12)} → ${'d'.repeat(12)} · CHILD_RESULT ${goal.id} pr=${pr} head=${'d'.repeat(12)}`);
    },
  };
  return { runs, cherry, dispatch };
}

const never: BatchFleet = {
  async spawn() { throw new Error('the HQ spawned a repair capsule locally'); },
  async collect() { throw new Error('unexpected local collect'); },
  async stop() { throw new Error('unexpected local stop'); },
};
const door: BatchCellDoor = { claim: () => ({ ok: true }), bind: () => {}, release: () => {} };

/** The fleet batch door as `eln fleet batch --goals-file` runs it on the HQ (prod · refuse local on HQ · measured remote room). */
function batchDoor(root: string, clock: () => Date, world: () => { hosts: readonly HostRow[]; held: readonly string[] }, dispatch: BatchRemoteDispatch, prAccessRule = true, rooms: BatchRemoteRoom[] = []) {
  const policy = loadFleetBatchPolicy();
  return async (goals: readonly BatchGoal[]): Promise<BatchResult> => {
    const now = clock();
    const w = world();
    const conductor = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(conductor, { recursive: true });
    writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({ hostHolds: Object.fromEntries(w.held.map(h => [h, { until: at(24 * 60).toISOString(), why: 'scene maintenance', at: now.toISOString() }])) }));
    const facts = worldFacts(join(root, `facts-${now.getTime()}-${rooms.length}`), now, w.hosts);
    // the same two goal rules the CLI applies (src/cli/fleet-cli.ts): PR access for repair goals · the one preferred host of a retry
    const prefer = batchPreferHost(goals);
    const remoteRoom = batchRemoteRoom(HQ, policy, { facts, stateRoot: root, now, prAccess: prAccessRule && batchNeedsPrAccess(goals), ...(prefer ? { prefer } : {}) });
    rooms.push(remoteRoom);
    return runFleetBatch({ goals, kind: 'child-harness', policy, fleet: never, host: { hostname: HQ, cpus: 32, load1: 1, totalRamMb: 131072, freeRamMb: 65536 },
      hqHost: HQ, hqIdentity: 'hq', remoteRoom, remote: dispatch, cellDoor: door, claimSeat: 'FLEET-BATCH@hq#1', sleep: async () => {} });
  };
}

/** A goals file as the batch door reads it (parseGoalsText → its goal-contract). */
const doorGoals = (text: string): BatchGoal[] => parseGoalsText(text).map((g, i) => {
  const c = contractFromGoal(g);
  return { ...g, id: g.id ?? `g${i + 1}`, ...('value' in c ? { contract: c.value } : {}) } as BatchGoal;
});

/** C1 / U1 — the placement alone (the 12-16 refusal reproduced without the rule · fixed with it · non-repair batches unchanged). */
export async function placementScene(root: string) {
  const { runs, dispatch } = remoteHosts(new Map());
  const policy = loadRepairOwnerPolicy();
  const u1 = () => ({ hosts: U1_HOSTS, held: [] });
  const goals = (n: number[]) => doorGoals(JSON.stringify(n.map(pr => repairGoalRow({ pr, head: String(pr).padEnd(40, 'a'), failAt: null, reasons: ['x', ...CORE.slice(0, 2)],
    info: prInfo(pr, `fleet/sim-${pr}`, `SIM-${pr}`) }, policy))));
  const clock = () => at(0);
  const rooms: BatchRemoteRoom[] = [];
  const fixed = await batchDoor(join(root, 'fixed'), clock, u1, dispatch, true, rooms)(goals([47201, 47202]));
  const fixedRuns = runs.splice(0).sort();
  const old = await batchDoor(join(root, 'old'), clock, u1, dispatch, false)(goals([47203]));
  const oldRuns = runs.splice(0);
  const plainGoal: BatchGoal = { id: 'build-x', goal: 'Build x' };
  const plain = await batchDoor(join(root, 'plain'), clock, u1, dispatch)([plainGoal]);
  const plainRuns = runs.splice(0);
  const where = (r: BatchResult) => (r.plan.placement.mode === 'placed' ? r.plan.placement.host : r.plan.placement.mode);
  return {
    observed: { placement: {
      needsPrAccess: batchNeedsPrAccess(goals([47201])), plainNeedsPrAccess: batchNeedsPrAccess([plainGoal]),
      fixedHost: where(fixed), fixedRuns, fixedStates: fixed.envelopes.map(e => e.state), fixedRoom: { hosts: Object.keys(rooms[0]?.slots ?? {}), skipped: rooms[0]?.skipped ?? [] },
      oldHost: where(old), oldRuns, oldRefusal: old.envelopes[0]?.summary ?? null,
      plainHost: where(plain), plainRuns, plainStates: plain.envelopes.map(e => e.state),
    } },
    expected: { placement: {
      needsPrAccess: true, plainNeedsPrAccess: false,
      fixedHost: 'hand-gh', fixedRuns: ['hand-gh#47201', 'hand-gh#47202'], fixedStates: ['done', 'done'],
      fixedRoom: { hosts: ['hand-gh'], skipped: ['spot-x: preemptible — no GitHub access by design (a PR repair reads and pushes its PR)'] },
      oldHost: 'spot-x', oldRuns: ['spot-x#47203'], oldRefusal: 'spot-x: child-harness spawn: repair target #47203: the PR could not be read',
      plainHost: 'spot-x', plainRuns: ['spot-x#build-x'], plainStates: ['done'],
    } },
  };
}

/** E1 · C2 · U1 — the real review-waiver owner nodes over ticks, launching through the batch door. */
export async function ownerScene(root: string) {
  mkdirSync(join(root, 'review-results'), { recursive: true });
  mkdirSync(join(root, 'nexus'), { recursive: true });
  writeFileSync(join(root, 'nexus', 'cell-writer-leases.jsonl'), '');
  let clock = at(0);
  // two hosts that can read PRs (hand-gh2 the roomier) ⊕ a preemptible spot · both capable hosts in maintenance at first
  let hosts: HostRow[] = [
    { host: 'hand-gh', ncpu: 8, load1: 1, memAvailGb: 32, preemptible: false },
    { host: 'hand-gh2', ncpu: 14, load1: 1, memAvailGb: 64, preemptible: false },
    { host: 'spot-x', ncpu: 16, load1: 0, memAvailGb: 64, preemptible: true },
  ];
  let held = ['hand-gh', 'hand-gh2'];
  const stranded = new Map<number, number>([[PRS.b.number, 2]]);
  const { runs, cherry, dispatch } = remoteHosts(stranded);
  const runBatch = batchDoor(root, () => clock, () => ({ hosts, held }), dispatch);
  const hold = loadReviewHoldPolicy(); const wpolicy = loadReviewWaiverPolicy(); const opolicy = loadRepairOwnerPolicy();
  const all = Object.values(PRS);
  const byPr = new Map(all.map(p => [p.number, p]));
  const failAt = () => new Date(T0 - 120 * 60_000).toISOString();
  const rev = (h: string) => h.split('').reverse().join('');
  const ledgerPath = join(root, 'land-graph', 'receipts.jsonl');
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  // C's two earlier heads: each launched once (card row) and refused on a spot host (the 12-16 shape) — no repair ever ran
  for (const [i, h] of C_OLD.entries()) {
    const batch = `rro-${PRS.c.number}-${h.slice(0, 8)}-2026121515${i}000`;
    appendReceiptRow(ledgerPath, { kind: 'repair', goal: null, pr: PRS.c.number, odi: rev(h), head: h, status: 'launched', ref: `${opolicy.launch.dir}/${batch}/goals.json`,
      owner: 'FLEET-BATCH#1', batch, at: `2026-12-15T15:${i}0:00Z` });
    const dir = join(root, opolicy.launch.dir, batch);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'goals.json'), '[]\n');
    writeFileSync(join(dir, 'batch.log'), `${JSON.stringify({ plan: { placement: { mode: 'placed', host: 'spot-x' } }, envelopes: [{ id: `LAND-REPAIR-${PRS.c.number}`, state: 'refused',
      summary: `spot-x: child-harness spawn: repair target #${PRS.c.number}: the PR could not be read` }] }, null, 2)}\n`);
  }
  // D's earlier launches of this head: max_refusals refusals on record, none of them for lack of room (those are not counted)
  for (let i = 0; i < opolicy.relaunch.maxRefusals; i++) {
    const dir = join(root, opolicy.launch.dir, `rro-${PRS.d.number}-${PRS.d.head.slice(0, 8)}-2026121516${String(i).padStart(2, '0')}00`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'goals.json'), '[]\n');
    writeFileSync(join(dir, 'batch.log'), `${JSON.stringify({ plan: { placement: { mode: 'placed', host: 'hand-gh' } }, envelopes: [{ id: `LAND-REPAIR-${PRS.d.number}`,
      state: 'refused', summary: 'hand-gh: child-harness spawn: repair branch lease is held' }] }, null, 2)}\n`);
  }
  const launches: { pr: number; goal: string }[] = [];
  const notices: { to: string; text: string }[] = [];
  const pending: Promise<void>[] = [];
  const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => clock, resolveVersion: () => ({ released: '0.4.16', dev: '0.4.17' }) as never });
  const live = liveRepairOwnerPorts({ stateRoot: root, repoCwd: root, slug: null, ownDiffId: rev });
  const ports: ReviewWaiverPorts = {
    now: () => clock, stateRoot: root, listPrs: async () => all,
    admission: p => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
      pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, reviews: [{ head: p.head, verdict: 'FAIL', reviewer: 'terra', at: failAt(),
        must: CORE.length, proof: { findings: CORE.map(text => ({ text, class: 'core' as const })) } }],
      waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'different' }) }, hold),
    pregate: p => ({ status: 'GREEN', head: p.head, carried: false }),
    review: () => ({ securityFindings: [], mustFix: [...CORE], reviewer: 'terra', failAt: failAt() }),
    securityPathContact: () => false,
    comments: async () => [], comment: async () => true,
    prState: async () => 'OPEN', prNow: async n => byPr.get(n) ?? null, prUrl: () => null,
    diffStats: () => '2 files changed, 40 insertions(+), 4 deletions(-)',
    ledger, cardMessage: () => null, cardStatus: () => {}, crownIds: () => [],
    sendBack: async () => ({ mailed: false, commented: false }), digest: async () => true,
    reviewHoldPolicy: () => hold, callLLM: null, reviewTriagePolicy: () => loadReviewTriagePolicy(),
    repairOwner: {
      ...live,
      // four PRs must launch in one run here; the shipped cap is proven in supervisors/REPAIR-PATH-UNIVERSE-REALPATH
      policy: () => ({ ...opolicy, perTickMax: 5 }),
      cellStatus: id => (/^SIM-PLACE-/u.test(id) ? 'yellow' : null),
      // the live door opens <dir>/batch.log, then the detached `eln fleet batch --json` writes its result there — the scene runs the
      // same batch door in-process and writes its JSON (behind a stderr line, as the 12-16 logs) when it ends
      launch: (_argv, goalsFile, logFile) => {
        writeFileSync(logFile, '');
        const goals = doorGoals(readFileSync(goalsFile, 'utf8'));
        launches.push({ pr: goals[0]!.pr!, goal: goals[0]!.goal });
        pending.push(runBatch(goals).then(r => writeFileSync(logFile, `[brain-supply] sim · code · ${goals.length} goal(s)\n${JSON.stringify(r, null, 2)}\n`)));
        return { ok: true, pid: 5000 + launches.length };
      },
      pushedAt: () => null,
      close: async () => false,
      notice: (to, text) => { notices.push({ to, text }); },
    },
  };
  const tick = async (min: number) => {
    clock = at(min);
    const r = await runReviewWaiver(ports, wpolicy, { root: join(root, 'graph-state') });
    await Promise.all(pending.splice(0));
    return r;
  };
  const card = (n: number) => readReceiptPrCard(ledgerPath, n)?.repair?.s ?? null;
  const rows = (n: number, status: string) => readReceiptRows<Record<string, unknown>>(ledgerPath).filter(r => r.kind === 'repair' && r.pr === n && r.status === status);
  const n = { a: PRS.a.number, b: PRS.b.number, c: PRS.c.number, d: PRS.d.number };
  const abc = () => launches.filter(l => l.pr !== n.d).length;
  const dLaunches = () => launches.filter(l => l.pr === n.d).length;
  const kindOf = (r: Awaited<ReturnType<typeof tick>>, x: number) => (r.owners ?? []).find(o => o.pr === x)?.kind ?? null;
  const noticesOf = (x: number) => notices.filter(m => m.text.includes(`#${x}@`));
  const per = (f: (x: number) => unknown) => ({ a: f(n.a), b: f(n.b), c: f(n.c) });
  const kinds = (r: Awaited<ReturnType<typeof tick>>) => per(x => (r.owners ?? []).find(o => o.pr === x)?.kind ?? null);

  // E1: what the PR card alone would count for C — two system rounds already (max_rounds 2) — before its new head is decided
  const cRoundsOnCard = live.repairCard(n.c, PRS.c.head).rounds;
  const t0 = await tick(0);
  const logs0 = abc();
  const lastLog = (pr: number) => {
    const dir = join(root, opolicy.launch.dir);
    const names = readdirSync(dir).filter(d => d.startsWith(`rro-${pr}-${String(pr).padEnd(40, 'a').slice(0, 8)}-`)).sort();
    return readFileSync(join(dir, names.at(-1)!, 'batch.log'), 'utf8');
  };
  const wait0 = per(x => { const t = lastLog(x); return { refused: /"state": "refused"/u.test(t), spot: t.includes('spot-x: preemptible — no GitHub access'),
    quarantined: t.includes('hand-gh: quarantined (scene maintenance)') && t.includes('hand-gh2: quarantined (scene maintenance)') }; });
  const tick0 = { status: t0.status, owners: kinds(t0), launches: logs0, runs: runs.length, wait: wait0, cards: per(card), cRoundsOnCard,
    d: { owner: kindOf(t0, n.d), launches: dLaunches(), card: card(n.d) } };
  const t1 = await tick(5);
  const tick1 = { owners: kinds(t1), launches: abc(), cards: per(card), waitingRows: per(x => rows(x, 'waiting').length),
    d: { owner: kindOf(t1, n.d), launches: dLaunches(), card: card(n.d), handedRows: rows(n.d, 'handed').length,
      notices: noticesOf(n.d).map(m => ({ to: m.to, refused: m.text.includes(`${opolicy.relaunch.maxRefusals} repair launches were refused`), why: m.text.includes('repair branch lease is held') })) },
    waitingRef: String(rows(n.a, 'waiting')[0]?.ref ?? '').includes('waiting for room') };
  await tick(10);
  const tick2 = { launches: abc(), waitingRows: per(x => rows(x, 'waiting').length) };
  held = [];
  const t3 = await tick(opolicy.relaunch.refusedAfterMin + 1);
  const tick3 = { d: { owner: kindOf(t3, n.d), launches: dLaunches() }, owners: kinds(t3), launches: abc(), runs: [...runs].sort(), cards: per(card), lines: (t3.owners ?? []).filter(o => o.status === 'relaunched').map(o => o.pr).sort() };
  runs.splice(0);
  // hand-gh2 gets busy: hand-gh now ranks first for any unpinned batch, hand-gh2 still has room
  hosts = hosts.map(h => (h.host === 'hand-gh2' ? { ...h, load1: 9 } : h));
  const unpinnedTop = await (async () => {
    const r = await batchDoor(join(root, 'probe'), () => clock, () => ({ hosts, held }), { leaseMs: 1, ready: async () => true, run: async (host, goal) => ({ state: 'finished',
      envelope: { id: goal.id!, goal: goal.goal, lane: '', workerId: null, state: 'done', summary: `${host}: probe`, left: [] } }) })(doorGoals(JSON.stringify([{ goal: 'probe', id: 'probe', pr: n.b }])));
    return r.plan.placement.mode === 'placed' ? r.plan.placement.host : r.plan.placement.mode;
  })();
  const t4 = await tick(opolicy.relaunch.refusedAfterMin + 5);
  const strandedRow = rows(n.b, 'stranded')[0];
  const retryGoal = launches.at(-1)!;
  const tick4 = { owners: kinds(t4), launches: abc(), runs: [...runs], unpinnedTop, cherry: [...cherry], cards: per(card), strandedRows: rows(n.b, 'stranded').length,
    strandedRef: String(strandedRow?.ref ?? '').replace(/@[0-9a-f]{12}/u, '@<commit>'),
    retryNamesCommit: retryGoal.pr === n.b && /`git cherry-pick f01e{9}/u.test(retryGoal.goal) && retryGoal.goal.includes('self-impl/this-capsule-repairs-open-pr-47102-r1') };
  runs.splice(0);
  const t5 = await tick(opolicy.relaunch.refusedAfterMin + 10);
  const tick5 = { owners: kinds(t5), launches: abc(), runs: runs.length, cards: per(card), handedRows: rows(n.b, 'handed').length,
    notices: noticesOf(n.b).map(x => ({ to: x.to, pr: x.text.includes(`#${n.b}@`), commit: x.text.includes('f02e'), gate: x.text.includes('gate-failed') })) };
  await tick(opolicy.relaunch.refusedAfterMin + 15);
  const tick6 = { launches: launches.length, notices: notices.length, handedRows: rows(n.b, 'handed').length, strandedRows: rows(n.b, 'stranded').length, dHandedRows: rows(n.d, 'handed').length };
  return {
    observed: { tick0, tick1, tick2, tick3, tick4, tick5, tick6 },
    expected: {
      tick0: { status: 'done', owners: { a: 'assign', b: 'assign', c: 'assign' }, launches: 3, runs: 0,
        wait: per(() => ({ refused: true, spot: true, quarantined: true })), cards: per(() => 'launched'), cRoundsOnCard: opolicy.maxRounds,
        d: { owner: 'handoff', launches: 0, card: 'handed' } },
      tick1: { owners: { a: 'waiting', b: 'waiting', c: 'waiting' }, launches: 3, cards: per(() => 'waiting'), waitingRows: per(() => 1), waitingRef: true,
        d: { owner: 'assigned', launches: 0, card: 'handed', handedRows: 1, notices: [{ to: 'OP', refused: true, why: true }] } },
      tick2: { launches: 3, waitingRows: per(() => 1) },
      tick3: { d: { owner: 'assigned', launches: 0 }, owners: { a: 'assign', b: 'assign', c: 'assign' }, launches: 6, runs: ['hand-gh2#47101', 'hand-gh2#47102', 'hand-gh2#47103'], cards: per(() => 'relaunched'),
        lines: [n.a, n.b, n.c] },
      tick4: { owners: { a: 'assigned', b: 'assign', c: 'assigned' }, launches: 7, runs: ['hand-gh2#47102'], unpinnedTop: 'hand-gh', cherry: [{ host: 'hand-gh2', found: true }],
        cards: { a: 'relaunched', b: 'stranded', c: 'relaunched' },
        strandedRows: 1, strandedRef: 'hand-gh2:self-impl/this-capsule-repairs-open-pr-47102-r1@<commit> · gate gate-failed', retryNamesCommit: true },
      tick5: { owners: { a: 'assigned', b: 'handoff', c: 'assigned' }, launches: 7, runs: 0, cards: { a: 'relaunched', b: 'handed', c: 'relaunched' }, handedRows: 1,
        notices: [{ to: 'OP', pr: true, commit: true, gate: true }] },
      tick6: { launches: 7, notices: 2, handedRows: 1, strandedRows: 1, dHandedRows: 1 },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF',
  title: 'A review-reject repair batch is placed only on a host that can read and push its PR · a refused launch waits and relaunches without a round · a stranded fix commit is one owner row, a retry, then a handoff',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `repair-placement-s${ctx.seed}-`));
    try {
      const p = await placementScene(join(root, 'placement'));
      const o = await ownerScene(join(root, 'owner'));
      const observed = { ...p.observed, ...o.observed } as Record<string, Record<string, unknown>>;
      const expected = { ...p.expected, ...o.expected } as Record<string, Record<string, unknown>>;
      ctx.recorder.event('land.repair-placement', { observed });
      const wrong = Object.keys(expected).flatMap(t => Object.keys(expected[t]!).filter(k => JSON.stringify(observed[t]?.[k]) !== JSON.stringify(expected[t]![k])).map(k => `${t}.${k}`));
      if (wrong.length) {
        const pick = (path: string, from: Record<string, Record<string, unknown>>) => { const [t, k] = path.split('.') as [string, string]; return JSON.stringify(from[t]?.[k]); };
        return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(x => `${x}=${pick(x, observed)} (want ${pick(x, expected)})`).join(' · ').slice(0, 2000) };
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
