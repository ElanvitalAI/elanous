import { join } from 'node:path';
import { loadQuestionPolicy } from '../../../kit/mail-route/question-policy.js';
import { mailRows } from '../../../kit/qa-ledger/ledger.js';
import { readMailQuestions } from '../../../kit/qa-ledger/ledger-live.js';
import { readQaRetroPolicy } from '../../../kit/qa-ledger/policy.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { Command } from 'commander';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import type { SimWorldScenario } from '../types.js';

export const peerQuestionDoneWhen: SimWorldScenario = {
  id: 'QA-UP-MAIL-QUESTION-HAND-HAND-5D85EA',
  title: 'self-service doors reduce unanswered peer mail below half the baseline in equal windows',
  async run(ctx) {
    const gate = loadQuestionPolicy();
    if (!gate.ok) return { ok: false, reason: 'question policy unavailable', diff: gate.reason };
    const qa = readQaRetroPolicy();
    const windowMs = qa.retro.windowH * 3_600_000;
    const start = Date.UTC(2026, 11, 6);
    const iso = (ms: number) => new Date(ms).toISOString();
    let now = start;
    const path = join(ctx.universeRoot, 'peer-questions.db');
    const openStore = () => new MsgStore(path, { now: () => new Date(now) });
    const scripted = [
      { body: 'Who owns the cell?', ref: 'cause:coordinator-owned-pool-empty', door: 'eln work who <cell>' },
      { body: 'Who can open this subcell?', ref: 'cause:missing-subcell', door: 'eln release checklist add <id> <title>' },
      { body: 'Who can open the prerequisite?', ref: 'cause:missing-prereq-cell', door: 'eln release checklist add <id> <title>' },
      { body: 'Did your observation include the retry?' },
      { body: 'Which failure did you see on the second run?' },
      { body: 'Can you confirm the first observation?', reply: 'Confirmed.' },
      { body: 'Do you have the second report?', reply: 'I have it.' },
      { body: 'Is your third review complete?', reply: 'Yes.' },
      { body: 'Can I reuse your fourth fixture?', reply: 'Yes, use the fixture as is.' },
    ];
    const from = 'HAND-101';
    const to = 'HAND-102';
    const machines = new Set<string>();
    const measure = async (since: number, enabled: boolean) => {
      const doors: string[] = [];
      for (const [i, event] of scripted.entries()) {
        now = since + (i + 1) * 60_000;
        const notices: string[] = [];
        const program = new Command();
        registerMsgCommands(program, {
          openStore, questionPolicy: enabled ? gate : null, questionLedgerDir: ctx.universeRoot,
          out: { log: (line) => notices.push(line), error: (line) => notices.push(line) },
          registerLogSink: async () => undefined,
          callerSeat: () => null,
          wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
          spawnMailFallback: () => {},
          setExitCode: (code) => { if (code !== 0) throw new Error(notices.join('\n')); },
        });
        await program.parseAsync([
          'msg', 'post', '--no-coalesce', '--from', from, '--to', to, '--kind', 'question', '--body', event.body,
          '--ref', `cell:SIM-PEER-${i}`, ...(event.ref ? ['--ref', event.ref] : []),
        ], { from: 'user' });
        const ledger = openStore();
        const posted = (() => {
          try { return ledger.listAfter(0).filter((row) => row.createdAt === iso(now)); }
          finally { ledger.close(); }
        })();
        const row = posted[0];
        if (posted.length !== 1 || !row) throw new Error(`Question ${i} did not produce exactly one mail row`);
        const door = event.door;
        if (enabled && door) {
          if (row.to !== gate.policy.batch.to || !row.body.includes(door) ||
              !row.refs?.some((ref) => ref.startsWith(gate.policy.kpi.enforcementRefPrefix)) ||
              !notices.some((line) => line.includes(`Owner: ${from}`) && line.includes(door))) {
            throw new Error(`Question ${i} did not return and archive its self-service answer`);
          }
          doors.push(door);
        } else if (row.to !== to || row.body !== event.body) {
          throw new Error(`Question ${i} was diverted from its peer`);
        }
        if (event.reply) {
          const store = openStore();
          try { store.post({ from: to, to: from, body: event.reply, replyTo: row.id, kind: 'reply' }); }
          finally { store.close(); }
        }
      }
      const store = openStore();
      try {
        const mail = readMailQuestions(store, iso(since), iso(since + windowMs), qa.ledger.mail, { machines });
        const peers = mailRows(mail, { cos: qa.ledger.cos, docPrefixes: qa.ledger.docPrefixes, machines })
          .filter((row) => row.cause === 'mail:question:HAND→HAND');
        return { questions: peers.length, unanswered: peers.filter((row) => row.unanswered || row.closedWithout).length, doors };
      } finally { store.close(); }
    };

    const baseline = await measure(start, false);
    const shipped = await measure(start + windowMs, true);
    ctx.recorder.event('peer-question-window', { windowMs, baseline, shipped });
    if (baseline.questions === 9 && baseline.unanswered === 5 && shipped.questions === 6 &&
        shipped.doors.length === 3 && shipped.unanswered === 2 && shipped.unanswered * 2 < baseline.unanswered) {
      return { ok: true };
    }
    return { ok: false, reason: 'peer question done-when missed', diff: JSON.stringify({ baseline, shipped }) };
  },
};
