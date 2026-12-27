// GOAL-MISSION-AUTO-HARVEST-PROOF (0.4.17 P0 · Claude OP 12-15 20:0x · 대표 «클로드 손 없이도 착지 20 이상»).
// 12-15 13:10–19:45 the Claude supervisors were down and finished supervisor missions sat unharvested for hours (landings 2–6/h).
// The scene runs the REAL register door (registerSupervisorMission → the inbox) and the REAL fleet conductor nodes (nodeHarvest ·
// nodePregate · nodePass) over a REAL checklist (the cell evidence door) and a REAL hq-lane queue file (enqueueCanonical under its
// locks) and a REAL receipt lookup (greenReceiptOf over a pregate evidence root). Faked: only the ssh / git / gh edges (the mission
// status on the host · the branch read · the main log · the PR create · the pregate run) — never a decision.
//   C1 / U1  a mission ends with two commits and no live supervisor → one PR titled with the cell id (ready · from the mission's
//            checkout) · its light pregate on the gate host with room (the overloaded one is passed over) · GREEN → the head on
//            hq-lane as p0 (the cell is P0) with its receipt · the cell evidence names PR · head · receipt.
//   C1       a mission stacked on another open PR → a draft PR · GREEN keeps it a draft and off the lane.
//   E1       no commits → no PR («no change») · a live supervisor claim keeps the harvest (no PR while it holds · harvested after it
//            runs out) · a mission whose own commit is already in main (patch-id twin · MISSION-HARVEST-LANDED-BY-COMMIT — its proof
//            scene is GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF) → not opened · a cell the conductor itself is building → the
//            registration is refused (never two PRs for one cell).
//   C2 / U1  a mission that dies on codex 401 «Could not parse your authentication token» → that host's codex gets a failure fact
//            (the world ledger edge) and the mission runs again once on agy, whose commits then ship · a mission whose relaunch dies
//            the same way is not relaunched twice (its agy fault is marked too and it is harvested as it stands).
//   FU (review core 5 · #46681 r1 · #46668 r1)
//     ⓪ a DONE mission whose answer talks about «401 Unauthorized · zero turns» is neither relaunched nor marked (failed status only)
//     ① the hq-lane line cannot be written on the first pass (the queue's lock file is gone) → the row is retried next tick and only
//       the missing part is written (the cell evidence, already written, is not written again)
//     ② the stacked PR waits while its parent is open and, once the parent merged, is pregated again and readied ⊕ queued as p1
//     ③ a cell that landed after the HQ checkout last fetched is seen as landed (main is fetched before it is read · real git repos)
//     ④ the parent PR lookup fails (gh down) → no PR this tick (never a ready PR on a guess) · next tick, gh back, it ships
//   FU r2 (#46686 r1 · rules: judgment input = structural signals · write state = bound to its head · external answer = shape first)
//     ⓐ relaunch is judged from the last body try only (failed ⊕ no result file ⊕ start class or zero provider items): a mission that
//       failed for another reason (it worked: 14 items) with «401» all over its log is neither relaunched nor marked
//     ⓑ a lane line written ⊕ the evidence write failed, then the head moved → the new head writes its lane line and evidence again
//     ⓒ gh answers the parent lookup with exit 0 and a JSON that is not a PR list → read as a failed lookup (held), never «no parent»
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, appendEvidenceLine, listChecklist } from '../../../release-loop/checklist.js';
import { enqueueCanonical } from '../../../land-graph/train/queue.js';
import { greenReceiptOf, liveMainSubjects, loadFleetConductorPolicy, nodeHarvest, nodePass, nodePregate, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { landedPrOf, loadMissionHarvestPolicy, openPrNumberOf, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.17';
const SHIP = 'SIM-MAH-SHIP';          // P0 · two commits · no supervisor
const STACK = 'SIM-MAH-STACKED';      // P1 · stacked on an open PR
const NOCHG = 'SIM-MAH-NO-CHANGE';    // no commits
const CLAIM = 'SIM-MAH-CLAIMED';      // a live supervisor claim
const LANDED = 'SIM-MAH-LANDED';      // its own commit already in main (a squash twin)
const BUSY = 'SIM-MAH-BUSY';          // the conductor's own goal
const RELAUNCH = 'SIM-MAH-CODEX-401'; // C2: codex 401 → once on agy
const TWICE = 'SIM-MAH-AUTH-TWICE';   // C2: the relaunch dies too → no second relaunch
const DONE401 = 'SIM-MAH-DONE-401';   // FU ⓪: a done mission whose answer names 401 / zero turns
const GHDOWN = 'SIM-MAH-GH-DOWN';     // FU ④ ⓒ: its parent lookup fails (a non-list answer), then works
const FAILOTHER = 'SIM-MAH-FAIL-OTHER'; // FU ⓐ: failed after real work · «401» in its log
const HEADMOVE = 'SIM-MAH-HEAD-MOVED';  // FU ⓑ: lane written · evidence failed · then a new head
const CELLS = [SHIP, STACK, NOCHG, CLAIM, LANDED, BUSY, RELAUNCH, TWICE, DONE401, GHDOWN, FAILOTHER, HEADMOVE];
const MID: Record<string, string> = Object.fromEntries(CELLS.map((c, i) => [c, `${String(i + 1).padStart(8, '0')}-aaaa-4bbb-8ccc-${String(i + 1).padStart(12, '0')}`]));
const HEAD: Record<string, string> = { [SHIP]: 'a'.repeat(40), [STACK]: 'b'.repeat(40), [CLAIM]: 'c'.repeat(40), [LANDED]: 'd'.repeat(40), [NOCHG]: 'e'.repeat(40), [RELAUNCH]: '9'.repeat(40), [GHDOWN]: '8'.repeat(40), [HEADMOVE]: '6'.repeat(40) };
const PR: Record<string, number> = { [SHIP]: 950001, [STACK]: 950002, [CLAIM]: 950003, [RELAUNCH]: 950004, [GHDOWN]: 950005, [HEADMOVE]: 950006 };
const AHEAD: Record<string, number> = { [SHIP]: 2, [STACK]: 3, [CLAIM]: 1, [LANDED]: 1, [NOCHG]: 0, [RELAUNCH]: 2, [TWICE]: 0, [DONE401]: 0, [GHDOWN]: 1, [FAILOTHER]: 0, [HEADMOVE]: 1 };
const CODEX_401 = 'agent exited with code 1: ERROR: unexpected status 401 Unauthorized: Could not parse your authentication token';
/** the mission status on the host (the ssh edge): the two C2 missions end on an auth error, their relaunches as given here */
/** the worker's body tries (`tried`): codex 401 = no provider item, no result file · agy not signed in = a start class */
const NEVER_WORKED = [{ body: 'codex', class: 'failed', why: CODEX_401, code: 1, items: 0, output: false }];
const END: Record<string, { status: 'done' | 'failed'; summary: string; agent: string; tried: Array<Record<string, unknown>> }> = {
  [MID[RELAUNCH]!]: { status: 'failed', summary: CODEX_401, agent: 'codex', tried: NEVER_WORKED },
  [MID[TWICE]!]: { status: 'failed', summary: CODEX_401, agent: 'codex', tried: NEVER_WORKED },
  'r0000001-aaaa-4bbb-8ccc-000000000001': { status: 'done', summary: 'agy mission done · committed', agent: 'agy', tried: [{ body: 'agy', class: 'completed', why: 'completed', code: 0, items: null, output: true }] },
  'r0000002-aaaa-4bbb-8ccc-000000000002': { status: 'failed', summary: 'agent exited with code 1: agy: not signed in', agent: 'agy',
    tried: [{ body: 'agy', class: 'auth', why: 'agy acp not signed in', code: 1, items: null, output: false }] },
  [MID[DONE401]!]: { status: 'done', summary: 'Fixed the 401 Unauthorized retry and the zero turns edge; tests green.', agent: 'codex',
    tried: [{ body: 'codex', class: 'completed', why: 'completed', code: 0, items: 31, output: true }] },
  [MID[FAILOTHER]!]: { status: 'failed', summary: `agent exited with code 1: test step failed — expected 401 Unauthorized, got 500 (${CODEX_401})`, agent: 'codex',
    tried: [{ body: 'codex', class: 'failed', why: `exit 1: expected 401 Unauthorized, got 500 · ${CODEX_401}`, code: 1, items: 14, output: false }] },
};
/** the gh answers of the parent lookup (exit · stdout) — the real reader (openPrNumberOf) reads them */
const GH_PARENT: Record<string, [boolean, string]> = { 'OP/parent-branch': [true, '[{"number":950777}]'] };

/** FU ③: a real HQ checkout whose remote-tracking main is older than the remote (another PR landed the cell after its last fetch) —
 *  the live main reader must still see it landed. Real git over temp repos (no network). */
function lateLandedScene(root: string, policy: ReturnType<typeof loadFleetConductorPolicy>, scan: number): number | null {
  const g = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.email=sim@sim.invalid', '-c', 'user.name=sim', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  };
  const base = join(root, 'git'); const remote = join(base, 'remote.git'); const seed = join(base, 'seed'); const hq = join(base, 'hq');
  mkdirSync(remote, { recursive: true }); mkdirSync(seed, { recursive: true });
  g(remote, 'init', '-q', '--bare', '-b', policy.ship.base);
  g(seed, 'init', '-q', '-b', policy.ship.base); g(seed, 'commit', '-q', '--allow-empty', '-m', 'base');
  g(seed, 'remote', 'add', policy.ship.remote, remote); g(seed, 'push', '-q', policy.ship.remote, `HEAD:${policy.ship.base}`);
  g(base, 'clone', '-q', '-o', policy.ship.remote, remote, hq);
  g(seed, 'commit', '-q', '--allow-empty', '-m', '[OP] p0 SIM-MAH-LATE — landed after the HQ checkout last fetched (#950950)');
  g(seed, 'push', '-q', policy.ship.remote, `HEAD:${policy.ship.base}`);
  return landedPrOf(liveMainSubjects(hq, policy, scan) ?? [], 'SIM-MAH-LATE');
}

export async function harvestScene(root: string, options: { zeroTurnWithoutAuth?: boolean } = {}) {
  const before = getElanousConfigDirOverride(); const beforeSource = getElanousConfigDirOverrideSource();
  const track = process.env.ELANOUS_TRACK;
  setElanousConfigDir(root);
  process.env.ELANOUS_TRACK = 'OP';
  try {
    for (const id of CELLS) {
      addItem(V, { id, title: `${id} title`, owner: 'OP', priority: id === STACK ? 'P1' : 'P0', dispatchKind: 'code', doneCriterion: `${id} works`, contract: simCellContract(id) });
    }
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const seatState = join(root, 'seat-state');
    const queue = join(root, 'train', 'hq-lane.queue');
    mkdirSync(join(root, 'train'), { recursive: true });
    for (const f of [queue, `${queue}.lk`, `${queue}.lock`]) writeFileSync(f, f === queue ? '777001|p0 head=0123456789ab receipt=777001-0123456789ab-gate · release\n' : '');
    // the conductor already builds BUSY (its own placed batch)
    mkdirSync(dir, { recursive: true });
    const t0 = Date.parse('2026-12-15T11:00:00Z');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [BUSY]: { id: BUSY, version: V, kind: 'implement', world: 'supervisors', priority: 'P0', title: BUSY, done: '', route: 'goal', why: 'fleet', status: 'placed', attempts: 1, at: new Date(t0).toISOString(), triedHosts: ['worker-b'], batch: 'fc-own', host: 'worker-b' } },
      batches: { 'fc-own': { id: 'fc-own', host: 'worker-b', goals: [BUSY], at: new Date(t0).toISOString(), state: 'placed', account: null } }, pregates: {} }));

    const mp = loadMissionHarvestPolicy();
    const reg = (cell: string, extra: { base?: string; claim?: boolean } = {}) => registerSupervisorMission(dir, mp, {
      missionId: MID[cell]!, host: 'worker-a', cell, version: V, priority: cell === STACK ? 'P1' : 'P0', title: `${cell} title`, branch: `OP/${cell.toLowerCase()}`,
      checkout: `~/fleet-work/wt/${cell.toLowerCase()}`, base: extra.base ?? mp.base, seat: 'OP', claim: extra.claim ?? false }, new Date(t0));
    const registered = [reg(SHIP), reg(STACK, { base: 'origin/OP/parent-branch' }), reg(NOCHG), reg(CLAIM, { claim: true }), reg(LANDED), reg(BUSY), reg(RELAUNCH), reg(TWICE), reg(DONE401),
      reg(GHDOWN, { base: 'origin/OP/gh-down-parent' }), reg(FAILOTHER), reg(HEADMOVE)].map(r => r.ok);

    // the ssh / git / gh edges
    const shipped: Array<{ cell: string; title: string; draft: boolean | undefined; repo: string | undefined }> = [];
    const started: Record<string, string> = {};
    const views = new Map<number, { draft: boolean; head: string }>();
    const readied: number[] = [];
    const relaunched: string[] = []; const degraded: string[] = [];
    let parentState = 'OPEN'; let ghUp = false; const evidenceCalls: string[] = []; let headEvidenceFails = true;
    const ports = {
      hosts: (purpose: string) => (purpose === 'pregate' ? ['gate-hot', 'gate-cool'] : ['worker-a', 'worker-b']),
      pregateFacts: (h: string) => (h === 'gate-hot' ? { cpus: 8, load1: 40, ramFreeMb: 512 } : { cpus: 16, load1: 1, ramFreeMb: 64000 }),
      readMission: (_h: string, _b: string, id?: string) => options.zeroTurnWithoutAuth && id === MID[RELAUNCH]
        ? { status: 'failed' as const, summary: 'worker exited before responding', agent: 'codex',
            tried: [{ body: 'codex', class: 'failed', why: 'worker exited before responding', code: 1, items: 0, output: false }] }
        : END[id ?? ''] ?? { status: 'done' as const, summary: `mission ${id?.slice(0, 8)} done · committed`, agent: 'codex',
        tried: [{ body: 'codex', class: 'completed', why: 'completed', code: 0, items: 9, output: true }] },
      relaunchMission: (_h: string, _c: string, id: string, agent: string) => {
        const cell = Object.keys(MID).find(c => MID[c] === id)!;
        relaunched.push(`${cell} ${END[id]?.agent} → ${agent}`);
        return { ok: true as const, id: cell === RELAUNCH ? 'r0000001-aaaa-4bbb-8ccc-000000000001' : 'r0000002-aaaa-4bbb-8ccc-000000000002' };
      },
      degrade: (host: string, provider: string) => { degraded.push(`${host} ${provider}`); },
      readBatch: () => null,
      missionBranch: (_h: string, checkout: string, branch: string) => {
        const cell = Object.keys(MID).find(c => branch === `OP/${c.toLowerCase()}` && checkout.endsWith(c.toLowerCase()))!;
        return { ahead: AHEAD[cell] ?? 0, head: HEAD[cell] ?? 'f'.repeat(40) };
      },
      mainSubjects: () => [`[OP] p0 ${LANDED}-2 — a longer id (#950899)`, `[OP] p0 ${LANDED} — built elsewhere (#950900)`, `[TC] ${SHIP}-2 — another cell (#950901)`],
      // the landing read edge (real git over temp repos in GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF): LANDED's commit has a squash twin
      missionInMain: (i: { branch: string; head: string }) => (i.branch === `OP/${LANDED.toLowerCase()}`
        ? { landed: true as const, via: 'patch-id' as const, main: '4'.repeat(40), pr: 950900 } : { landed: false as const, missing: 1 }),
      openPrForBranch: (b: string) => { const [ok, out] = GH_PARENT[b] ?? (b === 'OP/gh-down-parent' && !ghUp ? [true, '{"message":"Bad gateway"}'] : [true, '[]']); return openPrNumberOf(ok, out); },
      shipToHq: (i: { goalId: string; title: string; draft?: boolean; repo?: string }) => {
        shipped.push({ cell: i.goalId, title: i.title, draft: i.draft, repo: i.repo });
        const pr = PR[i.goalId]!;
        views.set(pr, { draft: i.draft !== false, head: HEAD[i.goalId]! });
        return { ok: true as const, pr, head: HEAD[i.goalId]!, created: true };
      },
      pregateStart: (pr: number, host: string) => {
        started[String(pr)] = host;
        const head = views.get(pr)!.head;
        const r = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${host}`);
        mkdirSync(r, { recursive: true });
        writeFileSync(join(r, 'receipt.json'), JSON.stringify({ pr, head, host, status: 'LIGHT_PASS_NOT_FULL_GATE' }));
        return { ok: true, detail: 'sim' };
      },
      pregatePoll: (pr: number) => (started[String(pr)] ? { rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: views.get(pr)!.head }) } : null),
      prView: (pr: number) => {
        if (pr === 950777) return { state: parentState, isDraft: false, head: '7'.repeat(40), branch: 'OP/parent-branch', title: 'parent', labels: [] };
        const v = views.get(pr); return v ? { state: 'OPEN', isDraft: v.draft, head: v.head, branch: 'x', title: 'x', labels: [] } : null;
      },
      prReady: (pr: number) => { readied.push(pr); return true; },
      greenReceipt: (pr: number, head: string) => greenReceiptOf(seatState, pr, head),
      laneAdd: (pr: number, note: string) => enqueueCanonical(queue, { pr, note }).ok,
      evidenceAdd: (version: string, cell: string, line: string) => {
        evidenceCalls.push(cell);
        if (cell === HEADMOVE && headEvidenceFails) return false;   // the checklist write is refused (FU ⓑ)
        return appendEvidenceLine(version, cell, line, 'DSP');
      },
      boardList: () => [], boardSet: () => true, mail: () => true,
    } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const deps = (now: number, run: string): ConductorDeps => ({ now: new Date(now), dir, runId: run, policy, ports, missionHarvest: mp, pregateClock: () => 0 });
    const t1 = t0 + 10 * 60_000;
    nodeHarvest(deps(t1, 'sim-mah-1'));
    await nodeShipRound(deps(t1, 'sim-mah-1'));
    const claimedShips = shipped.filter(s => s.cell === CLAIM).length;
    const ghDownShippedAtT1 = shipped.filter(s => s.cell === GHDOWN).length;
    nodePregate(deps(t1, 'sim-mah-1'));
    nodePregate(deps(t1 + 60_000, 'sim-mah-2'));
    // FU ①: the queue's second lock file is gone → the canonical queue door refuses the line on this pass
    renameSync(`${queue}.lock`, `${queue}.lock.away`);
    await nodePass(deps(t1 + 60_000, 'sim-mah-2'));
    const laneAfterFirstPass = readFileSync(queue, 'utf8').split('\n').filter(Boolean);
    const laneFailureState = readLedger({ dir }).pregates[String(PR[SHIP])]?.state ?? null;
    const stackAfterFirstPass = readLedger({ dir }).pregates[String(PR[STACK])]?.state ?? null;
    const eventsAfterFirstPass = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x));
    renameSync(`${queue}.lock.away`, `${queue}.lock`);
    parentState = 'MERGED';   // FU ②: the parent landed
    await nodePass(deps(t1 + 2 * 60_000, 'sim-mah-3'));
    const headLaneAfterSecondPass = readFileSync(queue, 'utf8').split('\n').filter(l => l.startsWith(`${PR[HEADMOVE]}|`));
    const evidenceFailureState = readLedger({ dir }).pregates[String(PR[HEADMOVE])]?.state ?? null;
    headEvidenceFails = false;
    views.set(PR[HEADMOVE]!, { draft: false, head: '5'.repeat(40) });   // FU ⓑ: the author pushed a new head
    nodePregate(deps(t1 + 2 * 60_000, 'sim-mah-3'));
    nodePregate(deps(t1 + 3 * 60_000, 'sim-mah-4'));
    await nodePass(deps(t1 + 3 * 60_000, 'sim-mah-4'));
    nodePregate(deps(t1 + 4 * 60_000, 'sim-mah-5'));
    nodePregate(deps(t1 + 5 * 60_000, 'sim-mah-6'));
    await nodePass(deps(t1 + 5 * 60_000, 'sim-mah-6'));
    // the claim runs out (claim_min after its registration) → the conductor harvests it · gh is back (FU ④)
    ghUp = true;
    const t2 = t0 + (mp.claimMin + 1) * 60_000;
    nodeHarvest(deps(t2, 'sim-mah-7'));
    await nodeShipRound(deps(t2, 'sim-mah-7'));

    const l = readLedger({ dir });
    const events = (existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8') : '').split('\n').filter(Boolean).map(x => JSON.parse(x) as { kind?: string; cell?: string; why?: string });
    const evidence = listChecklist(V).items.find(x => x.id === SHIP)?.evidence ?? '';
    return {
      eventsAfterFirstPass,
      events,
      retryStates: { laneFailureState, evidenceFailureState },
      observed: {
        registered,
        shipped: shipped.map(s => `${s.cell} · ${s.draft ? 'draft' : 'ready'} · ${s.repo} · ${s.title}`).sort(),
        claimedShipsWhileClaimed: claimedShips,
        noChange: l.goals[NOCHG]?.why ?? null, landed: l.goals[LANDED]?.why ?? null,
        busyRefused: events.filter(e => e.kind === 'mission-harvest-refused' && e.cell === BUSY).map(e => e.why),
        busyRow: { status: l.goals[BUSY]?.status, batch: l.goals[BUSY]?.batch },
        gateHosts: started,
        lane: readFileSync(queue, 'utf8').split('\n').filter(Boolean),
        evidence: evidence.split('\n').filter(x => x.startsWith('mission-harvest:')),
        stacked: { afterFirstPass: stackAfterFirstPass, readied: readied.includes(PR[STACK]!), state: l.pregates[String(PR[STACK])]?.state ?? null },
        readied: readied.sort(),
        relaunched: relaunched.sort(), degraded: degraded.sort(), twice: l.goals[TWICE]?.why ?? null,
        done401: l.goals[DONE401]?.why ?? null,
        laneAfterFirstPass, evidenceCalls: evidenceCalls.filter(c => c === SHIP).length,
        ghDown: { shippedAtT1: ghDownShippedAtT1, unread: events.filter(e => e.kind === 'mission-harvest-unread' && e.cell === GHDOWN).map(e => e.why) },
        lateLanded: lateLandedScene(root, policy, mp.landedScan),
        failOther: l.goals[FAILOTHER]?.why ?? null,
        headMoved: { laneAfterSecondPass: headLaneAfterSecondPass,
          evidence: (listChecklist(V).items.find(x => x.id === HEADMOVE)?.evidence ?? '').split('\n').filter(x => x.startsWith('mission-harvest:')) },
      },
      expected: {
        registered: CELLS.map(() => true),
        shipped: [
          `${CLAIM} · ready · ~/fleet-work/wt/${CLAIM.toLowerCase()} · [OP] p0 ${CLAIM} — ${CLAIM} title`,
          `${RELAUNCH} · ready · ~/fleet-work/wt/${RELAUNCH.toLowerCase()} · [OP] p0 ${RELAUNCH} — ${RELAUNCH} title`,
          `${GHDOWN} · ready · ~/fleet-work/wt/${GHDOWN.toLowerCase()} · [OP] p0 ${GHDOWN} — ${GHDOWN} title`,
          `${HEADMOVE} · ready · ~/fleet-work/wt/${HEADMOVE.toLowerCase()} · [OP] p0 ${HEADMOVE} — ${HEADMOVE} title`,
          `${SHIP} · ready · ~/fleet-work/wt/${SHIP.toLowerCase()} · [OP] p0 ${SHIP} — ${SHIP} title`,
          `${STACK} · draft · ~/fleet-work/wt/${STACK.toLowerCase()} · [OP] p1 ${STACK} — ${STACK} title`,
        ],
        claimedShipsWhileClaimed: 0,
        noChange: 'no change: the mission left no commits on its branch' as string | null,
        landed: `not opened: the mission's commit ${'d'.repeat(12)} is in main as ${'4'.repeat(12)} (#950900) · patch-id` as string | null,
        busyRefused: ['cell busy in the conductor ledger (placed)'] as Array<string | undefined>,
        busyRow: { status: 'placed', batch: 'fc-own' } as { status?: string; batch?: string },
        gateHosts: { [String(PR[SHIP])]: 'gate-cool', [String(PR[STACK])]: 'gate-cool', [String(PR[HEADMOVE])]: 'gate-cool' },
        lane: [
          '777001|p0 head=0123456789ab receipt=777001-0123456789ab-gate · release',
          `950001|p0 mission-harvest ${SHIP} · head=${'a'.repeat(12)} receipt=950001-${'a'.repeat(12)}-gate-cool`,
          `950002|p1 mission-harvest ${STACK} · head=${'b'.repeat(12)} receipt=950002-${'b'.repeat(12)}-gate-cool`,
          `950006|p0 mission-harvest ${HEADMOVE} · head=${'5'.repeat(12)} receipt=950006-${'5'.repeat(12)}-gate-cool`,
        ],
        evidence: [`mission-harvest: PR #950001 head=${'a'.repeat(12)} receipt=950001-${'a'.repeat(12)}-gate-cool · light pregate GREEN · hq-lane p0`],
        stacked: { afterFirstPass: 'pass' as string | null, readied: true, state: 'handled' as string | null },
        readied: [950002],
        relaunched: [`${TWICE} codex → agy`, `${RELAUNCH} codex → agy`],
        degraded: ['worker-a agy', 'worker-a codex', 'worker-a codex'],
        twice: 'no change: the mission left no commits on its branch' as string | null,
        done401: 'no change: the mission left no commits on its branch' as string | null,
        laneAfterFirstPass: ['777001|p0 head=0123456789ab receipt=777001-0123456789ab-gate · release'],
        evidenceCalls: 1,
        ghDown: { shippedAtT1: 0, unread: ['parent PR lookup: gh pr list: answer is not a PR list'] as Array<string | undefined> },
        lateLanded: 950950 as number | null,
        failOther: 'no change: the mission left no commits on its branch' as string | null,
        headMoved: { laneAfterSecondPass: [`950006|p0 mission-harvest ${HEADMOVE} · head=${'6'.repeat(12)} receipt=950006-${'6'.repeat(12)}-gate-cool`],
          evidence: [`mission-harvest: PR #950006 head=${'5'.repeat(12)} receipt=950006-${'5'.repeat(12)}-gate-cool · light pregate GREEN · hq-lane p0`] },
      },
    };
  } finally {
    if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
    if (before) setElanousConfigDir(before, beforeSource); else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MISSION-AUTO-HARVEST-PROOF',
  title: 'A finished supervisor mission is pushed, opened as a cell PR, light-pregated on a gate host with room and queued by priority with no supervisor',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `mission-harvest-s${ctx.seed}-`));
    try {
      const { observed, expected } = await harvestScene(root);
      ctx.recorder.event('mission.auto-harvest', { observed });
      const keys = Object.keys(expected) as (keyof typeof expected)[];
      const wrong = keys.filter(k => JSON.stringify(observed[k]) !== JSON.stringify(expected[k]));
      if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify(observed[k])} (want ${JSON.stringify(expected[k])})`).join(' · ').slice(0, 1500) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
