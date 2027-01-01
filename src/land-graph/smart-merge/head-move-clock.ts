// CLASH-LINE-OWN-CLOCK. S: a check server solves a clash in one or two minutes. C: only the land tick collected the answers and handed out the
// next ones, and that tick walks every open pull request: 12-25 it came round four times in five hours, so sixteen clashes were tried while
// 737 waited. Held pull requests were never tried at all. Q: who keeps the line of clashes moving? A: this short tick, rung by the desk as
// soon as a solve ends and at the latest every few minutes. The land tick leaves the line alone while this one is alive, and takes it back
// when it is not. Observation: head-moves-tick.json, head-moves.jsonl. Decision: smart-merge-graph.yaml. Recovery: the land tick.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import type { LandDeps, PrInfo } from '../land-graph.js';
import { loadSmartMergeGraphPolicy } from './live.js';
import { eligibleMove, endOf, handoffFailed, history, linkHeadMoveCell, queueHeadMoves } from './head-move.js';
import { finisherCandidates } from '../finisher-desk.js';
import { planRepairCells, OTHER_BOARD } from '../repair-cell.js';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { guardedClash } from './server-brains.js';
import { SIDES_CLASH } from './body.js';
import { debug } from '../../debug/log.js';
import { noteClashHour } from './clash-hour.js';
import { measureClashes, sizeRank } from './clash-size.js';
import { fileReviewLedgerStore, projectReviewLedger, reviewSubject } from '../../kit/stage-ledger/review.js';
import { openCore } from '../../kit/review-loop/proof.js';
import { rowLive } from '../../kit/ops-values/index.js';
import { resolveOpsValues } from '../../kit/ops-values/reader.js';

/** The line of moved heads has one hand at a time: the short clock's or the land tick's. */
export const HEAD_MOVE_LOCK = 'head-moves-tick.lock';
const stamp = (root: string): string => join(root, 'land-graph', 'head-moves-tick.json');
/** Did this clock hand out lately? Unreadable, old, from the future, or a turn that had no list to hand out from = no, and the land tick does
 *  the work itself. */
const workedAt = (root: string): number => { try { return Date.parse((JSON.parse(readFileSync(stamp(root), 'utf8')) as { workedAt?: string }).workedAt ?? ''); } catch { return NaN; } };
export function headMoveClockAlive(root: string, now: number, aliveMin = loadSmartMergeGraphPolicy().headMoveClockAliveMin): boolean {
  const age = now - workedAt(root);
  return age > -60_000 && age < aliveMin * 60_000;
}

/** The list to hand out from · null = it is older than the policy allows. Its age counts, not whether a newer one is being read. */
export const clashList = <T>(snap: { readonly prs: readonly T[]; readonly fetchedAt: number }, now: number, maxMin = loadSmartMergeGraphPolicy().headMoveListMaxMin): readonly T[] | null =>
  now - snap.fetchedAt < maxMin * 60_000 ? snap.prs : null;

/** Why this pull request is not solved now · null = it may be. A hold keeps it from landing, not from being solved, unless its reason says
 *  the work itself is not wanted; and nobody may have pushed to it lately. The hold stays. */
export function moveVeto(o: { veto(holds: Record<string, { reason: string; by: string }>): string | null; holds: Record<string, { reason: string; by: string }>; pr: PrInfo;
  /** when the head was committed, ms · null = unreadable */ headAt(head: string): number | null; now: number }): string | null {
  const why = o.veto(o.holds), hold = o.holds[String(o.pr.number)];
  if (!why || !hold) return why;
  const { [String(o.pr.number)]: _own, ...others } = o.holds;
  const beside = o.veto(others);
  if (beside) return beside;
  const policy = loadSmartMergeGraphPolicy();
  if (policy.headMoveHeldNever.some(w => hold.reason.toLowerCase().includes(w.toLowerCase()))) return why;
  const at = o.headAt(o.pr.head);
  return at !== null && o.now - at >= policy.headMoveHeldQuietMin * 60_000 ? null : why;
}

