// WATCH-COMES-BACK — a folder watch that returns by itself after macOS stops telling.
//
// S: `fs.watch` on macOS asks the system service fseventsd. C: when that service restarts, every watch of a running program goes silent without
// an error, for good (12-25, measured on two Macs); a new watch in the same program is told again. A: one beat for the whole program. It touches a
// mark in a folder of its own and listens for it. No answer to several beats in a row = every watch is asked for again and each listener is
// called once with no file name, because something may have changed in between.
// 세 얼굴: 관측 = one line at the silence and one at the return · 판단 근거 = beats without an answer, not time (a sleeping or busy program does not
// count) · 수복 = watch again, slower after each failure.
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync, utimesSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';

export interface LiveWatchOptions { readonly recursive?: boolean; readonly persistent?: boolean }
export type LiveListener = (event: string, filename: string | null) => void;
export interface LiveWatcher { close(): void; on(event: 'error', listener: (error: Error) => void): LiveWatcher }
interface RawWatcher { close(): void; on(event: 'error', listener: (error: Error) => void): unknown }
export interface LiveWatchDeps {
  readonly watch: (path: string, options: LiveWatchOptions, listener: LiveListener) => RawWatcher;
  /** Touch the mark; `null` = no beat on this system (Linux watches live in the kernel and have no service to lose). */
  readonly beat: { readonly dir: string; readonly touch: () => void; readonly end: () => void } | null;
  readonly every: (ms: number, run: () => void) => () => void;
  readonly log: (line: string) => void;
  readonly policy: LiveWatchPolicy;
}

export interface LiveWatchPolicy { readonly beatMs: number; readonly deafBeats: number; readonly maxPauseBeats: number }
export function loadLiveWatchPolicy(raw: unknown = parse(readFileSync(join(policiesDir(), 'live-watch.yaml'), 'utf8'))): LiveWatchPolicy {
  const row = raw as Record<string, unknown>;
  const whole = (key: string): number => { const n = row[key]; if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error(`live-watch.yaml ${key} is not a whole number above 0`); return n; };
  return { beatMs: whole('beat_ms'), deafBeats: whole('deaf_beats'), maxPauseBeats: whole('max_pause_beats') };
}

interface Entry { path: string; options: LiveWatchOptions; listener: LiveListener; raw: RawWatcher | null; errors: Array<(error: Error) => void> }

