// TRAIN-ENDED-PRS-LEAVE — 12-23: 598 of 716 «waiting» pull requests in the train ledger had been merged or closed by another line.
// Real: the serve loop with the wiring of the live train, the shipped policy, the queue file and its lock, the ledger file, the shared open list's file. Given: the list's rows, the clock.
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { actedPrsSince } from '../../../kit/landing-audit/index.js';
import { liveEndedPrs } from '../../../land-graph/train/live.js';
import { ledgerWaits } from '../../../land-graph/train/ended-prs.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, serveQueue } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const row = (event: string, more: object): string => `${JSON.stringify({ at: '2026-12-23T00:00:00.000Z', event, ...more })}\n`;
interface World { /** the ledger a stopped serve left behind */ readonly left: string; readonly queue?: readonly (number | string)[]; /** the open ones of each list, one list per round */ readonly lists: readonly (readonly number[] | null)[]; /** added to the ledger before round n */ readonly later?: Readonly<Record<number, string>>;
  /** put at the end of the queue before round n */ readonly line?: Readonly<Record<number, string>>; /** another file takes the ledger's place before round n */ readonly swap?: Readonly<Record<number, string>>;
  /** 'ledger' = its file cannot be written in round 1 · 'queue' = it is locked the first time a line is taken */ readonly fails?: 'ledger' | 'queue'; /** another writer changes the queue file to this between the judging and the taking */ readonly late?: string }
