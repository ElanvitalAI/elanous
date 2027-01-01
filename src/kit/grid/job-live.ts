// CAPTAIN-SPREADS-GRIDS at HQ: runJob (./job.ts) with the carrying HQ has, and UNION-PROVES-THREE-REAL-JOBS: the three real jobs of a step.
// S: #59737 brought the counting of three jobs. C: nothing ran a job, so every step waited for a person. Q: how is a step tried by one command? A: the
// jobs and their hidden checks stand in graphs/grid/trials/three-jobs.yaml; each is run by the captain as it is, checked on a server, and written down.
// Observe = rows `union-job` · `union-trial` · `union-step` (union-receipts.jsonl) · judge = hidden checks, the step before · recover = one failure begins the three again.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { liveDeps } from '../fleet-conductor/graph-nodes.js';
import { liveSeedRepair } from '../fleet-conductor/light-repair.js';
import { lendSeats, returnSeats, seatHost } from '../fleet-conductor/seat-lease.js';
import { appendReceiptRow, readReceiptRows } from '../receipt/index.js';
import { defaultGraphsDir } from '../../self-implement/graphs-dir.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { joinMain } from './captain-live.js';
import type { CarryBook, CarryPorts } from './carry.js';
import { carryChunk, livePorts } from './carry-live.js';
import { rightPlaces, wrongQuote } from './evidence.js';
import { envelopeId, parseEnvelope, type WorkEnvelope } from './envelope.js';
import { memberPorts, startHeld, type MemberGrid, type MemberRules } from './member.js';
import { loadReadinessPolicy } from '../host-readiness/index.js';
import { nextWidth, piecesOf, runJob, type JobAsk, type JobPiece, type JobPorts, type JobRow } from './job.js';

const NOWHERE = 'no-server-yet';
const receiptsPath = (root: string): string => join(root, 'union-receipts.jsonl');
type Widths = { readonly widths: readonly number[]; readonly share: number };
const hqCheckout = (d: ReturnType<typeof liveDeps>): string => d.policy.ship.cwd.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
const freshDeps = (): ReturnType<typeof liveDeps> => liveDeps({ input: { vars: {} } });

/** The ports of a chunk whose first captain loses its server on purpose: from one moment HQ hears nothing of it any more and the machine counts as gone.
 *  The machine itself is left alone; its captain gets no lease and ends by itself. The moment = one piece finished and another open, or the minutes are over. */
export function cutPorts(live: CarryPorts, book: CarryBook, afterMin: number): CarryPorts {
  const began = live.now(), gone = (host: string): boolean => book.cut?.server === host;
  return { ...live,
    look: (host, dir, rows) => {
      if (!book.cut && (book.captains ?? 0) > 0 && host === book.at && !book.over) {
        const { pieces } = piecesOf(book), done = pieces.filter(x => x.result !== 'open').length;
        if (done < pieces.length && (done > 0 || live.now() - began >= afterMin * 60_000)) { book.cut = { server: host, finishedBefore: done }; live.save(book); }
      }
      return gone(host) ? null : live.look(host, dir, rows);
    },
    put: (host, dir, name, value) => !gone(host) && live.put(host, dir, name, value),
    ...(live.saves ? { saves: (host: string) => gone(host) ? null : live.saves!(host) } : {}),
    machineEnded: host => gone(host) || live.machineEnded?.(host) === true };
}

export function liveJobPorts(root: string, say: (row: unknown) => void, check?: JobPorts['check'], own?: { readonly ports: (live: CarryPorts, book: CarryBook) => CarryPorts; readonly roundMs: number }): JobPorts {
  const repo = hqCheckout(freshDeps());
  return {
    now: Date.now, say, ...(check ? { check } : {}),
    carry: async (chunk, o) => {
      const dir = join(root, 'loop-agents', 'grid'), file = join(dir, `${chunk.batch}.json`); mkdirSync(dir, { recursive: true });
      // The first captain comes by the handover too (../fleet-conductor/lend-chunk.ts), so a restart of this command starts nobody twice.
      if (!existsSync(file)) {
        const book: CarryBook = { batch: chunk.batch, captain: chunk.captain, at: NOWHERE, dir: `~/${NOWHERE}`, until: o.until, want: o.want, chunk, seats: [], running: {}, done: [], turn: 0, captains: 0, leaseUntil: 1,
          ...(o.apart.length ? { apart: o.apart } : {}), ...(o.without.length ? { past: o.without } : {}), ...o.had };
        writeFileSync(`${file}.tmp`, JSON.stringify(book)); renameSync(`${file}.tmp`, file);
      }
      const ask = { at: NOWHERE, dir: `~/${NOWHERE}`, batch: chunk.batch, captain: chunk.captain, want: o.want, until: o.until, chunk }, cut = o.cutAfterMin;
      return carryChunk(root, ask, say, own && (() => new Promise(ok => { setTimeout(ok, own.roundMs); /* not-policy: the wait between two rounds, member.round_sec */ })), freshDeps, own ? (r, book, save, working) => own.ports(livePorts(r, book, save, working, freshDeps), book) : cut === undefined ? undefined : (r, book, save, working) => cutPorts(livePorts(r, book, save, working, freshDeps), book, cut));
    },
    join: (one, other) => { const j = joinMain(repo, other, one); return j && !j.conflicts.length ? j.start : null; },
  };
}

