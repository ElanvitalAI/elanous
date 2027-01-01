import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from './device-line.js';
import { createDeviceList, doorKeys, type DeviceList } from './device-list.js';
import { createDeviceDoor } from './door.js';
import { createElanousSources } from './elanous-sources.js';
import { REHEARSAL_LINES } from './rehearse-lines.js';
import { removeRun, ExecRequestRunner } from '../exec-requests/runner.js';
import { ExecRequestStore } from '../exec-requests/store.js';

export interface RehearsalRow {
  readonly number: number;
  readonly sentence: string;
  readonly ended: 'done' | 'failed' | 'refused';
  readonly seconds: number | null;
  readonly heard: boolean;
  readonly waitedForPerson: boolean;
}

export interface RehearsalReport {
  readonly minutes: number;
  readonly rows: readonly RehearsalRow[];
  readonly heard: number;
  readonly done: number;
  readonly refused: number;
  readonly slowest: RehearsalRow | null;
  readonly waitedForPerson: readonly string[];
}

export interface RehearsalOptions {
  readonly root: string;
  readonly minutes?: number;
  readonly seed?: number;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly runner?: ExecRequestRunner;
  readonly deviceRoot?: string;
  /** Used by the stop-in-the-middle simulation; production always uses all 25. */
  readonly stopAfter?: number;
}

type RehearsalRunner = Pick<ExecRequestRunner, 'get' | 'forget'> & {
  readonly submit: ExecRequestRunner['submit'];
  readonly store: ExecRequestStore;
};
type Guest = { readonly say: (sentence: string) => string; readonly stop: () => void; readonly news: LineNews[] };

const wait = async <T>(find: () => T | undefined | false, sleep: (ms: number) => Promise<void>, what: string): Promise<T> => {
  for (let n = 0; n < 3_000; n += 1) {
    const result = find();
    if (result) return result;
    await sleep(10); // wait-reason: the shipped door and runner communicate through their ordinary asynchronous turn
  }
  throw new Error(`expected ${what}, observed no reply`);
};
const terminal = (status: string): status is 'done' | 'failed' => status === 'done' || status === 'failed';

/** A seeded uneven rhythm for fictional arrivals; these numbers are rehearsal-only, not product timing policy. */
function rhythm(count: number, minutes: number, seed: number): number[] {
  let state = (seed >>> 0) || 1;
  const weights: number[] = [];
  for (let n = 0; n < count; n += 1) {
    state = (1664525 * state + 1013904223) >>> 0;
    weights.push(0.55 + (state / 0xffffffff) * 1.45);
  }
  const total = weights.reduce((sum, value) => sum + value, 0), budget = minutes * 60_000;
  return weights.map((value) => Math.round(budget * value / total)); // not-policy: distribute the requested rehearsal across made-up arrivals
}