/** One keeper per program. Tests make their own. */
export function createLiveWatch(deps: LiveWatchDeps): (path: string, options: LiveWatchOptions, listener: LiveListener) => LiveWatcher {
  const entries = new Set<Entry>();
  let mark: RawWatcher | null = null, stop: (() => void) | null = null;
  let unheard = 0, attempts = 0, pause = deps.policy.deafBeats;

  const fail = (entry: Entry, error: Error): void => { for (const tell of entry.errors) tell(error); };
  const arm = (entry: Entry): void => {
    entry.raw = deps.watch(entry.path, entry.options, entry.listener);
    entry.raw.on('error', error => fail(entry, error));
  };
  const listen = (dir: string): void => {
    mark?.close(); mark = null;
    try {
      const mine: RawWatcher = deps.watch(dir, { persistent: false }, () => { if (mark === mine) heard(); });
      mine.on('error', () => { /* no answer to the next beats says the same */ });
      mark = mine;
    } catch { /* tried again after the pause */ }
  };
  const heard = (): void => {
    unheard = 0;
    if (attempts === 0) return;
    deps.log(`[watch] told again after ${attempts} new watch(es): ${entries.size} folder watch(es) renewed`);
    attempts = 0; pause = deps.policy.deafBeats;
    for (const entry of [...entries]) {
      if (!entries.has(entry)) continue; // closed by a listener of this round
      try { entry.raw?.close(); entry.raw = null; arm(entry); } catch (error) { fail(entry, error instanceof Error ? error : new Error(String(error))); }
      try { if (entries.has(entry)) entry.listener('change', null); } catch { /* one listener does not stop the others */ }
    }
  };
  /** A folder that could not be watched when the others returned: asked again at each beat, told once when it is back. */
  const again = (): void => {
    for (const entry of [...entries]) {
      if (entry.raw || !entries.has(entry)) continue;
      try { arm(entry); } catch { continue; /* its caller was told the first time */ }
      try { entry.listener('change', null); } catch { /* one listener does not stop the others */ }
    }
  };
  const start = (): void => {
    const beat = deps.beat;
    if (!beat || stop) return;
    unheard = 0; attempts = 0; pause = deps.policy.deafBeats;
    try { beat.touch(); } catch { /* the first beat tries again */ } // the folder is there before it is watched
    listen(beat.dir);
    stop = deps.every(deps.policy.beatMs, () => {
      if (unheard >= pause) {
        if (attempts++ === 0) deps.log(`[watch] not told of ${unheard} own changes in a row: folder watches are silent, watching again`);
        pause = Math.min(pause * 2, deps.policy.maxPauseBeats); unheard = 0;
        listen(beat.dir);
      }
      again();
      unheard++;
      try { beat.touch(); } catch { unheard = 0; /* the mark cannot be written: nothing is known about the watches */ }
    });
  };
  return (path, options, listener) => {
    const entry: Entry = { path, options, listener, raw: null, errors: [] };
    arm(entry); // an error here is the caller's, as with fs.watch
    entries.add(entry); start();
    const handle: LiveWatcher = {
      close() {
        if (!entries.delete(entry)) return;
        entry.raw?.close(); entry.raw = null;
        if (entries.size === 0) { stop?.(); stop = null; mark?.close(); mark = null; try { deps.beat?.end(); } catch { /* the next program sweeps it */ } }
      },
      on(_event, tell) { entry.errors.push(tell); return handle; },
    };
    return handle;
  };
}

const MARK_DIR = /^elw-(\d+)$/u;
const gone = (pid: number): boolean => { try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; } };
function macBeat(): NonNullable<LiveWatchDeps['beat']> {
  const root = realpathSync(tmpdir()), dir = join(root, `elw-${process.pid}`), file = join(dir, 'mark');
  const drop = (folder: string): void => { try { unlinkSync(join(folder, 'mark')); } catch { /* none */ } try { rmdirSync(folder); } catch { /* not empty or gone: stays */ } };
  for (const name of readdirSync(root)) { const pid = Number(MARK_DIR.exec(name)?.[1]); if (pid > 1 && pid !== process.pid && gone(pid)) drop(join(root, name)); }
  mkdirSync(dir, { recursive: true }); writeFileSync(file, '');
  return { dir, touch: () => { mkdirSync(dir, { recursive: true }); writeFileSync(file, String(Date.now())); const now = new Date(); utimesSync(file, now, now); }, end: () => drop(dir) };
}

let shared: ReturnType<typeof createLiveWatch> | undefined;
/** `fs.watch` that comes back. A listener called with `null` as the file name reads its folder again. */
export function liveWatch(path: string, options: LiveWatchOptions, listener: LiveListener): LiveWatcher {
  if (!shared) {
    let beat: LiveWatchDeps['beat'] = null, policy: LiveWatchPolicy = { beatMs: 1, deafBeats: 1, maxPauseBeats: 1 }; // never read without a beat
    if (process.platform === 'darwin') try { policy = loadLiveWatchPolicy(); beat = macBeat(); } catch { /* no policy or temporary folder: watch as before */ }
    shared = createLiveWatch({
      watch: (p, o, l) => watch(p, o, (event, name) => l(event, name === null || name === undefined ? null : String(name))) as RawWatcher,
      beat, policy,
      every: (ms, run) => { const timer = setInterval(run, ms); timer.unref?.(); return () => clearInterval(timer); },
      log: line => { void import('../debug/log.js').then(m => m.debug.log('watch', line)).catch(() => { /* a lost line stops no watch */ }); },
    });
  }
  return shared(path, options, listener);
}
