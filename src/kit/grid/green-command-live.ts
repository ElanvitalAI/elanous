// GREEN-COMMAND-LIVE: one round of the green command at HQ. S: green-command.ts does a round with the ports it is given, and the lending loop of the fleet
// conductor starts chunks from the plan a round writes. C: nobody gave it the real facts, so there was never a plan. A: here are the facts, each from the
// place that already has it. A fact that cannot be read is named, and nothing new starts; what ended is still collected.
import { askedAgain, reviewWaits } from './cell-reviews.js';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { parse } from 'yaml';
import { activeHolds, readHolds } from '../../hold-ledger/hold-ledger.js';
import type { SpotFleet } from '../../res-graphs/spot-workers.js';
import { bookPath, carrierLock } from '../fleet-conductor/lend-chunk.js';
import { chunkRows, type ChunkRow } from '../fleet-conductor/lend-policy.js';
import { ledgerReadState, readLedger, type ConductorDeps } from '../fleet-conductor/graph-nodes.js';
import { lendSeats, renewSeats, residenceOf, returnSeats, seatHost, lentRows } from '../fleet-conductor/seat-lease.js';
import { readLoans, type Behind, type Loan } from '../cell-proof/unmeasured.js';
import { rowLive } from '../ops-values/index.js';
import { policiesDir, resolveOpsValues, withOpsValues } from '../ops-values/reader.js';
import type { CarryBook } from './carry.js';
import { makeGreenChunk } from './green-chunk.js';
import { liveDoors, proposalsOf, type CollectPorts, type EndedChunk } from './green-collect.js';
import type { Branch, ChunkOutcome, Step } from './green-command-types.js';
import { runGreenCommand } from './green-command.js';
import { proofView, readNeeds, type MainTests, type ProofView } from './green-needs.js';
import { handsOn, readHandsBook, runGreenHands, type HandCard, type HandsPorts } from './green-hands.js';
import { closedByConductor, handCards, liveHands, type LiveHands } from './green-hands-live.js';
import { preparedOutcome, readPrepareBook, runGreenPrepare, sharePlaces, type Need, type PrepareCell, type PrepareLine, type PreparePorts } from './green-prepare.js';
import { selectLocked, type LockedCell } from './green-measure.js';
import { contractRows } from './green-rows.js';
import { readCards } from './green-triage.js';
import { readGreenState, type BoardCell } from './green-state-live.js';
import { greenDoorsDir } from './green-status.js';
import { mayStart, widthStep, type StartFacts, type StepHistory } from './green-steps.js';
import { readVerifyBook, redRests, runGreenVerify, type VerifyLine, type VerifyPorts } from './green-verify.js';
import { judgeWords, liveVerifyDoors, verifyCells } from './green-verify-live.js';

