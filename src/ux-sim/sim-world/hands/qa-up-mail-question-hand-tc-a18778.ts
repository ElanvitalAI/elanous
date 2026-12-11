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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QA-UP-MAIL-QUESTION-HAND-TC-A18778',
  title: 'Delegated prerequisite questions and the QA mail ledger',
  async run(ctx) {
    const root = join(ctx.universeRoot, `qa-mail-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const stores = [new MsgStore(join(root, 'baseline.db')), new MsgStore(join(root, 'current.db'))];
    const policy = readQaRetroPolicy();
    const options = { classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true, questionLedgerDir: null, questionJev: null };
    try {
      for (const [index, store] of stores.entries()) {
        for (const ref of ['cause:missing-prereq-cell', 'cause:missing-subcell', 'cause:unknown']) {
          const envelope: EntranceEnvelope = { from: 'HAND-20', to: 'TC', kind: 'question', body: 'Where is the next door?', refs: [ref] };
          await routeAtEntrance(envelope, { ...options, questionPolicy: index === 0 ? null : loadQuestionPolicy() });
          const posted = store.append({ from: envelope.from, to: envelope.to, body: envelope.body, refs: envelope.refs, kind: 'question' });
          if (ref === 'cause:unknown') store.append({ from: 'TC', to: 'HAND-20', kind: 'reply', replyTo: posted.id, body: 'Proceed via the owner.' });
        }
      }
      const now = Date.now();
      const since = new Date(now - 4 * 60 * 60_000).toISOString();
      const until = new Date(now + 60_000).toISOString();
      const rows = stores.map(store => mailRows(readMailQuestions(store, since, until, policy.ledger.mail, { machines: new Set() }), { cos: policy.ledger.cos, docPrefixes: policy.ledger.docPrefixes, machines: new Set() }));
      const targets = rows.map(part => part.filter(row => row.cause === 'mail:question:HAND→TC'));
      const counts = targets.map(part => ({ total: part.length, noAnswer: part.filter(row => row.unanswered || row.closedWithout).length }));
      const rerouted = rows[1]!.filter(row => row.cause === 'mail:question:HAND→COS').length;
      const cli = await simCli(['--test', root, '--config-dir', root, 'msg', 'post', '--from', 'HAND-20', '--to', 'TC', '--kind', 'question', '--ref', 'cause:missing-prereq-cell', '--body', 'Where is the next door?'], {
        mode: 'spawn', stateRoot: root, configRoot: root, env: { HOME: root, BUN_TEST: undefined, NODE_ENV: undefined }, allowPaths: [['msg', 'post']],
      });
      const cliOptions = { mode: 'spawn' as const, stateRoot: root, configRoot: root, env: { HOME: root, BUN_TEST: undefined, NODE_ENV: undefined }, allowPaths: [['msg', 'post'], ['qa', 'ledger']] };
      const unknown = await simCli(['--test', root, '--config-dir', root, 'msg', 'post', '--from', 'HAND-20', '--to', 'TC', '--kind', 'question', '--ref', 'cause:unknown', '--body', 'What is the owner decision?'], cliOptions);
      const id = /^#(\d+)/u.exec(unknown.stdout)?.[1];
      const reply = id ? await simCli(['--test', root, '--config-dir', root, 'msg', 'post', '--from', 'TC', '--to', 'HAND-20', '--kind', 'reply', '--reply-to', id, '--body', 'Proceed via the owner.'], cliOptions) : null;
      const ledger = await simCli(['--test', root, '--config-dir', root, 'qa', 'ledger', '--since', '4h', '--cause', 'mail:question:HAND→TC', '--json'], cliOptions);
      const count = await simCli(['--test', root, '--config-dir', root, 'qa', 'ledger', '--since', '4h', '--cause', 'mail:question:HAND→TC', '--count'], cliOptions);
      let cliRows: Array<{ unanswered: boolean; closedWithout?: string }> = [];
      try { const parsed = JSON.parse(ledger.stdout); cliRows = parsed.rows ?? []; } catch { /* a malformed ledger is a failed observation */ }
      ctx.recorder.event('mail.qa-up-question', { counts, rerouted, cliExit: cli.exitCode, cliStdout: cli.stdout, cliStderr: cli.stderr, unknown, reply, ledger, count });
      if (counts[0]?.total !== 3 || counts[0]?.noAnswer !== 2 || counts[1]?.total !== 1 || counts[1]?.noAnswer !== 0 || rerouted !== 2 || cli.exitCode !== 0 || !cli.stderr.includes('hand-coordinator-open-prerequisite') || !cli.stdout.includes('→ COS') || unknown.exitCode !== 0 || reply?.exitCode !== 0 || ledger.exitCode !== 0 || count.exitCode !== 0 || count.stdout.trim() !== '1' || cliRows.length !== 1 || cliRows.some(row => row.unanswered || row.closedWithout)) {
        return { ok: false, reason: 'qa-up-mail-question-mismatch', diff: JSON.stringify({ counts, rerouted, cli, unknown, reply, ledger, count }) };
      }
      return { ok: true };
    } finally { for (const store of stores) store.close(); }
  },
}];
