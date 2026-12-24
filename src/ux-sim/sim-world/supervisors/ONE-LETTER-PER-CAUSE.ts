// ONE-LETTER-PER-CAUSE: on 12-23 the stage meter timed out on every run from 06:32. Each window sent its owner an exception letter, the same
// failure an outcome alarm and two health letters, and all of them would have stayed open after the meter worked again.
import { Database } from 'bun:sqlite';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listFires, openTriggerRegistry, registerTrigger, retryWindow, tickTriggers, type TriggerDecl } from '../../../loops/trigger-registry.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import type { SimWorldScenario } from '../types.js';

type Letter = { letter: string; state: string };
const START = Date.parse('2026-12-22T21:30:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-LETTER-PER-CAUSE',
  title: 'A schedule that fails for one cause has one open letter at each address, a new cause writes a new one, and the run that works closes them all, also when the first try to close them fails',
  async run({ universeRoot: root, recorder }) {
    // The real trigger tick with its own letter doors on the message store of the universe. Made here: the clock, the runner and one broken store door.
    const world = (id: string, hang: boolean) => {
      const home = join(root, id), goal = join(home, 'goal'), pack = join(home, 'pack'), at = { clock: new Date(START), end: 'timed out after 90000 ms (pid 11)', shut: '' as '' | 'all' | 'one' }; for (const dir of [join(home, 'msg'), pack]) mkdirSync(dir, { recursive: true });
      const live = new Set<number>(); let pid = 10;
      writeFileSync(join(pack, 'scene.yaml'), `graph_id: ${id}\n`);
      const deps = tickDeps({ now: () => at.clock, isolate: null, hqGate: null, outcomes: {}, probes: {} as never,
        // `hang`: runs that never end, so the tick itself stops each one at its time limit and writes its run id into the reason.
        launcher: hang ? { root: pack, timeouts: { defaultSec: 90, perGraph: {}, lagWarnSec: 600, deferSec: 30, hqMax: 4 }, start: async () => { live.add(++pid); return { pid, pidStartedAt: at.clock.toISOString() }; }, alive: (p: number) => live.has(p), stop: (p: number) => { live.delete(p); return `stopped pid ${p}`; } } : null,
        runGraph: async (_decl: unknown, _input: unknown, runId: string) => {
          if (at.end) return { status: 'failed', runId, error: at.end };
          writeFileSync(goal, 'x'); utimesSync(goal, at.clock, at.clock);
          return { status: 'done', runId };
        } } as never, process.cwd(), home);
      const close = deps.answerCards!; let refused = 0;
      deps.answerCards = cards => { if (at.shut) refused++; if (at.shut === 'all') throw new Error('database is locked'); return close(at.shut ? cards.slice(1) : cards); };
      const db = openTriggerRegistry(home);
      registerTrigger(db, { graphId: id, file: 'scene.yaml', owner: 'BRD', cron: '*/5 * * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: goal },
        goalDeadlineMin: 15, maxAttempts: 1, backoffSec: [60], cutoverAfter: 1, staleAfterMin: 15, memo: false } as TriggerDecl);
      const letters = (): Letter[] => { const m = new Database(join(home, 'msg/messages.db'), { readonly: true });
        try { return m.query(`SELECT m.recipient || ' ' || substr(m.body, 1, instr(m.body, ']')) AS letter, coalesce(a.status, 'open') AS state FROM msg_messages m
          LEFT JOIN msg_message_acks a ON a.message_id = m.id AND a.recipient = m.recipient ORDER BY m.id`).all() as Letter[]; } finally { m.close(); } };
      return { db, at, letters, refused: () => refused, tick: async (min: number) => { at.clock = new Date(START + min * 60_000); await tickTriggers(db, deps); } };
    };
    const open = (all: Letter[]) => all.filter(x => x.state === 'open').map(x => x.letter).sort(), states = (all: Letter[]) => [...new Set(all.map(x => x.state))];
    const a = world('scene-meter', false), b = world('scene-hang', true);
    try {
      for (const [min, pid] of [[0, 11], [5, 12], [10, 13], [15, 14]] as const) { a.at.end = `timed out after 90000 ms (pid ${pid})`; await a.tick(min); }
      const sameCause = open(a.letters());
      a.at.end = 'no space left on device'; await a.tick(20); await a.tick(25);
      const newCause = a.letters().length;
      await a.tick(140); await a.tick(141); // the answer is overdue: that letter takes the place of the first one
      const overdue = open(a.letters());
      // The last failed window is run again and works, while the store cannot be written, and then while it refuses one letter of the five.
      const last = listFires(a.db, 'scene-meter').find(f => f.status === 'exception')!.window;
      a.at.end = ''; a.at.shut = 'all'; const again = retryWindow(a.db, 'scene-meter', last, a.at.clock); await a.tick(142); await a.tick(143);
      const none = open(a.letters()).length; a.at.shut = 'one'; await a.tick(144);
      const shut = { refused: a.refused() > 1, open: [none, open(a.letters()).length] };
      a.at.shut = ''; await a.tick(145);
      // Runs that hang: the tick stops each one, and every reason carries another run id.
      for (let min = 0; min <= 90; min += 4) await b.tick(min);
      const stopped = listFires(b.db, 'scene-hang').filter(f => f.status === 'exception'), reasons = new Set(stopped.map(f => f.error)).size;
      const seen = { sameCause, newCause, overdue, again, shut, after: states(a.letters()), hang: { windows: stopped.length >= 4 || listFires(b.db, 'scene-hang').map(f => `${f.window.slice(11, 16)} ${f.status} ${f.error?.slice(0, 40)}`), reasonsDiffer: reasons === stopped.length, letters: open(b.letters()) } };
      recorder.event('trigger.letters', seen);
      const all = ['BRD [graph-trigger exception]', 'BRD [trigger-health]', 'OP [trigger-health]', 'RUN-DOCTOR [trigger-health]'];
      const want = { sameCause: all, newCause: 5, overdue: ['BRD [graph-trigger exception]', ...all], again: true, shut: { refused: true, open: [5, 1] }, after: ['done'], hang: { windows: true, reasonsDiffer: true, letters: all } };
      return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'One failure left more than one open letter at an address, or a letter stayed open after the run worked', diff: JSON.stringify({ seen, want }) };
    } finally { a.db.close(); b.db.close(); }
  },
}];
