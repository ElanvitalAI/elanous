import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { openMsgStore } from '../../../msg/msg-store.js';
import { readJournal } from '../../../loop-agent/journal.js';
import { appendMessage, createSession, loadSession } from '../../../session/index.js';
import { createInputLagProbe } from '../../../tui/input-lag-probe.js';
import { createInputLagRepair, repairInputLag } from '../../../tui/input-lag-repair.js';
import { CHAT_DEFAULTS } from '../../../user-config/chat.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOMEOSTASIS-MEASURE-TO-ACTION',
  title: 'Slow TUI input triggers session compaction and alerts only on failure',
  async run(ctx) {
    const since = Date.now();
    const root = join(ctx.universeRoot, 'sessions');
    const mailPath = join(ctx.universeRoot, 'alerts.db');
    const previousRoot = process.env.ELANOUS_SESSION_ROOT;
    process.env.ELANOUS_SESSION_ROOT = root;
    try {
      for (const fail of [false, true]) {
        const sessionId = createSession({ source: 'tui' }, root).id;
        const human = 'Preserve this human message verbatim';
        const ts = new Date().toISOString();
        appendMessage(sessionId, { role: 'user', content: human, ts }, root);
        for (let i = 0; i < 19; i++) {
          appendMessage(sessionId, { role: 'assistant', content: `reply ${i} ${'text '.repeat(60)}`, ts }, root);
        }
        let clock = 0;
        let beat = () => {};
        const repair = createInputLagRepair(() => clock);
        const probe = createInputLagProbe({
          now: () => clock,
          setIntervalFn: (fn) => { beat = fn; return {}; },
          clearIntervalFn: () => {},
          isBusy: () => false,
          log: () => {},
          onKeyToPaint: (ms) => repair.note(sessionId, ms),
        });
        for (let i = 0; i < 20; i++) {
          // Two regular heartbeats between keys keep the previous key's delay out of the next key.
          clock += 20; beat();
          clock += 20; beat();
          probe.noteKey();
          clock += i < 17 ? 12 : 3400;
          probe.notePaint();
          beat();
        }
        probe.dispose();
        const p90 = repair.claim(sessionId)?.p90;
        equal(p90, 3400);
        ok(p90 !== undefined);
        const before = loadSession(sessionId, root)?.messages;
        const outcome = await repairInputLag({ stateRoot: ctx.universeRoot, sessionId, p90 }, {
          config: { ...CHAT_DEFAULTS.autoCompact, preserveLastN: 4 },
          mailPath,
          provider: {
            getContextWindow: () => 32_000,
            getAutoCompactThreshold: () => 0.8,
            async summarize(args) {
              if (fail) throw new Error('Synthetic summarizer failure');
              return { summary: 'Compacted session history', modelUsed: 'synthetic', sourceMessageCount: args.messages.length };
            },
          },
        });
        const after = loadSession(sessionId, root)?.messages;
        equal(outcome.fired, !fail);
        if (fail) {
          deepStrictEqual(after, before);
          const mail = openMsgStore(mailPath);
          try {
            const alerts = mail.list('RUN-DOCTOR');
            equal(alerts.length, 1);
            equal(alerts[0]?.kind, 'alert');
            ok(alerts[0]?.body.includes('p90 3400.0 ms'));
          } finally {
            mail.close();
          }
        } else {
          equal(existsSync(mailPath), false);
          equal(outcome.before, 20);
          ok(after && after.length < 20);
          ok(after.some(row => row.role === 'user' && row.content === human));
          ok(after.some(row => row.content.includes('Compacted session history')));
        }
        equal(repair.claim(sessionId), null);
        ctx.recorder.event('tui.input-lag.repaired', { p90, compacted: outcome.fired, alertStoreWritten: existsSync(mailPath) });
      }
      const rows = readJournal(join(ctx.universeRoot, 'loop-agents', 'guardian'), since, Date.now() + 1);
      deepStrictEqual(rows.map(row => [row.action, row.status, row.why]).sort((a, b) => a[1]!.localeCompare(b[1]!)), [
        ['compact-input-lag', 'acted', 'Key-to-paint p90 3400.0 ms exceeded 1000 ms'],
        ['compact-input-lag', 'failed', 'Key-to-paint p90 3400.0 ms exceeded 1000 ms'],
      ]);
    } finally {
      if (previousRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
      else process.env.ELANOUS_SESSION_ROOT = previousRoot;
    }
    return { ok: true };
  },
}];