export interface HeadMoveTick { readonly at: string; /** pull requests whose repair could not be started: a person looks at them */ readonly needsPerson?: readonly number[]; /** how long this turn took, ms */ readonly tookMs?: number; /** the headquarters is busy, or turns are slow, since */ readonly busySince?: string; /** this turn was left out, so the next one works */ readonly rested?: true; /** the last turn that had a list and a main to hand out from */ readonly workedAt?: string; readonly collected: number; readonly submitted: number; readonly inFlight: number; readonly waiting: number; readonly waitingByRank?: { readonly reviewed: number; readonly ready: number; readonly held: number; readonly draft: number }; readonly listAt?: string; readonly errors: readonly string[]; readonly skipped?: string }
export interface HeadMoveTickIo { /** Pinned local repository for main history. */ git?: GitRun; /** the 5-minute load of this host */ load5?(): number; /** the open pull requests, with GitHub's word on each clash · null = that word is too old */ /** conflict blocks between main and a head · null = unreadable */ blocks?(main: string, head: string): number | null; prs(): { prs: PrInfo[]; fetchedAt: number } | null; main(): string | null; headAt(head: string): number | null; finish(d: LandDeps, job: Parameters<NonNullable<NonNullable<LandDeps['finisherDesk']>['ackHeadMove']>>[0]): Promise<void> }

export const lastTick = (root: string): HeadMoveTick | null => { try { return JSON.parse(readFileSync(stamp(root), 'utf8')) as HeadMoveTick; } catch { return null; } };

const HISTORY_READ = { timeoutMs: 10_000, env: { GIT_NO_LAZY_FETCH: '1' } }; // not-policy: help for a repairer is worth ten seconds, not a round
/** The commit of main that took the line out, for the repairer. It is help, not a condition: when git cannot name one, the repair starts all the same and is
 *  told how to look. (A reason to stop here kept the finished job on the desk, and its place taken, turn after turn.) One history call per file. */
function removalOf(git: GitRun, main: string | null | undefined, head: string, path: string, lines: readonly string[]): string {
  const unknown = `not named here · look with: git log -p -S '<the old line>' origin/main -- ${path}`;
  const base = main ? git(['merge-base', main, head], HISTORY_READ) : null;
  if (!main || !base || base.status !== 0) return unknown;
  // Pickaxe must search the base version, not the branch's rewritten line (which main never had).
  const diff = git(['diff', '--no-ext-diff', '--unified=0', base.stdout.trim(), head, '--', path], HISTORY_READ);
  if (diff.status !== 0) return unknown;
  const old = diff.stdout.split(/^@@ .*@@.*$/mu).slice(1).filter(h => h.split('\n').some(l => l.startsWith('+') && lines.includes(l.slice(1).trim())))
    .flatMap(h => h.split('\n').filter(l => l.startsWith('-') && !l.startsWith('---')).map(l => l.slice(1)));
  const line = old.sort((a, b) => b.trim().length - a.trim().length)[0]; // the longest one says most about its place
  if (!line?.trim()) return unknown;
  // Main took it out after the branch began, so only that part is searched. The headquarters holds a partial clone: a content that is not here is not
  // fetched inside the landing clock, and the search has an end.
  const found = git(['log', '--format=%H%x09%s', '-p', '--no-ext-diff', '-1', '-S', line, `${base.stdout.trim()}..${main}`, '--', path], HISTORY_READ);
  const [header = '', ...patch] = found.status === 0 ? found.stdout.split('\n') : [];
  const [commit = '', subject = ''] = header.split('\t', 2);
  if (!/^[0-9a-f]{40}$/u.test(commit) || !patch.some(l => l === `-${line}`)) return unknown;
  const pr = /#(\d+)/u.exec(subject)?.[1];
  return `${commit}${pr ? ` · PR #${pr}` : ' · PR not named in commit subject'} · ${subject}`;
}

