import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { routeAtEntrance, type EntranceEnvelope } from '../../../kit/mail-route/entrance.js';
import { loadQuestionPolicy } from '../../../kit/mail-route/question-policy.js';
import { mailRows } from '../../../kit/qa-ledger/ledger.js';
import { readMailQuestions } from '../../../kit/qa-ledger/ledger-live.js';
import { readQaRetroPolicy } from '../../../kit/qa-ledger/policy.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic traffic with the reported 6/9 baseline. The tagged mix is independent of the source mails.
const posts = [
  { ref: 'cause:missing-prereq-cell', delegated: true },
  { ref: 'cause:missing-subcell', delegated: true },
  { ref: 'policy-shape:subcell-open-delegated', delegated: true },
  { ref: 'cause:missing-prereq-cell:CHILD', delegated: true },
  { ref: 'cell:DESIGN' },
  { ref: 'cause:missing-prereq-cell', urgent: true },
  { ref: 'cell:DESIGN-A', reply: true },
  { ref: 'cell:DESIGN-B', reply: true },
  { ref: 'cell:DESIGN-C', reply: true },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QA-UP-MAIL-QUESTION-HAND-T1-TC-581016',
  title: 'Delegated prerequisite lookup for HAND-T1 and unchanged TC delivery for other questions',
  async run(ctx) {
    const shipped = loadQuestionPolicy();
    if (!shipped.ok || !shipped.policy.handCoordinatorQuestions) {
      return { ok: false, reason: 'missing-coordinator-policy', diff: 'The shipped coordinator answer table did not load.' };
    }
    const coordinator = shipped.policy.handCoordinatorQuestions;
    const baseline = { ...shipped, policy: { ...shipped.policy, handCoordinatorQuestions: {
      ...coordinator, roles: coordinator.roles.filter(role => role !== 'HAND-T1'),
    } } };
    const root = join(ctx.universeRoot, `hand-t1-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const qa = readQaRetroPolicy();
    const windowMs = qa.retro.windowH * 60 * 60_000;
    const counts: { total: number; noAnswer: number }[] = [];
    for (const [index, questionPolicy] of [baseline, shipped].entries()) {
      const store = new MsgStore(join(root, `${index}.db`));
      try {
        for (const post of posts) {
          const envelope: EntranceEnvelope = {
            from: 'HAND-T1', to: 'TC', kind: 'question', body: 'Which door should I use?', refs: [post.ref],
            ...(post.urgent ? { priority: shipped.policy.bypass.priorityMin } : {}),
          };
          const moves = await routeAtEntrance(envelope, {
            questionPolicy, classifyHand: null, cells: null, parentOf: null, upwardPolicy: null,
            upwardLadder: null, isLive: () => true, questionLedgerDir: root, questionJev: null,
          });
          if (index === 0 || !post.delegated) {
            if (moves.length || envelope.to !== 'TC' || envelope.body !== 'Which door should I use?'
              || envelope.refs?.length !== 1 || envelope.refs[0] !== post.ref) {
              return { ok: false, reason: 'delivery-changed', diff: JSON.stringify({ envelope, moves }) };
            }
          } else if (moves.length !== 1 || moves[0]?.kind !== 'policy-batch'
            || moves[0].owner !== 'HAND-T1' || moves[0].rule !== 'hand-coordinator-open-prerequisite'
            || envelope.to !== shipped.policy.batch.to) {
            return { ok: false, reason: 'missing-policy-answer', diff: JSON.stringify({ envelope, moves }) };
          }
          const row = store.append({ from: envelope.from, to: envelope.to, body: envelope.body, refs: envelope.refs, kind: 'question', priority: envelope.priority });
          if (post.reply) store.append({ from: 'TC', to: 'HAND-T1', kind: 'reply', replyTo: row.id, body: 'Proceed via the cell owner.' });
        }
        const machines = new Set<string>();
        const until = Date.now() + 1;
        const rows = mailRows(readMailQuestions(store, new Date(until - windowMs).toISOString(),
          new Date(until).toISOString(), qa.ledger.mail, { machines }),
        { cos: qa.ledger.cos, docPrefixes: qa.ledger.docPrefixes, machines });
        const target = rows.filter(row => row.cause === 'mail:question:HAND-T1→TC');
        counts.push({ total: target.length, noAnswer: target.filter(row => row.unanswered || row.closedWithout).length });
      } finally {
        store.close();
      }
    }
    ctx.recorder.event('mail.qa-up-question', { counts });
    if (counts[0]?.total !== 9 || counts[0].noAnswer !== 6 || counts[1]?.total !== 5 || counts[1].noAnswer !== 2) {
      return { ok: false, reason: 'same-window-count-mismatch', diff: JSON.stringify(counts) };
    }
    const cli = await simCli([
      '--test', root, '--config-dir', root, 'msg', 'post', '--from', 'HAND-T1', '--to', 'TC',
      '--kind', 'question', '--ref', 'cause:missing-prereq-cell', '--body', 'Which door should I use?',
    ], {
      mode: 'spawn', stateRoot: root, configRoot: root,
      env: { HOME: root, BUN_TEST: undefined, NODE_ENV: undefined }, allowPaths: [['msg', 'post']],
    });
    if (cli.exitCode !== 0 || !cli.stdout.includes(`→ ${shipped.policy.batch.to}`)
      || !cli.stderr.includes('hand-coordinator-open-prerequisite') || !cli.stderr.includes('HAND-T1')) {
      return { ok: false, reason: 'isolated-cli-policy-answer-missing', diff: JSON.stringify(cli) };
    }
    return { ok: true };
  },
}];