async function serve(root: string, w: World) {
  const ledger = join(root, 'train.jsonl'), target = { slug: 'acme/widget' }, repo = join(root, 'repo'), file = snapshotPath(root, target);
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(ledger, w.left);
  mkdirSync(repo); execFileSync('git', ['-C', repo, 'init', '-q']); execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/widget.git']);
  const qfile = join(root, 'hq-lane.queue'); let round = 0, fails = w.fails, late = w.late;
  for (const f of [qfile, `${qfile}.lk`, `${qfile}.lock`]) writeFileSync(f, '');
  writeFileSync(qfile, (w.queue ?? []).map(q => typeof q === 'number' ? `${q}|p1\n` : `${q}\n`).join(''));
  const publish = () => { if (w.fails === 'ledger') chmodSync(ledger, round === 1 ? 0o444 : 0o644);
    const open = w.lists[round]; if (open) writeFileSync(file, JSON.stringify({ v: 1, slug: target.slug, fetchedAt: 1000 * (round + 1), by: 1, prs: open.map(number => ({ number, headRefOid: 'a'.repeat(40), files: [] })) })); if (w.later?.[round]) appendFileSync(ledger, w.later[round]!);
    if (w.line?.[round]) { const pr = w.line[round]!.split('|')[0]!; writeFileSync(qfile, `${readFileSync(qfile, 'utf8').split('\n').filter(l => l && !l.startsWith(`${pr}|`)).join('\n')}\n${w.line[round]}\n`); }
    if (w.swap?.[round]) { writeFileSync(`${ledger}.new`, w.swap[round]!); renameSync(`${ledger}.new`, ledger); } };
  publish();
  const real = fileQueueStore(qfile), queue = { ...real, takeSame: (pr: number, lines: string) => {
    if (fails === 'queue') { fails = undefined; return null; }
    if (late) { writeFileSync(qfile, `${late}\n`); late = undefined; }
    return real.takeSame(pr, lines);
  } };
  // the train's own ledger port: a write that fails is swallowed
  const write = (e: Record<string, unknown>) => { try { appendFileSync(ledger, row(String(e.event), e)); } catch { /* as the live port does */ } };
  const ask = liveEndedPrs({ stateRoot: root, repo, ledgerFile: ledger }, queue, write), told: number[] = [];
  await serveQueue({ queue, resolve: async prs => ({ cars: [], skipped: prs.map(pr => ({ pr, why: 'GitHub is unreadable now', transient: true })) }), runTrain: async () => { throw new Error('no train in this scene'); }, ledger: write, now: () => round * 60_000,
    wait: async () => { round++; publish(); }, stop: () => round >= w.lists.length,
    endedPrs: busy => { const out = ask(busy); told.push(...out); return out; } }, parseLandTrainPolicy(readFileSync(join(policiesDir(), 'land-train.yaml'), 'utf8')));
  const drops = readFileSync(ledger, 'utf8').split('\n').filter(l => l.includes('"train.unpark-drop"')).map(l => (JSON.parse(l) as { pr: number }).pr).sort();
  const acted = [...actedPrsSince(readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>), [], Date.parse('2026-12-22T00:00:00Z'))];
  return { drops, told: [...new Set(told)].sort(), acted, queue: real.read().map(l => l.pr), waits: [...ledgerWaits(ledger)().keys()].sort(), errors: readFileSync(ledger, 'utf8').includes('ended-prs-error') };
}
const parked = (...prs: number[]): string => prs.map(pr => row('train.parked', { pr, why: 'hold: tsc: queued for guardian capacity' })).join('');
const CASES: Record<string, [string, World, object]> = {
  'LEFT-BY-AN-OLDER-SERVE': ['#48709 was parked, the serve restarted, another line merged it: one row says that it left, and its queue line goes', { left: parked(48709, 48800), queue: [48709, 48800], lists: [[48800, 48900], [48800, 48900], [48800, 48900]] }, { drops: [48709], queue: [48800], waits: [48800] }],
  'PARKED-AFTER-ITS-END': ['#49711 got a new waiting row after it had ended: the next lists clear it again', { left: '', lists: [[48900], [48900], [48900], [48900]], later: { 1: parked(48711) } }, { drops: [48711], waits: [] }],
  'NOT-IN-THE-LIST-YET': ['A pull request opened, or opened again, after the list was read stays', { left: parked(48950, 48810), queue: [48950, 48810], lists: [[48900], [48810, 48900, 48950]] }, { drops: [], queue: [48950, 48810], waits: [48810, 48950] }],
  'OPENED-AGAIN': ['Absent from two lists, opened again right after the second was read, and queued again or parked again: both stay', { left: parked(48709, 48710), queue: ['48709|p1 old'], lists: [[48900], [48900], [48709, 48710, 48900]], line: { 1: '48709|p1 new' }, later: { 1: row('train.parked', { pr: 48710, at: '2026-12-23T00:02:00.000Z' }) } }, { drops: [], queue: [48709], waits: [48709, 48710] }],
  'SECOND-LINE-MEANWHILE': ['Another writer adds a second line for the PR between the judging and the taking: both lines stay', { left: parked(48709), queue: ['48709|p1 old'], lists: [[48900], [48900]], late: '48709|p1 old\n48709|p0 new' }, { drops: [], queue: [48709], waits: [48709] }],
  'LINE-REPLACED-MEANWHILE': ['Another writer puts a new line for the PR between the judging and the taking: the new line stays, and no row says that it left', { left: parked(48709), queue: ['48709|p1 old'], lists: [[48900], [48900]], late: '48709|p1 new' }, { drops: [], queue: [48709], waits: [48709] }],
  'LEDGER-REPLACED': ['A longer ledger took the place of the old one: it is read from its start', { left: '', lists: [[48900], [48900], [48900], [48900]], swap: { 1: `${parked(48709)}${row('train.note', { why: 'x'.repeat(9000) })}` } }, { drops: [48709], waits: [] }],
  'LEDGER-WRITE-FAILS': ['The ledger cannot be written in one round: both leave the train at once, and each row is written once by the next list', { left: parked(48709, 48710), queue: [48709], lists: [[48900], [48900], [48900], [48900]], fails: 'ledger' }, { drops: [48709, 48710], waits: [], errors: false }],
  'QUEUE-LOCKED': ['The queue is locked for the first of two: the second leaves now, and is told; the first leaves with the next list', { left: parked(48709, 48710), queue: [48709, 48710], lists: [[48900], [48900], [48900]], fails: 'queue' }, { drops: [48709, 48710], waits: [], queue: [], errors: true }],
  'LOCKED-THEN-OPENED': ['The queue is locked, and the PR is open again in the next list: its line stays', { left: parked(48709), queue: [48709], lists: [[48900], [48900], [48709, 48900], [48709, 48900]], fails: 'queue' }, { drops: [], queue: [48709], waits: [48709], errors: true }],
  'LOCKED-THEN-REPAIR': ['The queue is locked, and the repair lane takes the PR before the next list: its line stays', { left: parked(48709), queue: [48709], lists: [[48900], [48900], [48900], [48900]], fails: 'queue', line: { 2: '48709|p1 · parked: repair-lane head=abc (conflict)' } }, { drops: [], queue: [48709], waits: [48709], errors: true }],
  'REPAIR-HOLDS-IT': ['A line that the repair lane holds stays: its own result ends it', { left: parked(48709), queue: ['48709|p1 · parked: repair-lane head=abc (conflict)'], lists: [[48900], [48900], [48900]] }, { drops: [], queue: [48709], waits: [48709] }],
  'NO-LIST': ['No list, or the same old list again, proves nothing', { left: parked(48709), queue: [48709], lists: [null, [48900], null, null] }, { drops: [], queue: [48709], waits: [48709] }],
  'EMPTY-LIST': ['A list without a pull request is no proof that all of them ended', { left: parked(48709), lists: [[], [], []] }, { drops: [], waits: [48709] }],
};
export const CASE_NAMES = Object.keys(CASES);
export async function redOf(name: string, root: string): Promise<string | null> {
  const r = await serve(join(root, name), CASES[name]![1]), wish = CASES[name]![2] as { drops: number[] }, want = JSON.stringify({ ...r, told: wish.drops, acted: [], errors: false, ...wish });
  return JSON.stringify(r) === want ? null : `${JSON.stringify(r)} instead of ${want}`;
}
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `TRAIN-ENDED-PRS-LEAVE-${name}`, title: CASES[name]![0],
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); ctx.recorder.event('train.unpark-drop', { ok: !red }); return red ? simWorldFailure(red) : { ok: true }; },
}));
