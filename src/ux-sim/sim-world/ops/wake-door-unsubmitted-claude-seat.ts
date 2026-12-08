import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { MAIL_WAKE_LINE, MAIL_WAKE_WITHIN_MS, startMailWakeWatcher } from '../../../els/mail-wake-watcher.js';
import { emptyJournal } from '../../../els/space.js';
import { openMsgStore, readUnreadSummary } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAKE-DOOR-UNSUBMITTED-CLAUDE-SEAT',
  title: 'An unsubmitted seat mail wake is retried once',
  async run(ctx) {
    const observed: Array<{ case: string; writes: number; starts: number; result: string | null; reason: string | null; elapsedMs: number }> = [];
    for (const [index, variant] of (['swallow-once', 'human-draft', 'busy-to-idle', 'swallow-twice', 'multiline-draft'] as const).entries()) {
      const root = join(ctx.universeRoot, variant);
      const dbPath = join(root, 'messages.db');
      const receiptsPath = join(root, 'mail-wake.jsonl');
      const store = openMsgStore(dbPath);
      store.post({ from: 'SIM-SENDER', to: 'SIM-SEAT', body: 'Please act on this mail' });
      let journal = emptyJournal();
      let clock = 1_796_000_000_000 + index * 100_000;
      let screen = variant === 'human-draft' ? '❯ hello' : variant === 'multiline-draft' ? `❯ ${MAIL_WAKE_LINE}\n  more text a human added` : variant === 'busy-to-idle' ? 'Turn running · esc to interrupt\n❯ ' : '❯ ';
      let writes = 0;
      let enters = 0;
      let starts = 0;
      const listeners = new Set<(text: string) => void>();
      const pty: ElsPty = {
        id: 'synthetic-pty', processBinding: { pid: 1, generation: 'synthetic-1', start: 'sim-start' },
        isAlive: () => true, renderScreen: async () => screen, bracketedPasteEnabled: () => true,
        write: () => { throw new Error('expected complete PTY writes'); },
        writeAll: async (data) => {
          writes++;
          clock += 1_000;
          if (data !== '\r' && data !== `\x1b[200~${MAIL_WAKE_LINE}\x1b[201~\r`) throw new Error(`unexpected PTY input: ${JSON.stringify(data)}`);
          if (data !== '\r') screen = `❯ ${MAIL_WAKE_LINE}`;
          enters++;
          if (enters > (variant === 'swallow-twice' ? 2 : 1)) { screen = 'Turn running · esc to interrupt\n❯ '; starts++; }
          for (const listener of listeners) listener(screen);
        },
        onOutput: (cb) => { listeners.add(cb); return { dispose: () => { listeners.delete(cb); } }; },
        onExit: () => {}, kill: () => {},
      };
      const core = createElsCore({ load: () => journal, save: next => { journal = next; }, spawn: () => pty, now: () => clock });
      core.start();
      const created = core.newPane({ ws: 'sim', cwd: root, command: ['claude'], seatIdentity: 'SIM-SEAT' });
      if (created.exitCode !== 0) throw new Error(created.message);
      const watcher = startMailWakeWatcher(core, {
        now: () => clock, ledgerPath: dbPath, receiptsPath,
        unreadBadge: () => readUnreadSummary('SIM-SEAT', dbPath), runtimeOf: () => 'external-cli',
        subscribeLedger: () => () => {},
        scheduleCheck: () => () => {}, // The scene explicitly advances the busy-to-idle event and checks the same watcher.
      });
      try {
        if (variant === 'busy-to-idle') {
          await new Promise(resolve => setTimeout(resolve, 0));
          await watcher.check();
          screen = '❯ ';
          for (const listener of listeners) listener(screen);
          await watcher.check();
        }
        const draft = variant === 'human-draft' || variant === 'multiline-draft';
        for (let tick = 0; tick < 100 && !draft && !existsSync(receiptsPath); tick++)
          await new Promise(resolve => setTimeout(resolve, 100));
        // A draft must stay untouched: give the first sweep's in-flight submit path time to write (it must not).
        for (let tick = 0; tick < 20 && draft && writes === 0 && !existsSync(receiptsPath); tick++)
          await new Promise(resolve => setTimeout(resolve, 100));
        await watcher.check(); // Repeated sweeps must not submit a third time.
        const rows = existsSync(receiptsPath) ? readFileSync(receiptsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { result: string; reason?: string }) : [];
        const outcome = { case: variant, writes, starts, result: rows[0]?.result ?? null,
          reason: rows[0]?.reason ?? null, elapsedMs: clock - (1_796_000_000_000 + index * 100_000) };
        observed.push(outcome);
        ctx.recorder.event('mail-wake', outcome);
      } finally { watcher.stop(); core.stopAll(); store.close(); }
    }
    const [once, human, busy, twice, multi] = observed;
    const ok = once?.writes === 2 && once.starts === 1 && once.result === 'resubmitted' && once.elapsedMs < MAIL_WAKE_WITHIN_MS
      && human?.writes === 0 && human.starts === 0 && human.result === null
      && busy?.writes === 2 && busy.starts === 1 && busy.result === 'resubmitted' && busy.elapsedMs < MAIL_WAKE_WITHIN_MS
      && twice?.writes === 2 && twice.starts === 0 && twice.result === 'unsubmitted' && typeof twice.reason === 'string'
      && multi?.writes === 0 && multi.starts === 0 && multi.result === null;
    ctx.recorder.event('simkit.metric', { tasks: 5, completed: ok ? 5 : 0, timeMs: Math.max(...observed.map(row => row.elapsedMs)) });
    return ok ? { ok: true } : { ok: false, reason: 'mail wake recovery contract failed', diff: JSON.stringify(observed) };
  },
}];
