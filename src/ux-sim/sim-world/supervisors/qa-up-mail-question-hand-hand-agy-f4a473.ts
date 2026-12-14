// QA-UP-MAIL-QUESTION-HAND-HAND-AGY-F4A473 — HAND questions to agy hands (HAND-AGY-n) reach the peer self-service policy
// before sending. Baseline (no policy) vs current (question-routing.yaml) over the same 4h ledger window, then the
// isolated-tree CLI posts one matched and one unmatched question.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { routeAtEntrance, type EntranceEnvelope } from '../../../kit/mail-route/entrance.js';
import { loadQuestionPolicy } from '../../../kit/mail-route/question-policy.js';
import { readMailQuestions } from '../../../kit/qa-ledger/ledger-live.js';
import { mailRows } from '../../../kit/qa-ledger/ledger.js';
import { readQaRetroPolicy } from '../../../kit/qa-ledger/policy.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const CAUSE = 'mail:question:HAND→HAND-AGY';
const ASKS: ReadonlyArray<readonly [string, string, boolean]> = [
  ['HAND-AGY-3', 'cause:missing-prereq-cell', false],
  ['HAND-AGY-3', 'cause:missing-subcell', false],
  ['HAND-AGY-4', 'cause:coordinator-owned-pool-empty', false],
  ['HAND-AGY-3', 'cause:unknown', true],
  ['HAND-AGY-4', 'cause:unknown', true],
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QA-UP-MAIL-QUESTION-HAND-HAND-AGY-F4A473',
  title: 'HAND questions to agy hands get the peer policy door; unanswered share drops below half',
  async run(ctx) {
    const root = join(ctx.universeRoot, `qa-mail-agy-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const stores = [new MsgStore(join(root, 'baseline.db')), new MsgStore(join(root, 'current.db'))];
    const policy = readQaRetroPolicy();
    const options = { classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true, questionLedgerDir: null, questionJev: null };
    try {
      for (const [index, store] of stores.entries()) {
        for (const [to, ref, answered] of ASKS) {
          const envelope: EntranceEnvelope = { from: 'HAND-20', to, kind: 'question', body: 'Who unblocks this?', refs: [ref] };
          await routeAtEntrance(envelope, { ...options, questionPolicy: index === 0 ? null : loadQuestionPolicy() });
          const posted = store.append({ from: envelope.from, to: envelope.to, body: envelope.body, refs: envelope.refs, kind: 'question' });
          if (answered) store.append({ from: to, to: 'HAND-20', kind: 'reply', replyTo: posted.id, body: 'Done.' });
        }
      }
      const now = Date.now();
      const since = new Date(now - 4 * 60 * 60_000).toISOString();
      const until = new Date(now + 60_000).toISOString();
      const rows = stores.map(store => mailRows(readMailQuestions(store, since, until, policy.ledger.mail, { machines: new Set() }), { cos: policy.ledger.cos, docPrefixes: policy.ledger.docPrefixes, machines: new Set() }));
      const counts = rows.map(part => part.filter(row => row.cause === CAUSE)).map(part => ({ total: part.length, noAnswer: part.filter(row => row.unanswered || row.closedWithout).length }));
      const rerouted = rows[1]!.filter(row => row.cause === 'mail:question:HAND→COS').length;
      const cliOptions = { mode: 'spawn' as const, stateRoot: root, configRoot: root, env: { HOME: root, BUN_TEST: undefined, NODE_ENV: undefined }, allowPaths: [['msg', 'post']] };
      const matched = await simCli(['--test', root, '--config-dir', root, 'msg', 'post', '--from', 'HAND-20', '--to', 'HAND-AGY-3', '--kind', 'question', '--ref', 'cause:missing-prereq-cell', '--body', 'Who can open the prerequisite?'], cliOptions);
      const unmatched = await simCli(['--test', root, '--config-dir', root, 'msg', 'post', '--from', 'HAND-20', '--to', 'HAND-AGY-4', '--kind', 'question', '--ref', 'cause:unknown', '--body', 'What did you see on that run?'], cliOptions);
      ctx.recorder.event('mail.qa-up-question-agy', { counts, rerouted, matched, unmatched });
      const ok = counts[0]?.total === 5 && counts[0]?.noAnswer === 3
        && counts[1]?.total === 2 && counts[1]?.noAnswer === 0
        && rerouted === 3
        && matched.exitCode === 0 && matched.stderr.includes('peer-open-prerequisite') && matched.stdout.includes('→ COS')
        && unmatched.exitCode === 0 && !unmatched.stdout.includes('→ COS');
      return ok ? { ok: true } : { ok: false, reason: 'qa-up-mail-question-agy-mismatch', diff: JSON.stringify({ counts, rerouted, matched, unmatched }) };
    } finally { for (const store of stores) store.close(); }
  },
}];