const MIN = 60_000, DOOR = 'green-door', PROVE = 'green-prove', LOST_WINDOW = 5 * MIN, TRIES = 2;   // not-policy: servers that go away within five minutes went at once; a cell two chunks could not finish waits for a person
export interface HqFacts {
  readonly root: string; readonly repo: string; readonly stampRoot: string; readonly now: () => number; readonly fresh: () => ConductorDeps;
  readonly board: () => readonly BoardCell[]; /** the locked part lists · which cells others measure */ readonly locked: string; readonly busy: string; /** what the tests named by the repair cells of main say now */ readonly mainTests?: string;
  /** servers that are paid by the hour; throws when nobody knows */ readonly fleet: () => Pick<SpotFleet, 'workers' | 'preemptions'>; readonly daySpend: (fleet: Pick<SpotFleet, 'workers' | 'preemptions'>, at: Date) => number;
  readonly load: () => number; /** version of the board */ readonly version: string; /** a scene lends to captains whatever the policy says */ readonly captains?: readonly Branch[]; /** the bodies that prepare cells · the proving and reading doors; a scene gives its own */ readonly prepare?: (dir: string, main: string) => Pick<PreparePorts, 'does' | 'start' | 'said'> & { readonly shut?: string }; readonly verify?: (dir: string) => Pick<VerifyPorts, 'prove' | 'read' | 'said' | 'record'>;
  /** the bodies behind the cards */ readonly hands?: (o: { readonly main: string; readonly view: ProofView; readonly board: readonly BoardCell[]; readonly needs: readonly PrepareCell[]; readonly cards: readonly HandCard[]; readonly elsewhere: () => readonly string[]; readonly minutes: number; readonly fleet: ConductorDeps }) => HandsPorts;
  /** the doors; a scene gives its own servers */ readonly doors?: (hosts: () => readonly string[]) => CollectPorts;
}
/** The hands used by the command: PR state is read by the same port as the conductor. */
export function commandHands(o: Parameters<NonNullable<HqFacts['hands']>>[0], env: { readonly root: string; readonly repo: string; readonly stampRoot: string; readonly now: () => number; readonly spawn?: LiveHands['spawn'] }): HandsPorts {
  return liveHands({ ...env, main: o.main, view: o.view, board: o.board, needs: o.needs, cards: o.cards, elsewhere: o.elsewhere, minutes: o.minutes,
    fleet: { dir: o.fleet.dir, goals: () => readLedger(o.fleet).goals }, landed: pr => o.view.round.lastLanded([pr]) !== undefined,
    closed: closedByConductor(o.fleet) });
}
interface Policy { readonly width: number; readonly steps: Readonly<Record<string, { readonly chunks: number; readonly cells: number; readonly sample: number }>>; readonly share: number; readonly hq_load: number; readonly hour_usd: number; readonly day_usd: number; readonly door_concurrency: number; readonly door_attempts: number; readonly door_min: number; readonly door_cells: number; readonly prs_min: number; readonly captains: readonly Branch[]; readonly prove_cells: number; readonly prove_hq_load: number; readonly prove_cell_min: number; readonly prove_door_min: number; readonly prove_host_rest_min: number; readonly readers: number; readonly cell_reviews?: number; readonly read_min: number; readonly verify_attempts: number; readonly aside_hours: number; readonly stock_low: number; readonly stock_high: number; readonly prepare_places: number; readonly prepare_cells: number; readonly prepare_turns: number; readonly prepare_min: number; readonly prepare_result_min: number; readonly prepare_others: readonly Need[]; readonly hands_goals: number; readonly hands_round: number; readonly hands_cells: number; readonly hands_shared: number; readonly hands_goal_min: number; readonly hands_door_min: number; readonly hands_land_hours: number; readonly hands_read_first: number; readonly hands_read: number; readonly prepare_live: readonly string[]; readonly holds_measure: readonly string[] }
const FILE = 'green-command.yaml', KEY = `${FILE}#width`;
const lines = (path: string): string[] => readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
const said = (e: unknown): string => String(e instanceof Error ? e.message : e).slice(0, 160);

/** Route the ended-PR notices from hands into the ordinary close preparation. */
export function closeEndedNeeds(needs: PrepareCell[], hands: ReturnType<typeof readHandsBook>): void {
  for (let i = 0; i < needs.length; i++) { const n = needs[i]!, told = hands.told[n.cell]?.no; if (told?.startsWith('its pull request #') && told.includes('it ends, it is not written again')) needs[i] = { ...n, need: 'close', why: told, mark: `${n.mark}:close:${told}` }; }
}

/** Half of the servers or more that went away within five minutes. */
export function lostAtOnce(fleet: Pick<SpotFleet, 'workers' | 'preemptions'>): StepHistory['lost'] {
  const gone = fleet.preemptions.flatMap(p => { const at = Date.parse(p.at ?? p.t ?? p.seenAt ?? ''); return Number.isFinite(at) ? [{ host: p.host, at }] : []; }).sort((a, b) => a.at - b.at), out: { id: string; at: number; gone: number; total: number }[] = [];
  for (let i = 0; i < gone.length;) {
    const first = gone[i]!, wave = new Set<string>(); while (i < gone.length && gone[i]!.at - first.at <= LOST_WINDOW) wave.add(gone[i++]!.host);
    const total = fleet.workers.filter(w => Date.parse(w.launchedAt) <= first.at && !(w.endedAt && Date.parse(w.endedAt) < first.at)).length;
    out.push({ id: `servers-${first.at}`, at: first.at, gone: wave.size, total: Math.max(total, wave.size) });
  }
  return out;
}
/** What the doors said about every chunk so far. */
export function judged(dir: string): ChunkOutcome[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.json')).flatMap(f => (JSON.parse(readFileSync(join(dir, f), 'utf8')) as { outcome?: ChunkOutcome }).outcome ?? []);
}