function restoreRehearsalFiles(root: string, bookBefore: Buffer | undefined, drawingsBefore: readonly string[], drawingsDir: string): void {
  const book = join(root, 'guest-book', 'guest-book.html');
  if (bookBefore) writeFileSync(book, bookBefore, { mode: 0o600 });
  else try { unlinkSync(book); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  try {
    for (const file of readdirSync(drawingsDir)) if (!drawingsBefore.includes(file)) unlinkSync(join(drawingsDir, file));
    if (!drawingsBefore.length && readdirSync(drawingsDir).length === 0) rmSync(drawingsDir, { recursive: true, force: true });
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

/** Run fictional guests over the same encrypted device wire used by a shipped screen. */
export async function rehearse(o: RehearsalOptions): Promise<RehearsalReport> {
  const minutes = o.minutes ?? 10;
  if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('minutes must be positive');
  mkdirSync(o.root, { recursive: true, mode: 0o700 });
  const deviceRoot = o.deviceRoot ?? join(o.root, '.rehearsal-devices');
  mkdirSync(deviceRoot, { recursive: true, mode: 0o700 });
  // Real arrivals need elapsed time between guests; tests can supply a clock instead.
  const now = o.now ?? Date.now, sleep = o.sleep ?? ((ms: number) => Bun.sleep(ms));
  const book = join(o.root, 'guest-book', 'guest-book.html'), drawings = join(o.root, 'drawings');
  const bookBefore = existsSync(book) ? readFileSync(book) : undefined;
  const drawingsBefore = existsSync(drawings) ? readdirSync(drawings) : [];
  const runner: RehearsalRunner = o.runner ?? new ExecRequestRunner({ root: o.root, store: new ExecRequestStore(o.root) });
  const devices: DeviceList = createDeviceList(deviceRoot, now);
  const door = createDeviceDoor({
    keys: await doorKeys(deviceRoot), devices, root: o.root, now, lookMs: 15, // not-policy: a local rehearsal observes the real door promptly
    sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: o.root }), root: o.root, configDir: o.root }),
    rules: { rehearsal: () => ({ welcome: () => ({ demo: true }) }) },
  });
  const undo: Array<() => void> = [() => door.close()];
  const guests: Guest[] = [];
  const requestIds: string[] = [];
  const rows: Array<{ -readonly [K in keyof RehearsalRow]: RehearsalRow[K] } & { runId?: string; started?: number }> = [];
  try {
    const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
    const join = async (kind: 'lg' | 'ipad', name: string, may: ('see' | 'say')[]): Promise<Guest> => {
      const news: LineNews[] = [], line = deviceLine({ address, kind, name, news: (message) => news.push(message) });
      undo.push(line.stop);
      const digits = await wait(() => news.find((m): m is Extract<LineNews, { k: 'digits' }> => m.k === 'digits')?.digits, sleep, `${name} digits`);
      const accepted = door.accept(digits, { name, may, titles: true, answers: true });
      if (!accepted.ok) throw new Error(`expected ${name} to join, observed refusal: ${accepted.text}`);
      await wait(() => news.find((m) => m.k === 'welcome'), sleep, `${name} welcome`);
      return { say: line.say, stop: line.stop, news };
    };
    // This is a real screen, not a fake work sink. Its welcome carries the small rehearsal marker.
    await join('lg', '연습 화면', ['see']);
    guests.push(await join('ipad', '손님 하나', ['see', 'say']), await join('ipad', '손님 둘', ['see', 'say']), await join('ipad', '손님 셋', ['see', 'say']));
    const gaps = rhythm(REHEARSAL_LINES.length, minutes, o.seed ?? 1);
    const count = Math.min(REHEARSAL_LINES.length, o.stopAfter ?? REHEARSAL_LINES.length);
    for (let index = 0; index < count; index += 1) {
      // Space arrivals by the seeded rhythm rather than submitting all guests at once.
      if (index > 0) await sleep(gaps[index]!);
      const guest = guests[index % guests.length]!;
      const started = now(), sentence = REHEARSAL_LINES[index]!, id = guest.say(sentence);
      const reply = await wait(() => guest.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => (m.k === 'ok' || m.k === 'no') && m.id === id), sleep, `door reply for sentence ${index + 1}`);
      if (reply.k === 'no') {
        rows.push({ number: index + 1, sentence, ended: 'refused', seconds: (now() - started) / 1000, heard: true, waitedForPerson: false });
        continue;
      }
      const runId = reply.i;
      if (!runId) throw new Error(`expected sentence ${index + 1} to have a request id, observed none`);
      requestIds.push(runId);
      rows.push({ number: index + 1, sentence, ended: 'failed', seconds: null, heard: true, waitedForPerson: false, runId, started });
    }
    for (const row of rows) {
      if (!row.runId) continue;
      const item = await wait(() => { const current = runner.get(row.runId!); return current && terminal(current.status) ? current : undefined; }, sleep, `sentence ${row.number} to end`);
      if (!terminal(item.status)) throw new Error(`expected sentence ${row.number} to end, observed ${item.status}`);
      row.ended = item.status;
      row.seconds = (now() - row.started!) / 1000;
      row.waitedForPerson = item.approvals.length > 0;
    }
    const reportRows: RehearsalRow[] = rows.map(({ runId: _runId, started: _started, ...row }) => row);
    const completed = reportRows.filter((row) => row.ended === 'done');
    const refused = reportRows.filter((row) => row.ended === 'refused');
    return {
      minutes, rows: reportRows, heard: reportRows.filter((row) => row.heard).length, done: completed.length, refused: refused.length,
      slowest: reportRows.filter((row) => row.seconds !== null).sort((a, b) => (b.seconds ?? 0) - (a.seconds ?? 0))[0] ?? null,
      waitedForPerson: reportRows.filter((row) => row.waitedForPerson).map((row) => row.sentence),
    };
  } finally {
    for (const stop of undo.reverse()) stop();
    for (const id of requestIds) {
      const item = runner.get(id);
      if (!item) continue;
      if (terminal(item.status)) runner.forget(id);
      else {
        for (const seat of item.seats) if (seat.runId) removeRun(o.root, seat.graphId, seat.runId);
        runner.store.remove(id);
      }
    }
    restoreRehearsalFiles(o.root, bookBefore, drawingsBefore, drawings);
    if (!o.deviceRoot) rmSync(deviceRoot, { recursive: true, force: true });
  }
}