type HiddenTest = { readonly test: string; readonly text: string };
type HiddenCheck = HiddenTest | { readonly file: string; readonly most_lines: number; readonly says: readonly string[] } | { readonly piece: number; readonly says?: readonly string[]; readonly in_order?: readonly string[] };
export interface TrialJob { readonly name: string; readonly pieces: readonly WorkEnvelope[]; readonly checks: readonly HiddenCheck[] }
export interface Trials { readonly base: string; readonly minutes: number; readonly jobs: readonly TrialJob[] }
export function readTrials(file = join(defaultGraphsDir(), 'grid/trials/three-jobs.yaml')): Trials {
  const raw = parse(readFileSync(file, 'utf8')) as Trials;
  if (!/^[0-9a-f]{40}$/u.test(raw?.base ?? '') || !(raw.minutes > 0) || raw.jobs?.length !== 3) throw new Error('the trials need a start commit, minutes and three jobs');
  for (const j of raw.jobs) for (const e of j.pieces) { const r = parseEnvelope(e); if (!r.ok) throw new Error(`trial ${j.name}: ${r.errors.join('; ')}`); }
  return raw;
}
type Verdict = { readonly ok: boolean; readonly why: string };
/** Checks nobody told the bodies of. `test` runs tests on a server; `show` reads a file of a commit. */
export async function hiddenCheck(job: TrialJob, head: string | null, pieces: readonly JobPiece[], p: { readonly test: (head: string, tests: readonly HiddenTest[]) => Promise<Verdict>; readonly show: (head: string, file: string) => string | null }): Promise<Verdict> {
  const says = (what: string, text: string | null | undefined, wanted: readonly string[]): string[] => text ? wanted.filter(w => !new RegExp(w, 'iu').test(text)).map(w => `${what} does not say ${w}`) : [`${what} is not there`];
  const ordered = (what: string, text: string, wanted: readonly string[]): string[] => { const at = wanted.map(w => text.search(new RegExp(w, 'iu'))); return at.every((x, i) => x >= 0 && (!i || x > at[i - 1]!)) || at.includes(-1) ? [] : [`${what} says it in another order: ${wanted.join(' → ')}`]; };
  const no: string[] = [], tests: HiddenTest[] = [];
  for (const c of job.checks) {
    if ('test' in c) tests.push(c);
    else if ('piece' in c) { const id = envelopeId(job.pieces[c.piece]!); no.push(...says(`answer ${c.piece + 1}`, pieces.find(x => x.envelope === id)?.words, [...c.in_order ?? [], ...c.says ?? []]), ...ordered(`answer ${c.piece + 1}`, pieces.find(x => x.envelope === id)?.words ?? '', c.in_order ?? [])); }
    else { const text = head && p.show(head, c.file); no.push(...says(c.file, text, c.says)); if (text && text.trimEnd().split('\n').length > c.most_lines) no.push(`${c.file} is longer than ${c.most_lines} lines`); }
  }
  if (tests.length && !head) no.push('there is no commit to test');
  else if (tests.length) { const r = await p.test(head!, tests); if (!r.ok) no.push(r.why); }
  return no.length ? { ok: false, why: no.join('; ').slice(0, 1200) } : { ok: true, why: `${job.checks.length} hidden checks hold` };
}
/** What a server does with the hidden tests: a folder of its own on the commit, the tests, a run without the server's settings, and the folder goes. */
export function hiddenTestScript(o: { readonly repo: string; readonly folder: string; readonly head: string; readonly tests: readonly HiddenTest[] }): string {
  if (!/^[0-9a-f]{40}$/u.test(o.head) || !o.tests.length || o.tests.some(t => !/^[\w./-]+\.test\.ts$/u.test(t.test) || t.test.includes('..'))) throw new Error('a hidden check needs a commit and test files');
  const bare = (path: string): string => path.replace(/^~\//u, ''), files = o.tests.map(t => `'./${t.test}'`).join(' ');
  return [`r="$HOME/${bare(o.repo)}"; d="$HOME/${bare(o.folder)}"`, 'git -C "$r" worktree remove --force "$d" 2>/dev/null', `git -C "$r" worktree add -q --detach "$d" ${o.head} && cd "$d" || exit 70`, '[ -e node_modules ] || ln -s "$r/node_modules" node_modules',
    ...o.tests.map(t => `echo ${Buffer.from(t.text).toString('base64')} | base64 -d > '${t.test}'`),
    `env -i PATH="$PATH" HOME="$HOME" bun test --timeout 60000 ${files} > "$d.out" 2>&1; s=$?`, 'tail -c 3000 "$d.out"; rm -f "$d.out"; cd "$HOME"; git -C "$r" worktree remove --force "$d"; exit $s'].join('\n');
}
/** Our tests on a commit, on a lent place of a server. */
async function testsOnServer(name: string, head: string, tests: readonly HiddenTest[]): Promise<Verdict> {
  const { policy } = freshDeps(), captain = `${name.slice(0, 60)}-check`, until = Date.now() + 20 * 60_000;   // not-policy: two short test files and the wait for a place
  let seats: Awaited<ReturnType<typeof lendSeats>>['seats'] = [];
  while (!(seats = (await lendSeats(freshDeps(), captain, { batch: captain, want: 1, until, check: true })).seats).length) {
    if (Date.now() > until - 10 * 60_000) return { ok: false, why: 'no server had a place for the hidden check' };
    await new Promise(ok => { setTimeout(ok, 60_000); });   // the wait: every place may be taken for a while
  }
  try {
    const host = seatHost(freshDeps(), seats[0]!.seat, seats[0]!.epoch); if (!host) return { ok: false, why: 'the place of the hidden check is gone' };
    const seeded = liveSeedRepair(host, { pr: 0, branch: 'grid', head } as Parameters<typeof liveSeedRepair>[1], policy, hqCheckout(freshDeps())); if (!seeded.ok) return { ok: false, why: `the joined commit did not get to a server: ${seeded.detail}` };
    const script = hiddenTestScript({ repo: policy.placement.remoteRepo, folder: `${policy.placement.remoteWork}/${captain}-${head.slice(0, 12)}`, head, tests });
    const r = spawnSync('sh', ['-c', `${policy.ship.gitSsh} "$0" "$1"`, host, 'bash -l -s'], { encoding: 'utf8', input: script, timeout: 10 * 60_000, maxBuffer: 1 << 22 });   // not-policy: two short test files
    return r.status === 0 ? { ok: true, why: 'the hidden tests are green' } : { ok: false, why: `the hidden tests ended with ${r.status}: ${String(r.stdout || r.stderr).split('\n').filter(l => /\(fail\)|rror|expect|eceived/u.test(l)).slice(0, 6).join(' | ').slice(0, 700)}` };
  } finally { await returnSeats(freshDeps(), captain, seats.map(s => ({ seat: s.seat, epoch: s.epoch }))); }
}

export const STEPS = ['captain', 'elans', 'bodies', 'grids'] as const;
export type Step = typeof STEPS[number];
export interface TrialRow { readonly kind: 'union-trial'; readonly step: Step; readonly job: string; readonly base: string; readonly at: string; readonly run: string; readonly passed: boolean; readonly why: string; readonly minutes: number; readonly doubled: number; readonly noCause: number; readonly servers: number }
export type UnionRow = { readonly kind?: string; readonly step?: string; readonly job?: string; readonly base?: string; readonly passed?: boolean; readonly minutes?: number; readonly captains?: number; readonly whole?: number; readonly ended?: number };
/** What a step adds. A step without a road to a real job says so. */
export function shapeOf(step: Step, rows: readonly UnionRow[], w: Widths, elans: number, bodies: readonly string[]): Pick<JobAsk, 'captains' | 'places' | 'want' | 'elans' | 'bodies'> {
  if (step === 'captain') return { captains: 1, places: 1, want: 0 };
  // Each step stands on the one before: elans stay when there are several captains.
  if (step === 'elans') return { captains: 1, places: 1, want: 0, elans };
  if (step === 'bodies') return { captains: 1, places: 1, want: 0, elans, bodies };
  if (step === 'grids') return { captains: nextWidth(rows, w.widths, w.share), places: 1, want: 0, elans, bodies };
  throw new Error(`the step «${step}» has no road to a real job yet`);
}
/** What real jobs of one shape brought. It opens and closes nothing: a shape is used as soon as its edge scenes are green, and real work that goes worse takes the ordinary road by itself (../fleet-conductor/lend-goals.ts). */
export interface StepResult { readonly step: Step; readonly passed: number; readonly of: number; readonly reason: string; readonly trials: TrialRow[] }
/** Runs the jobs of the trial file in the shape of a step, whatever the steps before it brought, and writes a row for each and one for the step. */
export async function proveStep(step: Step, trials: Trials, o: { readonly run: string; readonly widths: Widths; /** elans side by side = the places one residence lends */ readonly elans: number; /** kinds of bodies, the lightest first */ readonly bodies: readonly string[]; readonly now: () => number; readonly rows: () => readonly UnionRow[]; readonly add: (row: Record<string, unknown>) => void; readonly job: (ask: JobAsk, job: TrialJob) => Promise<JobRow> }): Promise<StepResult> {
  const rows = o.rows(), before = STEPS[STEPS.indexOf(step) - 1], shape = shapeOf(step, rows, o.widths, o.elans, o.bodies);
  const earlier = (job: string): number | undefined => rows.filter(r => r.kind === 'union-trial' && r.step === before && r.job === job && r.base === trials.base && r.passed).at(-1)?.minutes;
  // Side by side, each with a captain of its own: they share nothing but the servers. They are counted in the order of the file.
  const made = await Promise.all(trials.jobs.map(async (job, i): Promise<JobRow | string> => {
    try { return await o.job({ name: `${o.run}-${job.name}`, base: trials.base, envelopes: job.pieces, tries: 2, minutes: trials.minutes, ...shape, ...(step === 'grids' ? { cutAfterMin: trials.minutes / 6 } : {}), ...(step === 'bodies' && i === 0 ? { stopFirstAfterMin: trials.minutes / 12 } : {}) }, job); }
    catch (error) { return String(error).slice(0, 600); }
  }));
  const said: string[] = [], done = trials.jobs.map((job, i): TrialRow => {
    const r = made[i]!, still = step === 'bodies' && i === 0 && typeof r !== 'string' && !r.moves?.length, passed = typeof r !== 'string' && r.ok && !r.doubled && !r.noCause && !still;
    const why = typeof r === 'string' ? r : passed ? r.check?.why ?? 'every piece ended with a result' : [...r.pieces.filter(x => x.result === 'open').map(x => `${x.do.slice(0, 60)}: ${x.why ?? 'no cause given'}`), ...(r.check && !r.check.ok ? [r.check.why] : []), ...(still ? ['no other kind of body had to go on, so this shows nothing about mixed bodies'] : []), ...(r.doubled ? [`${r.doubled} pieces were done twice`] : [])].join('; ').slice(0, 1200);
    const facts = typeof r === 'string' ? { minutes: 0, doubled: 0, noCause: 0, servers: 0 } : { minutes: r.minutes, doubled: r.doubled, noCause: r.noCause, servers: r.servers };
    const row: TrialRow = { kind: 'union-trial', step, job: job.name, base: trials.base, at: new Date(o.now()).toISOString(), run: o.run, passed, why, ...facts }, was = before && earlier(job.name);
    o.add({ ...row }); said.push(`${job.name}: ${passed ? 'passed' : 'failed'} in ${row.minutes} min${was === undefined ? '' : ` (${before}: ${was})`} · ${why}`); return row;
  });
  const passed = done.filter(r => r.passed).length, reason = said.join(' | ');
  o.add({ kind: 'union-step', step, passed, of: done.length, at: new Date(o.now()).toISOString(), reason });
  return { step, passed, of: done.length, reason, trials: done };
}
export async function proveLive(root: string, step: Step, run: string, say: (row: unknown) => void): Promise<StepResult> {
  const cwd = hqCheckout(freshDeps()), add = (row: Record<string, unknown>): void => appendReceiptRow(receiptsPath(root), row);
  const show = (head: string, file: string): string | null => { const r = spawnSync('git', ['show', `${head}:${file}`], { cwd, encoding: 'utf8' }); return r.status === 0 ? r.stdout : null; };
  return proveStep(step, readTrials(), { run, widths: gridWidths(), elans: freshDeps().policy.grid.residencePlaces, bodies: captainBodies(), now: Date.now, rows: () => readReceiptRows<UnionRow>(receiptsPath(root)), add,
    job: async (ask, job) => { const row = await runJob(ask, liveJobPorts(root, say, (head, pieces) => hiddenCheck(job, head, pieces, { test: (h, t) => testsOnServer(ask.name, h, t), show }))); add({ ...row }); return row; } });
}
/** One order of a person: its pieces come from a file, the number of captains from what the widths before it brought. */
export async function orderLive(root: string, order: Pick<JobAsk, 'name' | 'base' | 'envelopes' | 'minutes' | 'tries'>, say: (row: unknown) => void, stopFirstAfterMin?: number): Promise<JobRow> {
  // A try of the change of bodies: one captain, the first body stopped on purpose. It says nothing about widths, so its row is of another kind.
  if (stopFirstAfterMin !== undefined) { const row = { ...await runJob({ ...order, captains: 1, places: 1, want: 0, bodies: captainBodies(), stopFirstAfterMin }, liveJobPorts(root, say)) }; appendReceiptRow(receiptsPath(root), { ...row, kind: 'union-body-try' }); return row; }
  const w = gridWidths(), row = await runJob({ ...order, captains: nextWidth(readReceiptRows<UnionRow>(receiptsPath(root)), w.widths, w.share), places: 1, want: 0 }, liveJobPorts(root, say));
  appendReceiptRow(receiptsPath(root), { ...row }); return row;
}
/** Members of a union of ours on the grid (./member.ts). A folder with work the servers do not have keeps them here. */
export function liveMemberGrid(root: string, cwd: string, here: MemberGrid['here'], say: (row: unknown) => void): MemberGrid {
  const rules = (parse(readFileSync(join(defaultGraphsDir(), 'policies/union-spec.yaml'), 'utf8')) as { member?: MemberRules }).member;
  if (!rules || ![rules.place_min, rules.minutes, rules.round_sec, rules.here, rules.captains, rules.places].every(n => Number.isFinite(n) && n > 0)) throw new Error('Invalid union-spec member');
  const { policy } = freshDeps(), git = (at: string, ...a: string[]): string | null => { const r = spawnSync('git', a, { cwd: at, encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };
  return { now: Date.now, rules, bodies: captainBodies(), never: policy.grid.lend.goals?.never ?? [], here,
    quotes: answer => { const head = git(cwd, 'rev-parse', 'HEAD'); return head ? { answer: rightPlaces(cwd, head, answer), wrong: wrongQuote(cwd, head, answer) } : { answer, wrong: null }; },
    base: paths => {
      const head = git(cwd, 'rev-parse', 'HEAD'), dirty = git(cwd, 'status', '--porcelain', '--untracked-files=no'); if (!head || dirty === null) return { no: 'this folder is no checkout' };
      if (dirty) return { no: 'this folder has changes the servers do not have' };
      return git(hqCheckout(freshDeps()), 'merge-base', '--is-ancestor', head, 'origin/main') === null ? { no: 'this folder stands on a commit the servers do not have' } : startHeld((...a) => git(cwd, ...a), head, Date.now(), loadReadinessPolicy().mainCopy?.refreshMin ?? 0, paths);
    },
    carry: (told, signal, turn) => liveJobPorts(root, say, undefined, { ports: (live, book) => { told(book); return memberPorts(live, book, rules, signal, turn); }, roundMs: rules.round_sec * 1000 }).carry };
}
export function captainBodies(): readonly string[] {
  const b = (parse(readFileSync(join(defaultGraphsDir(), 'policies/union-spec.yaml'), 'utf8')) as { bodies?: string[] }).bodies;
  if (!Array.isArray(b) || !b.length) throw new Error('Invalid union-spec bodies'); return b;
}
export function gridWidths(): Widths {
  const g = (parse(readFileSync(join(defaultGraphsDir(), 'policies/union-spec.yaml'), 'utf8')) as { grids?: { widths?: number[]; share?: number } }).grids;
  if (!g?.widths?.length || g.widths.some((w, i) => !Number.isInteger(w) || w < 1 || i > 0 && w <= g.widths![i - 1]!) || !(g.share! > 0 && g.share! <= 1)) throw new Error('Invalid union-spec grids');
  return { widths: g.widths, share: g.share! };
}
