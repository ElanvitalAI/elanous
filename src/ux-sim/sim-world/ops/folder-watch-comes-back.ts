import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { wireSessionDirWatch } from '../../../nexus/api/session-dir-watch.js';
import { createLiveWatch, loadLiveWatchPolicy, type LiveListener } from '../../../util/live-watch.js';
import type { SimWorldScenario } from '../types.js';

// 12-25 19:53 KST: the macOS service behind fs.watch was started again on two Macs. Watches of running programs stayed silent for good, with no
// error; a watch asked for afterwards was told again. The service here does the same: a restart forgets every watch it had.
class Service {
  up = true;
  asked = 0;
  refused: string | null = null;
  private told = new Set<{ path: string; listener: LiveListener }>();
  watch = (path: string, _options: unknown, listener: LiveListener) => {
    const row = { path, listener };
    this.asked++;
    if (path === this.refused) throw new Error('EMFILE: too many open files');
    if (this.up) this.told.add(row);
    return { close: () => { this.told.delete(row); }, on: () => undefined };
  };
  restart(up: boolean): void { this.up = up; this.told.clear(); }
  change(file: string): void { for (const row of [...this.told]) if (row.path === dirname(file)) row.listener('rename', basename(file)); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FOLDER-WATCH-COMES-BACK',
  title: 'A folder watch that macOS forgot returns by itself, tells what was missed once, and asks rarely while the service is away',
  engines: ['graph'],
  async run({ universeRoot }) {
    const root = join(universeRoot, 'sessions'), mark = join(universeRoot, 'mark');
    mkdirSync(root, { recursive: true });
    const service = new Service(), lines: string[] = [], seen: string[] = [];
    const clock: { beat: (() => void) | null } = { beat: null };
    const beats = (n: number): void => { for (let i = 0; i < n; i++) clock.beat?.(); };
    const watch = createLiveWatch({
      watch: service.watch,
      beat: { dir: mark, touch: () => service.change(join(mark, 'mark')), end: () => undefined },
      every: (_ms, run) => { clock.beat = run; return () => { clock.beat = null; }; },
      policy: loadLiveWatchPolicy(),
      log: line => { lines.push(line); },
    });
    const bus = { publish: (event: { kind: string; detail?: unknown }) => { const { sessionId } = event.detail as { sessionId: string }; seen.push(`${event.kind}:${sessionId}`); } };
    const stop = wireSessionDirWatch(bus as never, { root, watch });
    const session = (id: string): void => { const file = join(root, `${id}.jsonl`); writeFileSync(file, '{}\n'); service.change(file); };
    const said = (): number => lines.length; // read as a number each time
    const wrong = (diff: string) => { stop(); return { ok: false, diff: `${diff} · seen ${seen.join(' ')} · asked ${service.asked} · ${lines.join(' | ')}` }; };

    session('before'); beats(50);
    if (seen.join() !== 'session.created:before' || service.asked !== 2 || said() !== 0) return wrong('A healthy watch was asked for again');
    // The service starts again: one session is made while nobody is told.
    service.restart(true); session('missed');
    if (seen.length !== 1) return wrong('The forgotten watch was told');
    beats(6); session('after');
    if (seen.slice(1).join() !== 'session.created:missed,session.created:after') return wrong('The watch did not come back with what was missed');
    if (said() !== 2) return wrong('The silence and the return are one line each');
    // Edge: the service stays away for two hours. Few attempts, one line, and it still comes back.
    const asked = service.asked;
    service.restart(false); beats(720);
    if (service.asked - asked > 20 || said() !== 3) return wrong(`Too many attempts while the service was away: ${service.asked - asked}`);
    service.up = true; session('late'); beats(130);
    if (seen.at(-1) !== 'session.created:late' || said() !== 4) return wrong('It did not come back after a long absence');
    // Edge: the service returns, but this one folder cannot be watched at that moment. It is asked for again and tells what was missed.
    service.restart(true); service.refused = root; beats(6); session('refused'); beats(3);
    if (seen.at(-1) !== 'session.created:late' || said() !== 6) return wrong('A refused folder was told');
    service.refused = null; beats(1); session('again');
    if (seen.slice(-2).join() !== 'session.created:refused,session.created:again') return wrong('The refused folder did not come back');
    // Edge: a closed watch stays closed, and the beat ends with the last one.
    const count = seen.length;
    stop(); service.restart(true); session('closed'); beats(20);
    return seen.length === count && clock.beat === null ? { ok: true } : wrong('A closed watch spoke again');
  },
}];
