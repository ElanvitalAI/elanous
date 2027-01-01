// MAIN-SUITE-ONCE-A-NIGHT: every test and every scene of main, once a night, in pieces on the check servers. A piece is a job of a background kind: it starts only
// while no landing check waits (BACKGROUND-STARTS-LAST).
// It takes the place of the wide check of each landed PR head: of 46 that ran, 42 ended without an answer and one said something of worth (12-30).
// 세 얼굴: observe = gate-desk/main-suite.json (the open night) and main-suite.jsonl (one row a night) · judge = a test is new when its file was
// measured before and it did not fail then · repair = one board cell for each new failing test, and an incident for a night that did not finish.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { CellBoard } from '../../ux-sim/elan-sim/sweep/findings.js';
import { PIECE_REPORT, readPiece, type NightReport } from '../../land-graph/train/piece-report.js';
import type { RemoteRunOutcome } from '../../self-implement/gate-remote.js';
import { cancel, submit, TERMINAL, type DeskStore, type Job, type JobKinds } from './index.js';
import type { ExecOutcome } from './live.js';
import { writeUncalled } from './product-reach.js';
import { dropWideChecks, wideCheckDue } from './cheap-check.js';

export const MAIN_SUITE = 'main-suite';
/** Of a piece's time the desk keeps this for the checkout and the installs, so the piece ends by itself and what it measured is not lost. */
const SETUP_MINUTES = 10; // not-policy: part of timeout_min of the kind
export interface MainSuitePolicy { startHourKst: number; startWindowHours: number; runHours: number; pieces: number; boxGb: number; fileMinutes: number; newRecordsPerNight: number; forgetAfterNights: number; /** measured once an hour (main-hourly.ts) */ hourly: readonly string[] }
export function parseMainSuitePolicy(text: string): MainSuitePolicy {
  const raw = parseYaml(text) as Record<string, unknown>;
  const n = (key: string, max: number, min = 1): number => {
    const v = raw[key];
    if (!Number.isSafeInteger(v) || Number(v) < min || Number(v) > max) throw Error(`main-suite.yaml: ${key} must be a whole number from ${min} to ${max}`);
    return Number(v);
  };
  const hourly = raw.hourly ?? [];
  if (!Array.isArray(hourly) || !hourly.every(f => typeof f === 'string' && isSuiteFile(f))) throw Error('main-suite.yaml: hourly must be a list of test files and scene packs');
  return { hourly, startHourKst: n('start_hour_kst', 23, 0), startWindowHours: n('start_window_hours', 23), runHours: n('run_hours', 23), pieces: n('pieces', 400), boxGb: n('box_gb', 60), fileMinutes: n('file_minutes', 40),
    newRecordsPerNight: n('new_records_per_night', 100), forgetAfterNights: n('forget_after_nights', 30) };
}

/** Which files a piece runs. HQ asks it too: the tests of a piece without an answer were not measured. */
export const isScenePack = (path: string): boolean => /^src\/ux-sim\/worlds\/(?:packs\/[^/]+\/[^/]+|sim-world-[^/]+)\.yaml$/u.test(path);
export const isSuiteFile = (path: string): boolean => isScenePack(path) || /^(?:src|test|scripts|apps)\/.*\.test\.tsx?$/u.test(path);
export const suiteShare = (files: readonly string[], index: number, of: number): string[] => files.filter(isSuiteFile).filter((_, i) => i % of === index);

/** What was failing or not measured until now. `failing` counts the nights since the test failed last. `scenes`: written by a night that ran the scenes too. */
interface Known { /** test files, scene packs, and single scenes as «pack > scene» */ unmeasured: string[]; failing: Record<string, number>; scenes?: true }
interface Night { night: string; main: string; at: string; keys: string[] }
export interface NightRow { night: string; main: string; at: string; endedAt: string; status: 'finished' | 'unfinished'; pieces: number; ran: number; failing: number; fresh: string[]; recorded: string[]; left: number; unmeasured: string[]; /** scenes no server could measure */ unable: string[]; first?: boolean }

