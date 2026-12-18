import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJournal } from '../../../loop-agent/journal.js';
import { appendMessage, createSession, loadSession } from '../../../session/index.js';
import { createInputLagProbe } from '../../../tui/input-lag-probe.js';
import { createInputLagRepair, repairInputLag } from '../../../tui/input-lag-repair.js';
import { createLoopWatchdog } from '../../../tui/loop-watchdog.js';
import { CHAT_DEFAULTS } from '../../../user-config/chat.js';
import type { SimWorldScenario } from '../types.js';

const keyWhy = 'Key-to-paint p90 3400.0 ms exceeded 1000 ms';
const stallWhy = 'Loop stall 6200.0 ms exceeded 5000 ms';

export async function attempt(stateRoot: string, sessionId: string, mode: string) {
  let clock = 0;
  let unreadable = false;
  const repair = createInputLagRepair(() => {
    if (unreadable) throw new Error('Measurement clock unavailable');
    return clock;
  });
  if (mode === 'key' || mode === 'both' || mode === 'boundary') {
    let beat = () => {};
    const probe = createInputLagProbe({
      now: () => clock, isBusy: () => false, log: () => {},
      setIntervalFn: fn => { beat = fn; return {}; }, clearIntervalFn: () => {},
      onKeyToPaint: ms => repair.note(sessionId, ms),
    });
    for (let i = 0; i < 20; i++) {
      clock += 20; beat();
      clock += 20; beat();
      probe.noteKey();
      clock += i < 17 ? 12 : mode === 'boundary' ? 1000 : 3400;
      probe.notePaint();
      beat();
    }
    probe.dispose();
  }
  if (mode !== 'key') {
    const watchdog = createLoopWatchdog({
      now: () => clock, log: () => {},
      setIntervalFn: () => ({}), clearIntervalFn: () => {},
      onStall: ms => repair.noteStall(sessionId, ms),
    });
    watchdog.sample(mode === 'boundary' ? 5000 : 6200);
    watchdog.dispose();
  }
  unreadable = mode === 'read-failure';
  const trigger = repair.claim(sessionId);
  if (!trigger) return null;
  equal(repair.claim(sessionId), null);
  return repairInputLag({ stateRoot, sessionId, ...trigger, modelId: 'synthetic' }, {
    mailPath: join(stateRoot, 'alerts.db'),
    config: { ...CHAT_DEFAULTS.autoCompact, preserveLastN: 4 },
    provider: {
      getContextWindow: () => 32_000,
      getAutoCompactThreshold: () => 0.8,
      async summarize(args) {
        if (mode === 'interrupt') process.exit(73);
        return { summary: 'Recovered history', modelUsed: 'synthetic', sourceMessageCount: args.messages.length };
      },
    },
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOMEOSTASIS-MEASURE-TO-ACTION-2',
  title: 'High key latency or loop stalls trigger silent session compaction',
  async run(ctx) {
    const previous = process.env.ELANOUS_SESSION_ROOT;
    const root = join(ctx.universeRoot, 'sessions');
    process.env.ELANOUS_SESSION_ROOT = root;
    try {
      for (const mode of ['key', 'stall', 'both', 'boundary', 'read-failure', 'write-failure', 'restart']) {
        const state = join(ctx.universeRoot, mode);
        const home = join(state, 'loop-agents', 'guardian');
        const since = Date.now();
        const rows = () => readJournal(home, since, Date.now() + 1);
        const notified = () => existsSync(join(state, 'alerts.db'));
        const id = createSession({ source: 'tui' }, root).id;
        const ts = new Date().toISOString();
        appendMessage(id, { role: 'user', content: 'Keep this request', ts }, root);
        for (let i = 0; i < 19; i++) {
          appendMessage(id, { role: 'assistant', content: `reply ${i} ${'text '.repeat(60)}`, ts }, root);
        }
        const messages = () => loadSession(id, root)?.messages;
        const before = messages();
        equal(before?.length, 20);
        if (mode === 'restart') {
          const child = spawnSync(process.execPath, ['-e', `import { attempt } from ${JSON.stringify(import.meta.path)};
            await attempt(${JSON.stringify(state)}, ${JSON.stringify(id)}, 'interrupt');`], { encoding: 'utf8' });
          equal(child.status, 73, child.stderr);
          deepStrictEqual(messages(), before);
          deepStrictEqual(rows(), []);
          equal(notified(), false);
          ctx.recorder.event('repair.interrupted', { exit: child.status, messages: messages()?.length, receipts: rows().length });
          // Restart with empty in-memory measurements. A new stall on the same session retries the repair.
        }
        if (mode === 'write-failure') {
          mkdirSync(state, { recursive: true });
          writeFileSync(join(state, 'loop-agents'), 'Not a directory');
        }
        const result = await attempt(state, id, mode);
        const journal = rows();
        const after = messages();
        ctx.recorder.event('guardian.compaction', {
          mode, fired: result?.fired ?? false, messages: after?.length, receiptWritten: result?.receiptWritten ?? false,
          receipts: journal.length, reasons: journal.map(row => row.why), notified: notified(),
        });
        equal(notified(), false);
        if (mode === 'boundary' || mode === 'read-failure') {
          equal(result, null);
          deepStrictEqual(after, before);
          deepStrictEqual(journal, []);
          continue;
        }
        equal(result?.fired, true);
        ok(after && after.length < 20);
        ok(after.some(row => row.content.includes('Recovered history')));
        ok(after.some(row => row.role === 'user' && row.content === 'Keep this request'));
        if (mode === 'write-failure') {
          equal(result?.receiptWritten, false);
          deepStrictEqual(journal, []);
          continue;
        }
        equal(result?.receiptWritten, true);
        equal(journal.length, 1);
        equal(journal[0]?.target, id);
        equal(journal[0]?.action, 'compact-input-lag');
        equal(journal[0]?.status, 'acted');
        equal(journal[0]?.why, mode === 'both' ? `${keyWhy} and ${stallWhy}` : mode === 'key' ? keyWhy : stallWhy);
      }
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = previous;
    }
    return { ok: true };
  },
}];