/** Complete the handoff before acknowledging the result, so a failed board write is retried. */
export async function handoffRemovedLines(d: LandDeps, want: PrInfo, observed: number, git: GitRun, now: number): Promise<void> {
  const row = endOf(d.stateRoot, want, observed);
  if (row?.event !== 'clash' || row.why !== SIDES_CLASH) return;
  const current = await d.prNow(want.number);
  if (!current || current.head !== want.head || current.state !== 'OPEN') return;
  const hold = (await import('../land-graph.js')).readHolds(d.stateRoot)[String(want.number)];
  if (hold && loadSmartMergeGraphPolicy().headMoveHeldNever.some(w => hold.reason.toLowerCase().includes(w.toLowerCase()))) return;
  const said = row.said ?? '', path = /^(.*?): the branch changes lines that main removed\./u.exec(said)?.[1];
  if (!path) return void debug.log('smart-merge-graph', 'removed-lines-no-path', { pr: want.number, said: said.slice(0, 200) }, { level: 'warn' }); // not-policy: length of a log value
  // a long text is cut in the record, so its end is not a condition
  const lines = (/The lines: ([\s\S]*?)(?:\. Keep the branch's change|$)/u.exec(said)?.[1] ?? '').split(' ⏎ ').filter(Boolean);
  if (guardedClash([path]).length || /customer|고객/iu.test(path)) return; // sensitive files require a person, not an automatic repair
  const removal = removalOf(git, row.main, want.head, path, lines);
  const marker = `removed-line handoff ${want.head}:`;
  const evidence = `${marker}\n${row.said}\nmain removal: ${removal}`;
  const rc = d.repairCell;
  if (!rc) throw Error('repair board unavailable');
  const board = rc.board();
  if (!board) throw Error('repair board unavailable');
  const policy = rc.policy(), id = `${policy.cell.idPrefix}${want.number}`, existing = board.items?.get(id);
  if (board.ids.has(id)) {
    if (!existing) throw Error(`repair cell ${id} cannot be read`);
    if (!existing.body?.includes(marker)) {
      if (!rc.promote) throw Error('repair board cannot update cell');
      rc.promote(board.version, existing, `${existing.body ?? ''}\n\n${evidence}\n${policy.classes[SIDES_CLASH] ?? ''}`);
    }
  } else {
    const plan = planRepairCells([{ pr: current, cls: SIDES_CLASH, why: evidence, finisher: null }], [], board.ids, policy, undefined, board.items)[0];
    if (!plan || plan.kind !== 'add') throw Error(`repair cell not planned: ${plan?.kind === 'skip' ? plan.why : 'policy missing'}`);
    try { rc.add(board.version, plan.input); }
    catch (e) { if (!OTHER_BOARD.test(String(e))) throw e; rc.add(board.version, plan.input, { reuse: true }); }
  }
  linkHeadMoveCell(d.stateRoot, row, id, now);
}

/** Since when the headquarters is loaded or a turn takes too long, ms · undefined = it is not. A rested turn says nothing about the time it takes. */
function busySince(last: HeadMoveTick | null, load5: number, now: number, p: { headMoveBusyLoad: number; headMoveSlowSec: number; headMoveBusyMin: number }): number | undefined {
  if (load5 <= p.headMoveBusyLoad && (last?.tookMs ?? 0) <= p.headMoveSlowSec * 1000) return undefined;
  // a clock that stood still in between knows nothing about that time: the ten minutes begin again
  const since = Date.parse(last?.busySince ?? ''), gap = now - Date.parse(last?.at ?? '');
  return since <= now && gap >= 0 && gap <= p.headMoveBusyMin * 60_000 ? since : now;
}
/** One turn: take the answers that are back, hand out the free places. */
export async function tickHeadMoves(d: LandDeps, io: HeadMoveTickIo): Promise<HeadMoveTick> {
  const land = await import('../land-graph.js'), now = d.now().getTime(), errors: string[] = [];
  const row = (o: Partial<HeadMoveTick>): HeadMoveTick => ({ at: new Date(now).toISOString(), collected: 0, submitted: 0, inFlight: 0, waiting: 0, errors, ...o });
  const desk = d.finisherDesk;
  if (d.mode !== 'live' || d.dry || !desk?.submitHeadMove) return row({ skipped: 'landing is not live here' });
  const release = land.acquireLock(d.stateRoot, now, undefined, HEAD_MOVE_LOCK);
  if (!release) return row({ skipped: 'another turn is at work' });
  const write = (out: HeadMoveTick): HeadMoveTick => { const tmp = `${stamp(d.stateRoot)}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(out) + '\n'); renameSync(tmp, stamp(d.stateRoot)); return out; };
  try {
    // CLASH-CLOCK-RESTS: this clock does not wait at the start gate, so it steps back by itself while the headquarters is busy: every other turn
    const policy = loadSmartMergeGraphPolicy(), before0 = lastTick(d.stateRoot), busy0 = busySince(before0, (io.load5 ?? (() => loadavg()[1] ?? 0))(), now, policy);
    if (before0 && busy0 !== undefined && now - busy0 >= policy.headMoveBusyMin * 60_000 && !before0.rested)
      return write({ ...before0, at: new Date(now).toISOString(), collected: 0, submitted: 0, errors, busySince: new Date(busy0).toISOString(), rested: true, skipped: 'the headquarters is busy: every other turn' });
    let collected = 0;
    for (const job of desk.collectHeadMoves?.() ?? []) {
      try {
        if (job.result?.solverOutcome === 'no-brain-road') {
          const p = finisherCandidates(job)[0]?.pr;
          if (p) (await import('./head-move.js')).returnHeadMove(d.stateRoot, p, Number(job.params.observed), now);
        } else if (job.result?.solverOutcome === 'not-measured') {
          const p = finisherCandidates(job)[0]?.pr;
          if (p) (await import('./head-move.js')).notMeasuredHeadMove(d.stateRoot, p, Number(job.params.observed), now);
        } else await io.finish(d, job);
        const want = finisherCandidates(job)[0]?.pr;
        if (want) try { await handoffRemovedLines(d, want, Number(job.params.observed), io.git ?? gitAt(process.cwd()), now); } catch (e) {
          // a short outage of the board is waited for, not for ever: the job would keep its place turn after turn
          if (!handoffFailed(d.stateRoot, want, Number(job.params.observed), String(e), now)) throw e;
          errors.push(`#${want.number} needs a person: ${String(e)}`.slice(0, 300)); // not-policy: length of one error line
        }
        desk.ackHeadMove?.(job); collected++;
      } // the row and its repair are settled before the receipt is acknowledged
      catch (e) { errors.push(`head-move ${job.key}: ${String(e)}`.slice(0, 300)); } // not-policy: length of one error line
    }
    try { noteClashHour(d.stateRoot, () => history(d.stateRoot), now); } catch (e) { errors.push(`clash-hours: ${String(e)}`.slice(0, 300)); } // not-policy: length of one error line
    const free = desk.headMoveRoom?.() ?? Infinity, before = desk.headMoves?.() ?? [], moving = new Set(before);
    // CLASH-SHORT-TURN: every place is taken, so the list of pull requests is not read for nothing; the clock is at work all the same
    if (free <= 0) return write(row({ tookMs: Math.max(0, d.now().getTime() - now), ...(busy0 === undefined ? {} : { busySince: new Date(busy0).toISOString() }), collected, inFlight: before.length, waiting: before0?.waiting ?? 0, ...(before0?.waitingByRank ? { waitingByRank: before0.waitingByRank } : {}), ...(before0?.listAt ? { listAt: before0.listAt } : {}), workedAt: new Date(now).toISOString() }));
    // The list itself is one shared answer of GitHub, kept for minutes: the order needs all of it. What costs is git, asked once for each pull
    // request; that is asked of the front only (queueHeadMoves, `free`).
    const snapshot = io.prs(), prs = snapshot?.prs, main = io.main();
    let waiting = 0, waitingByRank: HeadMoveTick['waitingByRank'];
    if (prs && main) {
      const holds = land.readHolds(d.stateRoot), boarded = land.trainBoardedClaims(land.readTrainLedgerTail(d.stateRoot, 4000)); // not-policy: the land tick reads the same tail
      const landing = new Set([...desk.open(), ...(d.desk?.open() ?? []).map(j => j.pr)]);
      const order = headMoveOrder(d), rank = headMoveRank(d.stateRoot, now);
      const busy = (p: PrInfo): boolean => boarded.has(p.number) || landing.has(p.number) ||
        !!(p.headMove !== 'CONFLICTING' ? land.vetoFor(d, holds, p) : moveVeto({ veto: h => land.vetoFor(d, h, p), holds, pr: p, headAt: io.headAt, now }));
      const latest = new Map(history(d.stateRoot).map(r => [r.pr, r])), held = (p: PrInfo): boolean => !!holds[String(p.number)];
      const line = prs.filter(p => (eligibleMove(p, true) || (eligibleMove(p, true, true) && order.green(p))) && rank.wanted(p) && !(latest.get(p.number)?.head === p.head && latest.get(p.number)?.cell));
      const count = (f: (p: PrInfo) => boolean): number => line.filter(f).length;
      waiting = line.length;
      waitingByRank = { reviewed: count(p => !p.draft && !held(p) && rank.category(p) === 0), ready: count(p => !p.draft && !held(p) && rank.category(p) === 1), held: count(p => !p.draft && held(p)), draft: count(p => p.draft) };
      // CLASH-LINE-ORDER (DIRECTOR 12-26 13:40): what may land now goes first (reviewed, then the others), then the held, then drafts; in each of
      // them a head nobody tried goes before one that was refused already
      const tried = (p: PrInfo): number => { const r = latest.get(p.number); return r?.head === p.head && r.event !== 'queued' ? 1 : 0; };
      const place = (p: PrInfo): number => { const o = rank.order(p); return (o === 0 || p.draft || !held(p) ? o : o + HELD_BEHIND) * 2 + tried(p); };
      // what may land goes first, a held one after it; among them the smallest clash, then the board (CLASH-EASY-FIRST)
      const sizes = io.blocks ? measureClashes(d.stateRoot, line.map(p => p.head), h => io.blocks!(main, h), policy.headMoveSizeSec * 1000) : {};
      queueHeadMoves(d.stateRoot, prs.filter(p => !p.draft || !p.headMove || rank.wanted(p)), now, moving, busy, desk.submitHeadMove, main, order.green, p => sizeRank(sizes, p.head) * BOARD_RANKS + order.priority(p) , free, place, true);
    }
    const inFlight = desk.headMoves?.().length ?? 0;
    const last = workedAt(d.stateRoot), worked = prs && main ? now : last;
    const latest = new Map(history(d.stateRoot).map(r => [r.pr, r])), needsPerson = (prs ?? []).filter(p => { const r = latest.get(p.number); return r?.head === p.head && !!r.needsPerson; }).map(p => p.number);
    const out = row({ ...(needsPerson.length ? { needsPerson } : {}), tookMs: Math.max(0, d.now().getTime() - now), ...(busy0 === undefined ? {} : { busySince: new Date(busy0).toISOString() }), collected, submitted: Math.max(0, inFlight - before.length), inFlight, waiting, ...(waitingByRank ? { waitingByRank } : {}), ...(prs && main ? { listAt: new Date(snapshot!.fetchedAt).toISOString() } : {}), ...(Number.isFinite(worked) ? { workedAt: new Date(worked).toISOString() } : {}),
      ...(!prs ? { skipped: 'the list of open pull requests is too old' } : !main ? { skipped: 'main could not be read' } : {}) });
    return write(out);
  } finally { release(); }
}