export async function liveRound(p: HqFacts): Promise<Record<string, unknown> & { outcome: string }> {
  const grid = join(p.root, 'loop-agents/grid'), free = carrierLock(join(grid, 'green-command')); if (!free) return { outcome: 'ok', waits: 'another round runs' };
  try {
    const now = p.now(), missing: string[] = [], ask = <T>(name: string, read: () => T, none: T): T => { try { return read(); } catch (e) { missing.push(`${name} (${said(e)})`); return none; } };
    const written = parse(readFileSync(join(policiesDir(), FILE), 'utf8')) as Policy;
    const values = ask('operating values', () => { const v = resolveOpsValues(p.root); if (v.unreadable) throw new Error('the value ledger is unreadable'); return { policy: withOpsValues(FILE, written, { stateRoot: p.root, now, readonly: true, requiredKey: KEY }) as Policy, width: v.rows.find(r => r.key === KEY && rowLive(r, now)) }; }, null);
    const policy = values?.policy ?? written, steps = Object.entries(policy.steps).map(([n, s]): Step => ({ step: Number(n), chunks: s.chunks, cells: s.cells, hqLoad: policy.hq_load })).sort((a, b) => a.step - b.step);
    const d = p.fresh(), rows = ask<ChunkRow[] | null>('the ledger of the conductor', () => { if (ledgerReadState(d) === 'corrupt') throw new Error('it is broken'); return chunkRows(readLedger(d)); }, null);
    const board = ask<readonly BoardCell[]>('the board', p.board, []), busy = ask<string[] | null>('the cells others measure', () => lines(p.busy), null), dir = greenDoorsDir(p.root), done = ask<ChunkOutcome[] | null>('the judged chunks', () => judged(dir), null);
    const locked = ask<LockedCell[]>('the part lists', () => lines(p.locked).map(l => JSON.parse(l) as LockedCell), []), nowRows = new Map(board.map(c => [c.id, contractRows(c.contract).map(r => [r.id, r.text])])), evidenceOf = (cell: string): string | undefined => board.find(c => c.id === cell)?.evidence;
    const listed = selectLocked(locked, Object.fromEntries(nowRows));
    // Only chunks this command lent, and only until they are judged: the outcome of a chunk stays in its book.
    const bookOf = (r: ChunkRow): CarryBook | null => { const path = bookPath(d, r.batch); return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as CarryBook : null; }, wroteLists = (b: CarryBook | null): boolean => !!b?.chunk.envelopes.some(e => e.kind === 'part-lists');
    const newest = rows?.at(-1), last = newest && (wroteLists(bookOf(newest)) ? 'write-list' : 'find-lines');
    const over = (rows ?? []).filter(r => r.end && r.planAt !== undefined && !done?.some(o => o.batch === r.batch)), ended = over.map((r): EndedChunk => {
      const book = bookOf(r), proposals = proposalsOf(grid, r.batch), cells = Object.keys(r.goals), lists = wroteLists(book);
      const left = (book?.rows ?? []).flatMap(x => ((x as { left?: { cell?: unknown }[] }).left ?? []).flatMap(l => typeof l.cell === 'string' ? [l.cell] : []));
      return { batch: r.batch, endedAt: Date.parse(r.end!.at), past: [...new Set([...book?.past ?? [], ...book ? [book.at] : [], ...Object.values(book?.checks ?? {}).flatMap(c => [...c.past, ...c.host ? [c.host] : []])])], money: null, proposals, cells, ...(lists ? { lists: true as const } : {}),
        // A list is at its end when it is locked; a measured cell also when the captain said why it cannot be done.
        givenUp: cells.filter(c => lists ? listed.has(c) : left.includes(c)) };
    });
    // The doors stand on seats of the conductor, like every other work, so nobody else gets that memory.
    const asking = ended.some(e => e.proposals.length), end = now + policy.door_attempts * policy.door_min * MIN; let seats: readonly { seat: string; epoch: number }[] = [];
    if (asking) { seats = await renewSeats(d, DOOR, DOOR); if (seats.length < policy.door_concurrency) seats = [...seats, ...(await lendSeats(p.fresh(), DOOR, { batch: DOOR, want: policy.door_concurrency - seats.length, until: end, without: ended.flatMap(e => e.past).map(residenceOf) })).seats]; }
    const hosts = seats.flatMap(s => seatHost(p.fresh(), s.seat, s.epoch) ?? []);
    const doors = p.doors?.(() => hosts) ?? liveDoors({ dir, repo: p.repo, stampRoot: p.stampRoot, evidenceOf, hosts: () => hosts });

    const fleet = ask('the paid servers', p.fleet, null), hour = fleet ? fleet.workers.filter(w => !w.endedAt).reduce((n, w) => n + w.hourlyUsd, 0) : null, day = fleet ? p.daySpend(fleet, new Date(now)) : null;
    const head = spawnSync('git', ['-C', p.repo, 'rev-parse', 'refs/remotes/origin/main^{commit}'], { encoding: 'utf8', timeout: MIN }), main = head.status === 0 ? head.stdout.trim() : '';
    const bookFile = join(p.root, 'green-command-step/book.json'), book = ask<{ step: number; changedAt: number } | null>('the step book', () => existsSync(bookFile) ? JSON.parse(readFileSync(bookFile, 'utf8')) as { step: number; changedAt: number } : { step: 1, changedAt: 0 }, null);
    // A false cell on the lowest step has nowhere to go down to: a person says why it happened by setting the width again.
    const lastFalse = Math.max(0, ...(done ?? []).filter(o => o.false.length).map(o => o.endedAt)), answered = values?.width && Date.parse(values.width.setAt) > lastFalse ? values.width.why : null;
    const tried = new Map<string, number>(); for (const o of done ?? []) for (const c of o.cells) if (!o.stamped.includes(c) && !(o.proposed.length === 0 && o.finished.includes(c))) tried.set(c, (tried.get(c) ?? 0) + 1);
    let brain: boolean | null = null; const room = (): boolean => brain ??= d.ports.hosts(d.policy.placement.purpose).some(h => { try { return !d.ports.accountPin(h).wait; } catch { return false; } });
    const startFacts = (branch: Branch): StartFacts => ({ stepMax: steps.length, valuesError: missing.find(m => m.startsWith('operating values')) ?? null, ledgerError: missing.filter(m => !m.startsWith('operating values')).join(', ') || null, hourSpent: hour, daySpent: day, runningCost: 0, nextCost: 0, hourLimit: policy.hour_usd, dayLimit: policy.day_usd, hqLoad: p.load(), maxLoad: policy.hq_load, brainRoom: room(), branch, falseAtFloor: book?.step === 1 && lastFalse > 0 && !answered, cause: answered });
    const proven = ask('the book of the scene proofs', () => readVerifyBook(p.root).outcomes, []);
    const got = await runGreenCommand({
      root: p.root, now: p.now, width: policy.width, steps, ended: () => ended, doors, doorPolicy: { doors: policy.door_concurrency, attempts: policy.door_attempts, doorMs: policy.door_min * MIN, cells: policy.door_cells },
      state: () => { if (missing.length) throw new Error(missing.join(', ')); if (!main) throw new Error('the commit of main'); return readGreenState({ repo: p.repo, main, stateRoot: p.root, stampRoot: p.stampRoot, memory: join(grid, 'green-memory'), board: () => board, locked: p.locked, prs: join(grid, 'green-prs.json'), prsMaxMs: policy.prs_min * MIN, measures: policy.holds_measure }, now); },
      history: { step: 1, changedAt: 0, outcomes: [...done ?? [], ...proven], lowered: [], lost: fleet ? lostAtOnce(fleet) : [] }, policy: { sample: policy.steps[String(book?.step ?? 1)]?.sample ?? 1, share: policy.share, stepMax: steps.length },
      taken: { ...(last ? { last } : {}), captains: p.captains ?? policy.captains, running: (rows ?? []).filter(r => !r.end).map(r => Object.keys(r.goals)), measuring: [...busy ?? [], ...over.flatMap(r => Object.keys(r.goals)), ...[...tried].filter(([, n]) => n >= TRIES).map(([c]) => c)],
        make: names => { const made = makeGreenChunk({ repo: p.repo, stateRoot: p.stampRoot, base: main, batch: 'look', captain: 'look', places: 1, names, busy: [], locked, evidenceOf, now: Object.fromEntries(names.flatMap(n => nowRows.has(n) ? [[n, nowRows.get(n)!]] : [])) }); return { cells: made.chunk.envelopes.flatMap(e => e.measurement?.locked.map(c => c.cell) ?? []), omitted: made.omitted }; } },
      startFacts,
    });
    // The way by the scene needs the board and main, not the stamps: it starts on an empty store. Without the board nothing can be told from nothing, so its doors wait.
    let outcome = 'ok' as ReturnType<typeof preparedOutcome>;   // a round that prepared nothing while cells wait is never «ok»
    const verifyRound = async (step: number): Promise<(VerifyLine | { why: string }) & { prepared?: PrepareLine | { why: string } }> => {
      if (!main || missing.length) return { why: `cannot read: ${missing.join(', ') || 'the commit of main'}` };
      const chosen = widthStep(steps, policy.width, step), no = mayStart({ ...startFacts('stale-stamp'), maxLoad: policy.prove_hq_load }), most = no ? 0 : chosen?.chunks ?? 0, organs = new Map(got.organs), size = Math.min(policy.prove_cells, chosen?.cells ?? 0);
      // First what every yellow cell needs next. A fault here is said, and the measuring goes on with what it can see itself.
      let doorsNow = most, view: ProofView | undefined, ready: ReadonlySet<string> | undefined, prepared: PrepareLine | { why: string };
      const tests = (): MainTests | null => { try { return p.mainTests ? JSON.parse(readFileSync(p.mainTests, 'utf8')) as MainTests : null; } catch { return null; } };   // without it no such cell is closed
      try {
        const looked = tests(), seen = view = proofView({ board, repo: p.repo, main, stampRoot: p.stampRoot }), prepareBook = readPrepareBook(p.root), verifyBook = readVerifyBook(p.root), needs = readNeeds({ board, view: seen, repo: p.repo, main, organ: cell => organs.get(cell) ?? '', aside: { ...verifyBook.aside, ...Object.fromEntries(Object.entries(prepareBook.people).map(([cell, x]) => [cell, { why: x.why, mark: x.mark }])) }, live: policy.prepare_live, now, tests: looked, redRests: (cell, state) => redRests(verifyBook, cell, state, now, { doorMs: policy.prove_door_min * MIN, asideMs: policy.aside_hours * 60 * MIN }) });
        const bodies = p.prepare?.(join(grid, 'green-prepare'), main) ?? { does: [] as readonly Need[], start: () => { throw new Error('no body'); }, said: () => ({ answers: [] }) }, closed = mayStart({ ...startFacts('new-scene'), maxLoad: policy.prove_hq_load }), shut = !chosen ? 'width stops new chunks' : closed ?? ('shut' in bodies ? bodies.shut : undefined);
        ready = new Set(needs.filter(c => c.need === 'measure').map(c => c.cell));
        const work = needs.filter(c => bodies.does.includes(c.need) && !(c.need === 'measure' && c.product)).length, places = sharePlaces(ready.size, { low: policy.stock_low, high: policy.stock_high }, { measure: most, prepare: shut ? 0 : Math.min(policy.prepare_places, Math.ceil(work / policy.prepare_cells)) }); doorsNow = places.measure;
        // The hands first: what they found ended is known when the cells are looked at. A fault here does not stop the preparing.
        let handsWhy = '';
        if (p.hands) try {
          const line = await runGreenHands(p.root, p.hands({ main, view: seen, board, needs, cards: handCards(readPrepareBook(p.root), needs, readCards(p.root)), elsewhere: () => busy ?? [], minutes: policy.hands_goal_min, fleet: p.fresh() }), { goals: policy.hands_goals, ...(shut ? { shut } : {}), round: policy.hands_round, cells: policy.hands_cells, shared: policy.hands_shared, readFirst: policy.hands_read_first, read: policy.hands_read, doorMs: policy.hands_door_min * MIN, landMs: policy.hands_land_hours * 60 * MIN });
          handsWhy = line.why;
        } catch (e) { handsWhy = said(e); }
        const hands = readHandsBook(p.root);
        // An ended PR is routed to the ordinary close preparation, not sent back to triage.
        closeEndedNeeds(needs, hands);
        const handled = [...hands.goals.flatMap(g => g.cells), ...hands.waiting.map(t => t.cell)];
        prepared = await runGreenPrepare(p.root, { ...bodies, tests: looked?.at ?? 0, hands: cell => handsOn(hands, cell), now: p.now, cells: () => needs, elsewhere: () => [...busy ?? [], ...handled], others: policy.prepare_others }, { places: places.prepare, ...(shut ? { shut } : {}), cells: policy.prepare_cells, turns: policy.prepare_turns, bundleMs: policy.prepare_min * MIN, resultMs: policy.prepare_result_min * MIN }); if (handsWhy) prepared = { ...prepared, hands: handsWhy };
        outcome = preparedOutcome(prepared, !places.prepare);
      } catch (e) { prepared = { why: said(e) }; outcome = preparedOutcome(prepared, false); }
      const dir = join(grid, 'green-verify'), rounds = p.verify?.(dir) ?? liveVerifyDoors({ dir, version: p.version, repo: p.repo, stampRoot: p.stampRoot, board: p.board });
      let held: readonly { seat: string; epoch: number; residence: string }[] = [], loans: readonly (Loan | Behind)[] = [], unread = '';
      try { const all = readLoans(p.stampRoot); loans = [...all.open, ...all.behind].filter(l => l.version === p.version); } catch (e) { unread = `the signatures without a new run cannot be read (${said(e)})`; }   // the yellow cells go on
      const judged = judgeWords(p.root);
      // The holds that stand now, by cell. Unreadable = the same word for every cell: nothing looks new, and nothing is lost.
      const holdsNow = new Map<string, string[]>(); try { for (const h of activeHolds(readHolds(p.root, new Date(now)), new Date(now))) for (const cell of h.cells) holdsNow.set(cell, [...holdsNow.get(cell) ?? [], h.id]); } catch { holdsNow.clear(); }
      const isHeld = (cell: string): boolean => holdsNow.has(cell) || holdsNow.has('*'), review = 'review' in rounds ? (rounds as ReturnType<typeof liveVerifyDoors>).review : undefined;
      const line = await runGreenVerify(p.root, { ...rounds, ...(review ? { reviews: { waits: () => reviewWaits({ root: p.root, board, held: isHeld }), again: askedAgain(p.root), open: review } } : {}), now: p.now, elsewhere: () => busy ?? [], cells: () => verifyCells({ board, repo: p.repo, main, stampRoot: p.stampRoot, organ: cell => organs.get(cell) ?? '', proposals: readPrepareBook(p.root).proposals, loans, judge: judged, holds: cell => [...holdsNow.get(cell) ?? [], ...holdsNow.get('*') ?? []].sort().join(','), ...(view ? { view } : {}), ...(ready ? { ready } : {}) }),
        hosts: async rest => {
          held = await renewSeats(p.fresh(), PROVE, PROVE);
          // A server that lost a whole door for a reason of its own gives its seat back, and the next seat is asked for elsewhere.
          const tired = rest.map(residenceOf), back = held.filter(s => tired.includes(s.residence));
          if (back.length) { await returnSeats(p.fresh(), PROVE, back); held = held.filter(s => !back.includes(s)); }
          if (held.length < doorsNow) held = [...held, ...(await lendSeats(p.fresh(), PROVE, { batch: PROVE, want: doorsNow - held.length, until: now + policy.prove_door_min * MIN, without: tired })).seats];
          return held.flatMap(s => seatHost(p.fresh(), s.seat, s.epoch) ?? []);
        } }, { doors: doorsNow, ...(no ? { shut: no } : {}), cells: size, readers: mayStart(startFacts('new-scene')) ? 0 : policy.readers, reviews: mayStart(startFacts('new-scene')) ? 0 : policy.cell_reviews ?? 0, attempts: policy.verify_attempts, doorMs: policy.prove_door_min * MIN, hostRestMs: policy.prove_host_rest_min * MIN, cellMs: policy.prove_cell_min * MIN, readMs: policy.read_min * MIN, asideMs: policy.aside_hours * 60 * MIN });
      // Seats stay while a door stands on them.
      if (!line.proving) await returnSeats(p.fresh(), PROVE, lentRows(readLedger(p.fresh())).filter(s => s.captain === PROVE)); else if (!held.length) await renewSeats(p.fresh(), PROVE, PROVE);
      return { ...line, why: [unread, line.why].filter(Boolean).join(' · '), prepared };
    };
    const scenes = await verifyRound(got.step.step);
    if (asking && !got.pending.length) await returnSeats(p.fresh(), DOOR, lentRows(readLedger(d)).filter(s => s.captain === DOOR));
    return { outcome, ...(outcome === 'error' ? { error: `no cell is prepared: ${scenes.prepared?.why ?? ''}` } : {}), step: got.step.step, move: got.step.move, chunks: got.plan.chunks.map(c => ({ branch: c.branch, organ: c.organ, cells: c.cells.length })), judging: got.pending, why: got.plan.why, held: got.plan.held, scenes };
  } finally { free(); }
}
