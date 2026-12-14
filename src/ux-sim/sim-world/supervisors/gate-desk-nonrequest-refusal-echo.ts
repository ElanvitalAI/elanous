import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KIND_RUNNERS } from '../../../loop-agent/v3/kind-runners.js';
import type { readDeskMailbox } from '../../../kit/gate-desk/mailbox-read.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { cardsRoot } from '../../../loop-agent/card.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { readJournal } from '../../../loop-agent/journal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45877-PROOF',
  title: 'Fold nonrequests and account for sent replies',
  async run(ctx) {
    if (!lintAgentDir(join(cardsRoot(), 'gate-desk')).compiled) {
      return { ok: false, reason: 'gate-desk-agent-lint', diff: 'Expected a compiled Gate Desk agent definition.' };
    }
    const root = mkdtempSync(join(tmpdir(), 'desk-echo-scene-'));
    const mail = openMsgStore(defaultMsgStorePath(root));
    try {
      for (const from of ['TRAIN-MANAGER', 'COS', 'DSP']) mail.post({ from, to: 'GATE-DESK', kind: 'info', intent: 'request', body: 'Pregate update' });
      mail.post({ from: 'TC', to: 'GATE-DESK', kind: 'reply', body: 'Pregate refusal copied from another desk' });
      mail.post({ from: 'DSP', to: 'GATE-DESK', kind: 'request', body: 'Request for a status update' });
      mail.post({ from: 'TC', to: 'GATE-DESK', kind: 'request', body: `pregate PR #123 head ${'a'.repeat(40)}` });
      const now = Date.now();
      const tick = async () => {
        const { summary } = await KIND_RUNNERS['gate-desk.scale']!({ stateRoot: root, nowMs: now });
        return (summary as { inbox: ReturnType<typeof readDeskMailbox> }).inbox;
      };
      const first = await tick();
      const second = await tick();
      const cases = readFileSync(join(root, 'loop-agents', 'gate-desk', 'cases.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
      const replies = ['TRAIN-MANAGER', 'COS', 'DSP', 'TC'].flatMap(to => mail.list(to).filter(m => m.from === 'GATE-DESK'));
      const actions = readJournal(join(root, 'loop-agents', 'gate-desk'), 0, now).filter(r => r.status === 'acted');
      const result = { first, second, cases: cases.length, folded: cases.filter(c => c.kind === 'folded').length, replies: replies.length, actions: actions.length, jobs: liveDeskStore(root).list().length, unread: mail.list('GATE-DESK').length };
      ctx.recorder.event('gate-desk.nonrequest', result);
      return first.seen === 6 && second.seen === 0 && !first.failed.length && result.cases === 6 && result.folded === 5 && result.replies === 1 && result.actions === 1 && result.jobs === 1 && result.unread === 0
        ? { ok: true } : { ok: false, reason: 'gate-desk-nonrequest', diff: JSON.stringify(result) };
    } finally { mail.close(); rmSync(root, { recursive: true, force: true }); }
  },
}];