const BOARD_RANKS = 4, HELD_BEHIND = 2, DRAFT_LAST = 5; // not-policy: the board ranks below, and the places of the classes in one line: 0 named, 1-2 free, 3-4 held, 5 draft
/** Which clash first: a green one, then by its cell's place on the board. */
export function headMoveOrder(d: Pick<LandDeps, 'repairCell' | 'cellLink' | 'receipt' | 'stateRoot'>): { green(p: PrInfo): boolean; priority(p: PrInfo): number } {
  const { readGreenSmartMergeParent } = require('./body.js') as typeof import('./body.js');
  const board = (() => { try { return d.repairCell?.board(); } catch { return null; } })();
  return {
    priority: p => {
      const cell = d.cellLink?.(p), at = cell ? board?.items?.get(cell.id)?.priority : undefined;
      return at === 'P0' ? 0 : at === 'P1' ? 1 : at === 'P2' ? 2 : 3; // not-policy: board priority sort ranks
    },
    green: p => {
      const parent = existsSync(join(d.stateRoot, 'land-graph')) ? readGreenSmartMergeParent(join(d.stateRoot, 'land-graph'), p.number, p.head) : null;
      const r = d.receipt(p.number, p.head) ?? (parent ? d.receipt(p.number, parent) : null);
      return !!r && !r.red && !r.disagreeingGreenHost;
    },
  };
}

