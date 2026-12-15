// DSP-OBSERVE-HOT-PATH (OP 12-15 06:5x) — DSP's observe reads each large source once per tick, not once per hand.
//
// S: the DSP tick (loop agent dsp · wall 300 s) observes hands ⊕ cells ⊕ stuck hands, then pairs idle hands with ready cells,
//    answers its mail and refills supply. The bottleneck doctor named «supply · claim_requests_unanswered 7» first red.
// C: 12-15 06:49 last-tick: observe 252.6 s · act 108.3 s · deferred [observe act learn judge risk-respond supply-watermark
//    supply-refill] · inbox skipped no-wall-room · acted [] · hand_switch_p50 15.5 min (target ≤ 3) — ticks act 0 since 12-14 17Z.
//    Read-only timing of the live deps at HQ load 60–75 on 18 cores: the work-next door (dispatchBlock · exit 4 only) re-walked the
//    whole pool per idle hand (a git spawn per LAND-REPAIR cell · lanes · overlap) 37–137 s, and again with a fresh context per
//    assignment in act · stuck hands built one els federation per hand pane, each re-deriving the host registry from the 150 MB
//    world ledger (split ⊕ JSON.parse of 447k rows) 35–55 s · green-triage lanes built a RegExp for every cell × every open PR.
// Q: does each read stay the same answer while running once (or only where it can match)?
// A: ① door: a WIP-only peek answers exit 4 exactly as the full peek (own cell · PR-DONE · own open PR · across two boards) and
//    never touches the pool walk (disk · roster · done-when · priority) · ② stuck hands: one federation build for a batch of pane
//    screens, the same answer per address · ③ els host URLs: a second derivation over an unchanged ledger parses no ledger row
//    (tail-cached snapshot) and a ledger the strict reader refuses still yields its URLs (tolerant fallback) · ④ branch → cell ids:
//    the regex is built only for ids the branch contains, same answers as the regex over every id.
//    r1/r2 (#46562 day review): ①b the REAL dispatch door (hand-steward liveDeps · real ledger universe): a claim in the ledger or a
//    draft PR in the open-PR read made by another actor after an earlier re-check is seen by the next re-check (exit 4) while lanes
//    ⊕ receipts are read once a tick · ②b the real entry
//    point liveStuckHands lists and reads through one federation, never reads a WORKING pane's screen (unchanged) and still
//    raises the screen signal of a blocked pane.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { federationReadScreens } from '../../../els/federation-client.js';
import { deriveHostsFromWorldLedger } from '../../../els/hosts.js';
import type { ResourceFacts } from '../../../kit/resource-facts/types.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveStuckHands } from '../../../kit/stuck-hands/live.js';
import { workNextAcrossBoards, type WorkNextBoards } from '../../../kit/work-pull/board-walk.js';
import { liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { addItem, swapOwnerIf } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { branchCellIds } from '../../../land-graph/cell-link.js';
import type { BoardCell, WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const AT = '2026-12-15T06:00:00.000Z';

/** Pure: a yellow board cell. */
const cell = (id: string, extra: Partial<BoardCell> = {}): BoardCell => ({ id, title: `${id} title`, status: 'yellow', doneCriterion: `${id} done`, updatedAt: AT, ...extra });

/** The pool-walk reads (after the WIP section) — a WIP-only probe must never call them. */
interface PoolReads { disk: number; roster: number; doneWhen: number; priority: number }

/** Two boards for one seat: own cells / PR-DONE / own open PR per seat · a claimable pool cell on each board. */
function boardsFor(seat: string, nowMs: number, reads: PoolReads): WorkNextBoards {
  const boardCells: Record<string, BoardCell[]> = {
    '9.9.1': [cell('POOL-A', { priority: 'P1' }), cell('MINE-A', { owner: 'HAND-1' }), cell('DONE-A', { owner: 'HAND-5' }), cell('PRC-A')],
    '9.9.2': [cell('POOL-B', { priority: 'P1' }), cell('MINE-B', { owner: 'HAND-2' })],
  };
  const ownPrs: Record<string, { pr: number; cell: string }[]> = { 'HAND-3': [{ pr: 7, cell: 'PRC-A' }] };
  return {
    versions: ['9.9.1', '9.9.2'],
    depsFor: (v): WorkNextDeps => ({
      now: () => nowMs, version: v,
      cells: () => boardCells[v] ?? [],
      scopeOf: () => 'OP',
      lastActiveMs: () => nowMs,
      isCoordinator: (s) => s === 'OP',
      swap: () => ({ outcome: 'swapped' }),
      ownPrCells: () => (v === '9.9.1' ? ownPrs[seat] ?? [] : []),
      prDone: (c) => (c.id === 'DONE-A' ? 'push 2 commits' : null),
      hostDisk: () => { reads.disk++; return { host: 'sim', freeMb: 99_999, minimumFreeMb: 1, held: false }; },
      rosterRank: () => { reads.roster++; return undefined; },
      requireDoneWhen: () => { reads.doneWhen++; return false; },
      priorityOrder: () => { reads.priority++; return []; },
    }),
  };
}

/** Pure: the regex answer over every id (the reference the substring-first path must equal). */
function naiveBranchIds(headRef: string, ids: readonly string[]): string[] {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ref = headRef.toLowerCase();
  return ids.filter(id => id.length >= 6 && new RegExp(`(?<![a-z0-9])${esc(id.toLowerCase())}(?![a-z0-9])`).test(ref));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DSP-OBSERVE-HOT-PATH',
    title: 'DSP observe reads each large source once per tick — WIP-only door · one federation per screen batch · cached els URLs · substring-first branch ids',
    async run(ctx) {
      // ① the dispatch door: exit 4 from the WIP section only
      ctx.recorder.step('door-wip-only-same-exit-4');
      const nowMs = Date.parse(AT) + Math.floor(ctx.random() * 60_000);
      const want: Record<string, number> = { 'HAND-1': 4, 'HAND-2': 4, 'HAND-3': 4, 'HAND-5': 4, 'HAND-4': 3 };
      for (const seat of Object.keys(want)) {
        const fullReads: PoolReads = { disk: 0, roster: 0, doneWhen: 0, priority: 0 };
        const wipReads: PoolReads = { disk: 0, roster: 0, doneWhen: 0, priority: 0 };
        const full = workNextAcrossBoards(seat, boardsFor(seat, nowMs, fullReads), { peek: true });
        const wip = workNextAcrossBoards(seat, boardsFor(seat, nowMs, wipReads), { peek: true, wipOnly: true });
        ctx.recorder.event('door.probe', { seat, full: full.code, wipOnly: wip.code, poolReads: wipReads });
        if ((full.code === 4) !== (wip.code === 4)) return fail('door-exit-4-differs', `${seat}: full peek ${full.code} · wip-only ${wip.code}`);
        if (full.code === 4 && (full.line !== wip.line || full.version !== wip.version)) return fail('door-line-differs', `${seat}: «${full.line}»@${full.version} vs «${wip.line}»@${wip.version}`);
        if (wip.code !== want[seat]) return fail('door-code', `${seat}: wip-only ${wip.code} (want ${want[seat]})`);
        const touched = wipReads.disk + wipReads.roster + wipReads.doneWhen + wipReads.priority;
        if (touched) return fail('door-walked-pool', `${seat}: wip-only probe touched the pool walk ${JSON.stringify(wipReads)}`);
      }
      // the free hand is what the full peek walks the pool for — the fixture must make that walk real
      const freeFull: PoolReads = { disk: 0, roster: 0, doneWhen: 0, priority: 0 };
      const free = workNextAcrossBoards('HAND-4', boardsFor('HAND-4', nowMs, freeFull), { peek: true });
      if (free.code !== 0 || freeFull.disk === 0) return fail('fixture-door', `full peek for a free hand: code ${free.code} · disk reads ${freeFull.disk} (want a claim after a pool walk)`);
      // a non-peek walk never takes the WIP-only short cut (wipOnly rides a peek only)
      const realReads: PoolReads = { disk: 0, roster: 0, doneWhen: 0, priority: 0 };
      if (workNextAcrossBoards('HAND-4', boardsFor('HAND-4', nowMs, realReads), { wipOnly: true }).code !== 0) return fail('door-wip-only-non-peek', 'a real (non-peek) pull with wipOnly did not claim');

      // ①b r1/r2 (#46562): the REAL door — hand-steward liveDeps().dispatchBlock → liveWorkNext (wipOnly) → liveWorkNextBoards →
      // liveWorkNextDeps → workNext over a REAL checklist ledger (config-dir universe · no operating ledger opened). Another actor's
      // claim lands in that ledger (swapOwnerIf) and a draft PR in the open-PR read after observe and after an earlier re-check;
      // the next re-check (fresh = what the assign action's recheck calls) answers exit 4 · the observe snapshot still says none.
      ctx.recorder.step('door-recheck-sees-new-wip');
      const prevConfig = getElanousConfigDirOverride();
      const universe = join(ctx.universeRoot, `door-${Math.floor(ctx.random() * 1e9)}`);
      mkdirSync(universe, { recursive: true });
      try {
        setElanousConfigDir(universe, 'programmatic');
        const board = '9.8.7';
        writeSchedule(board, { cutAt: new Date(nowMs + 6 * 3_600_000).toISOString() }, 'SIM', universe);
        setBoard({ to: board, by: 'OP', cause: 'sim DSP-OBSERVE-HOT-PATH door', ledgerRoot: universe });
        for (const id of ['DOH-POOL-1', 'DOH-POOL-2', 'DOH-PRC-Y']) addItem(board, { id, title: `${id} ready`, priority: 'P1', doneCriterion: `${id} focused test green` });
        const prRows: Record<string, unknown>[] = [];
        const reads = { prs: 0, receipts: 0, lanes: 0 };
        const io = {
          readOpenPrs: () => { reads.prs++; return prRows.map(r => ({ ...r })); },
          receipts: () => { reads.receipts++; return []; },
          verdicts: () => [],
          lanes: () => { reads.lanes++; return undefined; },
          active: () => null,
        };
        const deps = liveDeps(universe, undefined, { workNextContext: (ms) => liveWorkNextContext(ms, io) });
        const tick = new Date();
        const door = (seat: string, fresh: boolean) => deps.dispatchBlock!(seat, tick, fresh);
        const before = [door('TC-4', false), door('TC-5', false), door('TC-4', true), door('TC-5', true)];
        if (before.some(x => x !== null)) return fail('fixture-door-real', `before any change the real door blocked: ${JSON.stringify(before)}`);
        // another actor, after observe and after the re-checks above: a claim in the ledger · a draft PR in the open-PR read
        const claimed = swapOwnerIf(board, 'DOH-POOL-1', { expectedOwner: null, to: 'TC-4', actor: 'TC-4', reason: 'sim: claimed by another door' });
        if (claimed.outcome !== 'swapped') return fail('fixture-claim', `swapOwnerIf → ${claimed.outcome}`);
        prRows.push({ number: 990005, headRefOid: 'a'.repeat(40), headRefName: 'tc-5/doh-prc-y', title: 'DOH-PRC-Y first cut', body: '작성: TC-5\n칸: DOH-PRC-Y', isDraft: true, updatedAt: new Date().toISOString() });
        const after4 = door('TC-4', true);
        const after5 = door('TC-5', true);
        const stale4 = door('TC-4', false);
        ctx.recorder.event('door.recheck', { after4, after5, stale4, reads });
        if (!after4 || !/WIP 1 — continue your own cell DOH-POOL-1/u.test(after4)) return fail('door-recheck-stale-cell', `a cell claimed for TC-4 after an earlier re-check: real re-check answered ${JSON.stringify(after4)} (want «WIP 1 — continue your own cell DOH-POOL-1»)`);
        if (!after5 || !/open PR #990005/u.test(after5)) return fail('door-recheck-stale-pr', `a draft PR TC-5 opened after an earlier re-check: real re-check answered ${JSON.stringify(after5)} (want «your open PR #990005»)`);
        if (stale4 !== null) return fail('fixture-stale', `the observe snapshot already saw the later claim (${stale4}) — the step proves nothing`);
        if (reads.receipts > 2 || reads.lanes > 1) return fail('door-recheck-slow-facts', `receipts read ${reads.receipts}× · lanes ${reads.lanes}× over one tick of re-checks (want ≤ 2 · ≤ 1)`);
      } finally { resetElanousConfigDir(); if (prevConfig) setElanousConfigDir(prevConfig, 'programmatic'); }

      // ② stuck hands: one federation for every screen of the batch
      ctx.recorder.step('stuck-screens-one-federation');
      const panes = Array.from({ length: 10 + Math.floor(ctx.random() * 6) }, (_, i) => `host-${i % 3}:w/t/p${i}`);
      const asked = [...panes, panes[0]!]; // a duplicate address is read once
      let builds = 0; let inFlight = 0; let peak = 0; let reads = 0;
      const screens = await federationReadScreens(asked, 4, () => {
        builds++;
        return {
          async read(address: string) {
            reads++; inFlight++; peak = Math.max(peak, inFlight);
            await new Promise(r => setTimeout(r, 1));
            inFlight--;
            if (address.endsWith('p1')) return { exitCode: 1, message: 'gone' };
            if (address.endsWith('p2')) throw new Error('timeout');
            return { exitCode: 0, message: `screen ${address}` };
          },
        } as unknown as ReturnType<typeof import('../../../els/federation-client.js').federation>;
      });
      ctx.recorder.event('stuck.screens', { panes: panes.length, builds, reads, peak });
      if (builds !== 1) return fail('federation-per-pane', `${panes.length} pane screens built ${builds} federations (want 1)`);
      if (reads !== panes.length || peak > 4) return fail('screen-reads', `reads ${reads} (want ${panes.length} · duplicate once) · peak in flight ${peak} (cap 4)`);
      for (const p of panes) {
        const wantScreen = p.endsWith('p1') || p.endsWith('p2') ? null : `screen ${p}`;
        if ((screens.get(p) ?? null) !== wantScreen) return fail('screen-answer', `${p}: ${screens.get(p)} (want ${wantScreen})`);
      }
      const noFed = await federationReadScreens(['a:w/t/p'], 2, () => { throw new Error('no els'); });
      if (noFed.get('a:w/t/p') !== null) return fail('screen-build-fails', 'a federation that cannot be built did not read as «not readable»');

      // ②b r1 (#46562): the real entry point (liveStuckHands) — one federation lists the panes and reads the screens · a WORKING
      // pane's screen is never read (as before: its status code says working) · a blocked screen still raises its screen signal
      ctx.recorder.step('stuck-entry-screen-signal');
      const sinceMs = Date.parse(AT);
      const entryPanes = [
        { address: 'sim:w/t/p1', seat: 'HAND-SX1', host: 'sim', status: { state: 'WORKING', since: sinceMs } },
        { address: 'sim:w/t/p2', seat: 'HAND-SX2', host: 'sim' },
        { address: 'sim:w/t/p3', seat: 'HAND-SX3', host: 'sim' },
      ];
      const entryScreens: Record<string, string> = {
        'sim:w/t/p2': ['done step 2', '✋ DEPENDENCY_WAIT — waiting for OP decision on 0.4.2 cut', '❯ '].join('\n'),
        'sim:w/t/p3': ['Yes — PR #41200 opened.', '❯ '].join('\n'),
      };
      let entryBuilds = 0; const entryReads: string[] = [];
      const tally = await liveStuckHands({ now: sinceMs + 60_000, hands: ['HAND-SX1', 'HAND-SX2', 'HAND-SX3'], federation: () => {
        entryBuilds++;
        return {
          async list() { return { exitCode: 0, message: JSON.stringify({ panes: entryPanes }) }; },
          async read(address: string) { entryReads.push(address); return entryScreens[address] ? { exitCode: 0, message: entryScreens[address]! } : { exitCode: 1, message: 'gone' }; },
        } as unknown as import('../../../kit/stuck-hands/live.js').StuckHandsFederation;
      } });
      const stuckSeats = tally.tally.hands.map(h => `${h.seat}:${[...h.sources].join('+')}`);
      ctx.recorder.event('stuck.entry', { builds: entryBuilds, reads: entryReads, stuck: stuckSeats });
      if (entryBuilds !== 1) return fail('stuck-entry-federations', `the tally built ${entryBuilds} federations for the list and its screens (want 1)`);
      if (entryReads.includes('sim:w/t/p1') || [...entryReads].sort().join(',') !== 'sim:w/t/p2,sim:w/t/p3') return fail('stuck-entry-reads', `screens read: ${entryReads.join(',')} (want p2,p3 — never the WORKING p1)`);
      if (!tally.tally.hands.some(h => h.seat === 'HAND-SX2' && h.sources.includes('screen'))) return fail('stuck-entry-screen-signal', `the blocked screen of HAND-SX2 raised no screen signal (stuck: ${stuckSeats.join(' ') || 'none'})`);
      if (tally.tally.hands.some(h => h.seat === 'HAND-SX1' || h.seat === 'HAND-SX3')) return fail('stuck-entry-false', `a working or plain pane counted stuck (${stuckSeats.join(' ')})`);

      // ③ els host URLs: a second derivation over the same ledger parses no ledger row · a refused ledger still yields URLs
      ctx.recorder.step('els-urls-cached-snapshot');
      const root = mkdtempSync(join(tmpdir(), 'dsp-observe-hot-path-'));
      try {
        const hosts = ['h1', 'h2', 'h3'];
        const actor = (id: string, meta: Record<string, unknown>) => JSON.stringify({ event: 'world-actor', at: AT, by: 'sim', actor: { id, kind: 'host', mode: 'owner', host: id.replace(/^host:/u, ''), meta } });
        const filler = 2_000 + Math.floor(ctx.random() * 1_000);
        const rows: string[] = [];
        hosts.forEach((h, i) => rows.push(actor(`host:${h}`, { elsBaseUrl: `http://127.0.0.1:${8700 + i}` })));
        for (let i = 0; i < filler; i++) rows.push(actor(`host:${hosts[i % hosts.length]}`, { load1: i % 7 }));
        rows.push(actor('host:h2', { elsBaseUrl: 'http://127.0.0.1:8799' })); // a later URL wins
        const ledgerDir = join(root, 'resource-ledger');
        mkdirSync(ledgerDir, { recursive: true });
        const ledgerPath = join(ledgerDir, 'events.jsonl');
        writeFileSync(ledgerPath, `${rows.join('\n')}\n`);
        const facts = { hosts: hosts.map(h => ({ host: h, state: 'active', tags: ['role:els'] })), retiredHosts: [] } as unknown as ResourceFacts;
        const derive = () => deriveHostsFromWorldLedger({ stateRoot: root, selfHost: 'sim-self', facts, existing: { hosts: [], rejected: [] } }).hosts.map(h => `${h.name}=${h.baseUrl}`).sort().join(' ');
        const wantHosts = 'h1=http://127.0.0.1:8700 h2=http://127.0.0.1:8799 h3=http://127.0.0.1:8702';
        const first = derive();
        if (first !== wantHosts) return fail('els-urls', `derived «${first}» (want «${wantHosts}»)`);
        const parse = JSON.parse;
        let parses = 0;
        JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => { parses++; return parse(text, reviver); }) as typeof JSON.parse;
        let second: string;
        try { second = derive(); } finally { JSON.parse = parse; }
        ctx.recorder.event('els.derive', { rows: rows.length, secondParses: parses });
        if (second !== wantHosts) return fail('els-urls-second', `second derivation «${second}»`);
        if (parses > 10) return fail('els-ledger-reparsed', `a second derivation over an unchanged ${rows.length}-row ledger ran JSON.parse ${parses} times (want ≤ 10)`);
        // a malformed middle row: the strict snapshot refuses the file — the tolerant scan still reads every good row
        writeFileSync(ledgerPath, `${rows.slice(0, 2).join('\n')}\n{"event":"world-actor","at":\n${rows.slice(2).join('\n')}\n`);
        const tolerant = derive();
        if (tolerant !== wantHosts) return fail('els-urls-tolerant', `with a malformed row: «${tolerant}» (want «${wantHosts}»)`);
      } finally { rmSync(root, { recursive: true, force: true }); }

      // ④ branch → cell ids: a RegExp only for ids the branch holds
      ctx.recorder.step('branch-ids-substring-first');
      const ids = Array.from({ length: 3_000 }, (_, i) => `CELL-SIM-${String(i).padStart(4, '0')}`);
      ids.push('CELL-SIM-000'); // a prefix of CELL-SIM-0007: a substring but not a word-bounded match
      const pick = 7 + Math.floor(ctx.random() * 50);
      const branch = `op/cell-sim-${String(pick).padStart(4, '0')}-and-CELL-SIM-0007-fix`;
      const Real = globalThis.RegExp;
      let built = 0;
      globalThis.RegExp = new Proxy(Real, { construct(target, args) { built++; return Reflect.construct(target, args); } });
      let got: string[];
      try { got = branchCellIds(branch, ids); } finally { globalThis.RegExp = Real; }
      const ref = naiveBranchIds(branch, ids);
      ctx.recorder.event('branch.ids', { ids: ids.length, built, got });
      if (got.join(',') !== ref.join(',')) return fail('branch-ids', `substring-first ${got.join(',')} · reference ${ref.join(',')}`);
      if (built > 4) return fail('branch-regex-per-id', `${ids.length} ids built ${built} RegExps for one branch (want ≤ 4)`);
      return { ok: true };
    },
  },
];
