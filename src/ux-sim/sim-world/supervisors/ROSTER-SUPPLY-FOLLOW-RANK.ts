// ROSTER-SUPPLY-FOLLOW-RANK (0.4.20 P0 · CEO 12-19 15:4x «로스터 우선순위 시 자동 공급·자동 구현이 안 되는 것도 오류»).
// Live shape (12-19 14:08~15:40): OP ranked the C-level demo cells 6~14 · every one was `unmet-predecessors` · their open
// predecessors carried no rank, so `eln work next` gave hands rank 17+ and the fleet conductor (priority only, no predecessor
// check) had goaled the demo cells on 12-18 before their predecessors and carded them for good.
// World: roster = TOP-1..3 (each waits on an unranked open ROOT-n) ⊕ LOW-01..50 · 5 hands · 1 fleet read tick.
//   ① work next (the real `workNext` over the real checklist ledger ⊕ roster ledger): the 5 claims are ROOT-1..3 (ROOT-2 a reserve
//     cell) then LOW-01..02
//   ② fleet read (the real `nodeRead`): ROOT-1..3 lead the candidates · TOP-n not goaled · one roster-blocked row names them
//   ③ revive: a ranked cell carded 7 h ago without a PR goes back once · a second carding stays carded (revive_max 1)
//   ④ roster port throws → priority order, no crash · empty roster → no roster-blocked row
// Kill switches (the repair off → RED): ROSTER_SUPPLY_MUTATE=lift (work next without the lift) · =fleet (policy without roster).
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { addItem, listChecklist, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { hasCoordinatorAuthority, loadPullPolicy, readRoster, rosterRank, writeRoster } from '../../../kit/work-pull/index.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { loadFleetConductorPolicy, nodeRead, nodeWrite, unreadableHeld, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { FleetConductorPolicy } from '../../../kit/fleet-conductor/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const V = '9.9.20';
const HANDS = ['TC-1', 'TC-2', 'TC-3', 'TC-4', 'TC-5'];
const TOP = ['TOP-1', 'TOP-2', 'TOP-3'];
const ROOTS = ['ROOT-1', 'ROOT-2', 'ROOT-3'];
const LOW = Array.from({ length: 50 }, (_, i) => `LOW-${String(i + 1).padStart(2, '0')}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROSTER-SUPPLY-FOLLOW-RANK', title: '로스터 상위 칸 → 선행 칸 승계 · 함대 로스터 정렬 ⊕ 선행 게이트 ⊕ roster-blocked',
  async run(ctx) {
    const root = ctx.universeRoot;
    const mutate = process.env.ROSTER_SUPPLY_MUTATE ?? '';
    const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      // ── board ⊕ roster (the real ledgers) ──────────────────────────────────────────────────────────────────────────
      // ROOT-2 is a reserve cell (the live RTCU-NATIVE-INPUT-ENGINE under the ranked RTCU-NATIVE-SCREEN-LEDGER)
      for (const id of ROOTS) addItem(V, { id, title: id, priority: 'P1', doneCriterion: `${id} done`, ...(id === 'ROOT-2' ? { reserve: true } : {}) });
      TOP.forEach((id, i) => addItem(V, { id, title: id, priority: 'P1', doneCriterion: `${id} done`, predecessors: [ROOTS[i]!] }));
      for (const id of LOW) addItem(V, { id, title: id, priority: 'P1', doneCriterion: `${id} done` });
      writeRoster(root, { version: V, cells: [...TOP, ...LOW], by: 'OP', nowMs: Date.now() });
      const rank = rosterRank(readRoster(root), V);
      assert.equal(rank?.size, 53);
      assert.equal(rank?.has('ROOT-1'), false);   // the roots are NOT ranked — the live shape

      // ── ① work next: 5 hands, one claim each ────────────────────────────────────────────────────────────────────────
      const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: HANDS }] });
      const policy = loadPullPolicy();
      const rows: Record<string, unknown>[] = [];
      const deps = (): WorkNextDeps => ({
        now: () => Date.now(), version: V, cells: () => listChecklist(V).items as unknown as BoardCell[],
        scopeOf: (s) => ladder.parentOf(s).toUpperCase(), lastActiveMs: () => Date.now(),
        swap: (id, input) => swapOwnerIf(V, id, input), setWriter: (id, input) => setWriterIf(V, id, input),
        policy: () => policy, isCoordinator: (s) => hasCoordinatorAuthority(ladder.depthOf(s), policy),
        rosterRank: () => rosterRank(readRoster(root), V), record: (r) => rows.push(r),
        ...(mutate === 'lift' ? { rosterLift: false } : {}),
      });
      const claims = HANDS.map((h) => { const r = workNext(h, deps(), { handPull: true }); return r.code === 0 ? r.cell.id : `code ${r.code}`; });
      ctx.recorder.event('work-next', { claims });
      const wantClaims = [...ROOTS, 'LOW-01', 'LOW-02'];
      if (claims.join(',') !== wantClaims.join(',')) return simWorldFailure(`work next claims ${claims.join(',')} · want ${wantClaims.join(',')}`, 'roster top blocked by unranked predecessors');
      const lifted = rows.filter((r) => r.outcome === 'claimed' || r.cell === 'ROOT-1').find((r) => r.rosterLiftedFor === 'TOP-1');
      assert.ok(lifted, `claim row of ROOT-1 names rosterLiftedFor TOP-1: ${JSON.stringify(rows.slice(0, 3))}`);

      // ── ② fleet read tick (the real read node) ─────────────────────────────────────────────────────────────────────
      const base = loadFleetConductorPolicy();
      const fpolicy: FleetConductorPolicy = mutate === 'fleet' ? { ...base, board: { ...base.board, roster: null } } : base;
      assert.ok(base.board.roster?.follow && base.board.roster.predecessorGate, 'shipped policy carries board.roster');
      const fresh = (ids: readonly string[], extra: Record<string, unknown> = {}) => ids.map((id) => ({ id, title: id, status: 'yellow', priority: 'P1', doneCriterion: `${id} works`, contract: simCellContract(id), ...extra }));
      // LOW-26 (original rank 29) waits on ROOT-X: lifting ROOT-1..3 ⊕ ROOT-X in must not push it out of the top-30 report (terra r1) ·
      // LOW-27 (original rank 30, lifted index 33) stays inside the revive window (OP 결정 must3)
      const fleetBoard = () => [...fresh(ROOTS), ...TOP.map((id, i) => ({ ...fresh([id])[0]!, predecessors: [ROOTS[i]!] })),
        ...fresh(LOW).map((x) => (x.id === 'LOW-26' ? { ...x, predecessors: ['ROOT-X'] } : x)), ...fresh(['ROOT-X'])];
      const fdir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(fdir, { recursive: true });
      const ports = (over: Partial<ConductorPorts> = {}) => ({
        boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardList: () => fleetBoard(), boardSet: () => true,
        brain: async () => null, hosts: () => ['sim-host'], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
        prView: () => null, prReady: () => false, mail: () => false,
        roster: () => readRoster(root)?.cells, crossStatus: () => new Map<string, string>(), ...over,
      }) as unknown as ConductorPorts;
      const now = new Date();
      let lastRun = '';
      const read = async (over: Partial<ConductorPorts> = {}, p = fpolicy, at = now) => {
        // one graph run per tick: the lock is released between ticks (the graph's end), each tick reads its own candidates
        rmSync(join(fdir, 'conductor.lock'), { force: true }); rmSync(join(fdir, 'candidates.json'), { force: true });
        lastRun = `sim-${Math.floor(ctx.random() * 1e9)}`;
        const out = await nodeRead({ dir: fdir, now: at, policy: p, ports: ports(over), runId: lastRun });
        assert.notEqual((out as { outcome?: string }).outcome, 'busy');
        return JSON.parse(readFileSync(join(fdir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[]; rosterBlocked?: { id: string; why: string; rank: number }[] };
      };
      // a goal already routed for TOP-1 (written before ROOT-1 landed) goes back to the board (terra r1)
      const ledgerPath = join(fdir, 'ledger.json');
      const goalRow = (id: string, status: string, at: Date) => ({ id, version: V, kind: 'implement', world: 'ops', priority: 'P1', title: id, done: 'd', route: 'goal', why: 'unclassified', status, at: at.toISOString(), attempts: 0, triedHosts: [] });
      writeFileSync(ledgerPath, JSON.stringify({ goals: { 'TOP-1': goalRow('TOP-1', 'routed', now) }, batches: {}, pregates: {} }));
      const c1 = await read();
      assert.equal(JSON.parse(readFileSync(ledgerPath, 'utf8')).goals['TOP-1'], undefined, 'routed TOP-1 dropped while ROOT-1 is open');
      const ids = c1.candidates.map((c) => c.id);
      ctx.recorder.event('fleet-read', { first: ids.slice(0, 6), n: ids.length, blocked: c1.rosterBlocked?.map((r) => `${r.id}:${r.why}`) });
      if (ids.slice(0, 3).join(',') !== ROOTS.join(',') || TOP.some((t) => ids.includes(t))) return simWorldFailure(`fleet candidates ${ids.slice(0, 6).join(',')} (TOP goaled: ${TOP.filter((t) => ids.includes(t)).join(',') || 'none'}) · want ROOT-1..3 first and no TOP-n`, 'fleet ignores roster and predecessors');
      assert.equal(ids[3], 'LOW-01');
      const blocked = (c1.rosterBlocked ?? []).filter((r) => TOP.includes(r.id));
      assert.deepEqual(blocked.map((r) => [r.id, r.rank, r.why]), TOP.map((t, i) => [t, i + 1, `roster-blocked:unmet-predecessors:${ROOTS[i]}`]));
      assert.ok((c1.rosterBlocked ?? []).some((r) => r.id === 'LOW-26' && r.rank === 29), `LOW-26 (rank 29) named: ${JSON.stringify(c1.rosterBlocked)}`);
      const events = () => readFileSync(join(fdir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const evRows = events().filter((r) => r.kind === 'roster-blocked');
      assert.equal(evRows.length, 1); assert.equal(evRows[0].to, 'BRD');
      assert.equal(events().filter((r) => r.kind === 'predecessor-drop').length, 1);
      // a slot-0 tick (no host) still names the blocked roster cells (terra r1)
      const c0 = await read({ hosts: () => [] });
      assert.equal(c0.candidates.length, 0);
      assert.deepEqual((c0.rosterBlocked ?? []).filter((r) => TOP.includes(r.id)).map((r) => r.id), TOP);

      // a place on the roster is read whatever the priority says, in the roster's own order; a P2 cell without a place stays out
      const low = await read({ boardList: () => [...fresh(['LOW-01'], { priority: 'P2' }), ...fresh(['LOW-02']), ...fresh(['LOW-03'], { priority: undefined }), ...fresh(['UNRANKED'], { priority: 'P2' }),
        ...fresh(['TOP-1'], { predecessors: ['ROOT-1'] }), ...fresh(['ROOT-1'], { priority: 'P2' })] });
      assert.deepEqual(low.candidates.map((c) => c.id), ['ROOT-1', 'LOW-01', 'LOW-02', 'LOW-03']);
      assert.ok(!(low.rosterBlocked ?? []).some((r) => r.why.includes('priority')), JSON.stringify(low.rosterBlocked));
      writeFileSync(ledgerPath, JSON.stringify({ goals: {}, batches: {}, pregates: {} }));

      // a predecessor whose work is on main holds nothing back while its cell is still yellow; another cell's commit, or a main log nobody could read, does
      const after = async (mainSubjectsRead: () => string[] | null) => { const c = await read({ mainSubjectsRead }); return TOP.filter((t) => c.candidates.some((x) => x.id === t)); };
      assert.deepEqual(await after(() => ['fix(x): the part is there (ROOT-1) (#7)', 'fix(x): another part (ROOT-22) (#8)']), ['TOP-1']);
      writeFileSync(ledgerPath, JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
      assert.deepEqual(await after(() => null), []);
      assert.deepEqual(await after(() => { throw new Error('no git'); }), []);

      // ── ③ revive once: LOW-01 carded without a PR · the clock starts when a tick first SEES it stuck (terra r1) ─────────
      const H = 3_600_000;
      const card = (status = 'carded') => { const led = JSON.parse(readFileSync(ledgerPath, 'utf8')); led.goals = { 'LOW-01': goalRow('LOW-01', status, new Date(now.getTime() - 30 * H)) }; writeFileSync(ledgerPath, JSON.stringify(led)); };
      const has = (c: { candidates: { id: string }[] }, id: string) => c.candidates.some((x) => x.id === id);
      writeFileSync(ledgerPath, JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
      card();                                                                   // created 30 h ago, carded just now
      assert.ok(!has(await read(), 'LOW-01'), 'first sight: never revived at once (creation age is not the clock)');
      assert.ok(!has(await read({}, fpolicy, new Date(now.getTime() + H)), 'LOW-01'), '1 h after sight: waits revive_after_h');
      const c7 = await read({}, fpolicy, new Date(now.getTime() + 7 * H));
      assert.ok(has(c7, 'LOW-01'), '7 h after sight: revived');
      let led = JSON.parse(readFileSync(ledgerPath, 'utf8'));
      assert.equal(led.goals['LOW-01'], undefined); assert.equal(led.rosterRevives['LOW-01'].n, 1);
      card('failed');                                                           // stuck again: revive_max 1 → stays
      await read({}, fpolicy, new Date(now.getTime() + 8 * H));
      const c20 = await read({}, fpolicy, new Date(now.getTime() + 20 * H));
      assert.ok(!has(c20, 'LOW-01'), 'second stuck goal is not revived (revive_max 1)');
      assert.ok((c20.rosterBlocked ?? []).some((r) => r.id === 'LOW-01' && r.why.startsWith('roster-blocked:fleet-failed')), 'stuck LOW-01 named');
      led = JSON.parse(readFileSync(ledgerPath, 'utf8')); assert.equal(led.rosterRevives['LOW-01'].n, 1);
      // OP 결정 must3: the ORIGINAL rank-30 cell (LOW-27 · lifted index 33) is revived too
      led.goals = { 'LOW-27': goalRow('LOW-27', 'carded', new Date(now.getTime() - 30 * H)) }; writeFileSync(ledgerPath, JSON.stringify(led));
      await read({}, fpolicy, new Date(now.getTime() + 21 * H));
      led = JSON.parse(readFileSync(ledgerPath, 'utf8')); assert.ok(led.rosterRevives['LOW-27']?.seenStuck, 'rank-30 stuck goal seen');
      const c28 = await read({}, fpolicy, new Date(now.getTime() + 28 * H));
      led = JSON.parse(readFileSync(ledgerPath, 'utf8'));
      assert.equal(led.goals['LOW-27'], undefined, 'rank-30 LOW-27 revived'); assert.equal(led.rosterRevives['LOW-27'].n, 1);
      assert.ok(!(c28.rosterBlocked ?? []).some((r) => r.id === 'LOW-27'));
      // OP 결정 must1: a board unreadable → a waiting goal not on any read board is held (kept) ⊕ one board-unreadable-hold row
      led.goals = { 'TOP-2': goalRow('TOP-2', 'routed', now) }; writeFileSync(ledgerPath, JSON.stringify(led));
      await read({ boardList: () => ({ error: 'board offline' }) }, fpolicy, new Date(now.getTime() + 29 * H));
      led = JSON.parse(readFileSync(ledgerPath, 'utf8'));
      assert.equal(led.goals['TOP-2']?.status, 'routed', 'unreadable board: waiting goal held');
      assert.ok(events().some((r) => r.kind === 'board-unreadable-hold' && r.held.includes('TOP-2')));
      // (terra r3 · OP) the same run's write and place nodes skip the held goal — never written or placed blind
      const held = unreadableHeld({ dir: fdir, runId: lastRun });
      assert.ok(held.has('TOP-2'), 'write/place hold set names TOP-2');
      assert.equal(unreadableHeld({ dir: fdir, runId: 'another-run' }).size, 0);
      await nodeWrite({ dir: fdir, now: new Date(now.getTime() + 29 * H), policy: fpolicy, ports: ports(), runId: lastRun });
      assert.equal(JSON.parse(readFileSync(ledgerPath, 'utf8')).goals['TOP-2']?.status, 'routed', 'write node skipped the held goal');

      // ── ④ roster port throws → priority order · empty roster → no blocked row ──────────────────────────────────────
      writeFileSync(ledgerPath, JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
      const c5 = await read({ roster: () => { throw new Error('roster unreadable'); } });
      assert.ok(c5.candidates.length > 0); assert.equal(c5.rosterBlocked, undefined);
      const c6 = await read({ roster: () => [] });
      assert.equal(c6.rosterBlocked, undefined);
      ctx.recorder.event('edges', { revive: 'once', throws: c5.candidates.length, empty: c6.candidates.length });
      return { ok: true };
    } catch (e) {
      return simWorldFailure(String(e instanceof Error ? e.stack ?? e.message : e), 'roster supply scene');
    } finally {
      if (prev) setElanousConfigDir(prev, source); else resetElanousConfigDir();
    }
  },
}];