/** One ledger read per turn. A current-head result supersedes any carried result. */
export function headMoveRank(root: string, now: number): { /** 0 = reviewed without a must left, 1 = not */ category(p: PrInfo): number; order(p: PrInfo): number; /** a draft is solved only when its review is clear: it cannot land yet, and a review may still turn it down */ wanted(p: PrInfo): boolean } {
  let entries: ReturnType<typeof projectReviewLedger>['entries'] | undefined;
  try { const read = fileReviewLedgerStore(root).read(); if (read.ok) entries = projectReviewLedger(read.rows).entries; } catch { /* no review advantage */ }
  let first: number[] = [];
  try {
    const resolved = resolveOpsValues(root);
    const row = !resolved.unreadable && resolved.rows.find(r => r.key === 'smart-merge-graph.yaml#head_move_first' && r.until !== null && rowLive(r, now));
    if (row && typeof row.value === 'string' && /^(?:\s*\d+\s*)(?:,\s*\d+\s*)*$/.test(row.value))
      first = row.value.split(',').map(Number).filter(n => Number.isSafeInteger(n) && n > 0);
  } catch { /* an unreadable override changes nothing */ }
  const cache = new Map<number, number>();
  const classify = (p: PrInfo): number => {
    const { readSmartMergeReceipt } = require('./body.js') as typeof import('./body.js');
    const receipt = readSmartMergeReceipt(join(root, 'land-graph'), p.number, p.head);
    const parent = receipt?.pr === p.number && receipt.headAfter === p.head && receipt.status === 'merged' &&
      Array.isArray(receipt.resolutions) && receipt.resolutions.length === 0 ? receipt.headBefore : undefined;
    const current = entries?.get(reviewSubject(p.number, p.head));
    const e = current ?? (parent ? entries?.get(reviewSubject(p.number, parent)) : undefined);
    if (!e || !e.reviewed || !['result', 'consumed'].includes(e.state) || e.failed || e.gap || e.invalidFindings) return 1;
    const clear = e.findings ? e.coreClear === true && openCore(e).length === 0 :
      ['pass', 'warn'].includes((e.verdict ?? '').toLowerCase()) && e.must.length === 0;
    return clear ? 0 : 1;
  };
  const category = (p: PrInfo): number => {
    const known = cache.get(p.number); if (known !== undefined) return known;
    const result = classify(p); cache.set(p.number, result); return result;
  };
  const named = (p: PrInfo): boolean => first.includes(p.number);
  return { category, order: p => named(p) ? 0 : p.draft ? DRAFT_LAST : 1 + category(p), wanted: p => !p.draft || named(p) || category(p) === 0 };
}