const HOUR = 3600_000, fileOf = (test: string): string => test.split(' > ')[0]!;
const read = <T>(path: string): T | null => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as T : null;
const write = (path: string, value: unknown): void => { const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(value)); renameSync(tmp, path); };
/** The night `now` belongs to, by the day it began in Seoul; null outside the hours in which one may begin. */
export function nightOf(now: number, p: Pick<MainSuitePolicy, 'startHourKst' | 'startWindowHours'>): string | null {
  const shifted = new Date(now + (9 - p.startHourKst) * HOUR); // not-policy: KST = UTC+9
  return shifted.getUTCHours() < p.startWindowHours ? shifted.toISOString().slice(0, 10) : null;
}

export interface MainSuitePorts {
  /** The newest commit of main, or null when it cannot be read. */
  main(): string | null;
  files(main: string): string[];
  /** The PRs that this commit of main holds. */
  landed(main: string): ReadonlySet<number>;
  board(): CellBoard;
  /** A night that did not finish is a failure of its own; a finished one ends it. */
  unfinished(detail: string | null): void;
  /** The hourly look (main-hourly.ts): what a file said, null when it is green again. Without it nothing is asked. */
  tell?(file: string, detail: string | null): void;
}

/** Each landing is one commit of main with the number of its PR at the end of its subject. */
export const landedPrs = (subjects: string): Set<number> => new Set([...subjects.matchAll(/\(#(\d+)\)[ \t]*$/gmu)].map(m => Number(m[1])));

function recordNew(board: CellBoard, test: string, row: Pick<NightRow, 'main' | 'night'>, leads: readonly number[]): string {
  const base = `MAIN-TEST-${createHash('sha256').update(test).digest('hex').slice(0, 12).toUpperCase()}`;
  const id = board.has(base) ? `${base}-${row.night.replaceAll('-', '')}` : base;
  if (board.has(id)) return id;
  const { elanGoalContract } = require('../fleet-conductor/external-goal.js') as typeof import('../fleet-conductor/external-goal.js');
  const scene = isScenePack(fileOf(test)), what = scene ? 'scene' : 'test', world = /(?:packs\/|sim-world-)([^/]+?)(?:\/[^/]+)?\.yaml$/u.exec(fileOf(test))?.[1];
  const done = `The ${what} «${test}» passes on main: the product is repaired, or the ${what} when it asks for something that is no longer meant.`;
  board.add({ id, title: `A ${what} of main fails since ${row.night}: ${test.slice(0, 160)}`, owner: 'OP', priority: 'P1', dispatchKind: 'code',
    source: 'The nightly run of every test of main', origin: { by: 'generator', generator: MAIN_SUITE, purpose: 'work' },
    body: `${test}\nIt failed twice in a row on main ${row.main} and did not fail in the nights before.${leads.length ? ` Left out of the check before landing by ${leads.map(n => `#${n}`).join(', ')}: a lead, not a proof.` : ''}`,
    doneCriterion: done, contract: elanGoalContract(id, done, {
      edge: `The repair is taken out and the test fails again: ${test}`, event: `The next nightly run of main measures it: ${test}` }),
    doneProof: { universe: 'test', command: scene ? `eln sim run ${world}/${test.split(' > ')[1]}` : `bun test ${fileOf(test)}` } });
  return id;
}

/** One look per desk pass: begins the night when it is due, and closes it when every piece has ended or its time is over. */
export function mainSuitePass(store: DeskStore, kinds: JobKinds, policy: MainSuitePolicy, ports: MainSuitePorts, stateRoot: string, now: number): NightRow | null {
  const kind = kinds.kinds.get(MAIN_SUITE);
  if (!kind?.backgroundMax) throw Error(`${MAIN_SUITE}: a background job kind is required`);
  const openPath = join(store.root, 'main-suite.json'), knownPath = join(store.root, 'main-suite-known.json'), rowsPath = join(store.root, 'main-suite.jsonl');
  return store.withLock('main-suite', () => {
    const open = read<Night & { done?: boolean }>(openPath);
    if (!open || open.done) {
      const night = nightOf(now, policy);
      if (!night || open?.night === night) return null;
      const main = ports.main();
      if (!main) return null; // asked again in the next pass
      const keys = Array.from({ length: policy.pieces }, (_, i) => submit(store, kinds, { kind: MAIN_SUITE, by: MAIN_SUITE,
        params: { pr: '0', night, head: main, main, piece: String(i), of: String(policy.pieces), box_gb: String(policy.boxGb),
          minutes: String(kind.timeoutMin - SETUP_MINUTES), file_minutes: String(policy.fileMinutes) } }, now).job.key);
      write(openPath, { night, main, at: new Date(now).toISOString(), keys });
      return null;
    }
    // The row is written after all finalization work. A crash before the done marker must not count that night again.
    if (existsSync(rowsPath)) {
      const lines = readFileSync(rowsPath, 'utf8').split('\n').filter(Boolean);
      const last = lines.length ? JSON.parse(lines[lines.length - 1]!) as NightRow : null;
      if (last?.night === open.night && last.main === open.main && last.at === open.at) {
        write(openPath, { ...open, done: true });
        return null;
      }
    }
    const jobs = open.keys.map(k => store.read(k)), over = now - Date.parse(open.at) >= policy.runHours * HOUR;
    if (!over && jobs.some(j => j && !TERMINAL.has(j.status))) return null;
    const files = ports.files(open.main).filter(isSuiteFile), landed = ports.landed(open.main), of = open.keys.length;
    const failing = new Set<string>(), measured = new Set<string>(), unmeasured: string[] = [], unable: string[] = [], cannot = new Set<string>(); let ran = 0;
    jobs.forEach((j, i) => {
      const said = j?.status === 'done' ? read<{ failures?: string[]; ran?: number; left?: string[]; unable?: string[]; uncalled?: string[] }>(join(store.root, 'receipts', open.keys[i]!, 'receipt.json')) : null;
      if (!said || !Array.isArray(said.failures) || !said.ran) {
        if (j && !TERMINAL.has(j.status)) cancel(store, j.key, now, undefined, { by: MAIN_SUITE, why: 'the time of this night is over' }, cur => cur.status === 'queued');
        unmeasured.push(`${i + 1}/${of}: ${j ? j.result?.why ?? j.status : 'its job is gone'}`);
        return;
      }
      if (Array.isArray(said.uncalled)) writeUncalled(store.root, { main: open.main, at: open.at, files: said.uncalled });
      ran += said.ran; said.failures.forEach(t => failing.add(t));
      const left = new Set(said.left ?? []), mine = suiteShare(files, i, of), here = (said.unable ?? []).map(u => u.split(': ')[0]!);
      unable.push(...said.unable ?? []); here.forEach(s => cannot.add(s));
      // A scene that needs a missing tool is one thing. When most of them say so, it is the server that measured nothing.
      if (new Set(here.map(fileOf)).size * 2 > mine.filter(isScenePack).length) unmeasured.push(`${i + 1}/${of}: ${j!.host ?? 'its server'} cannot run scenes: ${said.unable![0]!.slice(0, 200)}`);
      if (left.size) unmeasured.push(`${i + 1}/${of}: no time left for ${left.size} files, the first is ${[...left][0]}`);
      mine.forEach(f => { if (!left.has(f)) measured.add(f); });
    });
    const before = read<Known>(knownPath), notYet = new Set([...before?.unmeasured ?? [], ...(before && !before.scenes ? files.filter(isScenePack) : [])]);
    const firstTime = !before?.scenes; // the first night with scenes: what no server could measure now is not new when it fails later
    const known: Record<string, number> = {};
    for (const [test, away] of Object.entries(before?.failing ?? {})) {
      const n = failing.has(test) ? 0 : measured.has(fileOf(test)) && !cannot.has(test) ? away + 1 : away;
      if (n < policy.forgetAfterNights) known[test] = n; // a test that comes and goes stays known
    }
    const fresh: string[] = [];
    for (const test of [...failing].sort()) if (known[test] === undefined) { if (!before || notYet.has(fileOf(test)) || notYet.has(test)) known[test] = 0; else fresh.push(test); }
    const row: NightRow = { night: open.night, main: open.main, at: open.at, endedAt: new Date(now).toISOString(), status: unmeasured.length ? 'unfinished' : 'finished',
      pieces: of, ran, failing: failing.size, fresh, recorded: [], left: 0, unmeasured, unable, ...(before ? {} : { first: true }) };
    if (fresh.length) {
      const board = ports.board(), cut = wideCheckDue(stateRoot).filter(r => landed.has(r.pr)); // an open PR broke nothing in main
      for (const test of fresh.slice(0, policy.newRecordsPerNight)) {
        const file = fileOf(test), leads = cut.filter(r => r.omitted?.includes(file) || r.late?.includes(file)).slice(-5).map(r => r.pr); // not-policy: a few names to begin with
        row.recorded.push(recordNew(board, test, row, leads)); known[test] = 0;
      }
      row.left = fresh.length - row.recorded.length; // still new in the next night
    }
    write(knownPath, { unmeasured: [...(before ? notYet : files)].filter(f => !measured.has(fileOf(f)) || cannot.has(f)).concat(firstTime ? [...cannot].filter(s => !notYet.has(s)) : []), failing: known, scenes: true } satisfies Known);
    dropWideChecks(store, stateRoot, landed, new Set(files.filter(f => !measured.has(f))));
    ports.unfinished(unmeasured.length ? `main ${open.main.slice(0, 12)}, night ${open.night}: ${unmeasured.length} of ${of} pieces without a whole answer · ${unmeasured.slice(0, 3).join(' · ')}` : null); // not-policy: the row names all
    appendFileSync(rowsPath, JSON.stringify(row) + '\n');
    write(openPath, { ...open, done: true });
    store.event({ ev: 'main-suite', night: row.night, status: row.status, failing: row.failing, fresh: fresh.length, recorded: row.recorded.length, unmeasured: unmeasured.length, unable: unable.length });
    return row;
  });
}

/** Runs one piece in the disposable checkout (night-piece.ts there). */
export const mainSuiteScript = ({ piece, of, minutes, file_minutes, files }: Job['params']): string =>
  `const r=require('node:child_process').spawnSync('bun',['src/land-graph/train/night-piece.ts',${[...[piece ?? 0, of ?? 1, minutes, file_minutes].map(v => String(Number(v))), ...(files?.split(',') ?? [])].map(v => JSON.stringify(v)).join()}],{stdio:'inherit'});process.exit(r.status??1);`;

/** A measured piece is «done» with rc 0, whatever fails in it: the failures are on its receipt. Without a report there is no answer. */
export function mainSuiteResult(job: Job, o: RemoteRunOutcome): ExecOutcome {
  if (o.kind === 'busy') return { busy: job.host! };
  const said = readPiece(o);
  if (o.kind === 'ran' && (said.state === 'ok' || said.state === 'fail')) {
    const { ran, left, unable, uncalled } = JSON.parse(o.stdout.toString().split('\n').reverse().find(l => l.startsWith(PIECE_REPORT))!.slice(PIECE_REPORT.length)) as NightReport;
    return { rc: 0, receipt: { head: job.params.head, failures: said.failing ?? [], ran, left: left ?? [], unable: unable ?? [], ...(uncalled ? { uncalled } : {}) } };
  }
  // The same tests would run out of time or memory again elsewhere; a lost server is asked for again by the desk.
  const lost = o.kind === 'infra' && !['run-timeout', 'memory'].includes(o.stage ?? '');
  return { rc: null, failed: true, why: `${lost ? 'infra ' : ''}${MAIN_SUITE} ${said.why}` };
}
