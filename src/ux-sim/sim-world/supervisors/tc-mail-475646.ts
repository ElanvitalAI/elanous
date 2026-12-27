// Synthetic mail #475646: exercise the shipped clock and steward decision table.
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, setWriterIf } from '../../../release-loop/checklist.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { loadStewardMails } from '../../../kit/mail-route/steward-mail-shadow.js';
import { liveStewardRoute } from '../../../kit/mail-route/steward-mail.js';
import { liveBlockAnswerSweep } from '../../../kit/mail-route/block-answer-live.js';
import { readBlockAnswers, blockAnswersPath } from '../../../kit/work-pull/block-answers.js';
import { cellBlocksPath, readCellBlockRows } from '../../../steward/space/cell-block.js';
import { blockClockDigests, syncBlockClock, type BlockClockPost } from '../../../fed-state/block-clock.js';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { blockFacts, decideBlockAnswer } from '../../../kit/mail-route/block-answer.js';
import { readStewardMailPolicy } from '../../../kit/mail-route/steward-mail.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-475646', title: 'TC block digest and steward answers',
  async run(ctx) {
    const now = new Date('2026-12-24T12:00:00.000Z');
    const block = { version: '0.4.27', cell: 'WIN-REVERSIBLE-SANDBOX-PREFLIGHT', by: 'HAND-11', on: 'TC', at: '2026-12-24T10:40:00.000Z', answered: false, kind: 'question' };
    const clock = loadPullPolicy().blockClock;
    if (!clock) return simWorldFailure('missing clock policy', 'block clock is unavailable');
    const posts: BlockClockPost[] = [{ key: 'synthetic:notice', to: 'TC', body: 'notice' }];
    const digest = blockClockDigests(posts, [block], now, { clock, batchMs: 900000, owner: () => 'TC' });
    const expected = '[block 묶음 · 15분] TC 앞 열린 block 1 · 45분+ 1 · 새 알림 1 · 상향 0 · 꼴: question 1 · 기다리는 손: HAND-11 1 · 오래된 칸: WIN-REVERSIBLE-SANDBOX-PREFLIGHT(HAND-11 · 80m) — 정해진 꼴(A~D)은 우편 집사가 답한다 · 남은 결정 = eln work answer --to-me (90분이면 풀로 간다)';
    if (digest.length !== 1 || digest[0]?.body !== expected) return simWorldFailure('digest', JSON.stringify(digest));
    const policy = readStewardMailPolicy().blockAnswer;
    const pull = loadPullPolicy();
    const cases = [
      { kind: 'question', about: '', cells: [{ id: 'OTHER', status: 'yellow', owner: 'HAND-11' }], expected: 'A:release' },
      { kind: 'receipt', about: '', cells: [], expected: 'B:proceed' },
      { kind: 'question', about: '', cells: [{ id: block.cell, status: 'yellow', writer: { seat: 'HAND-2', at: '2026-12-24T11:59:00.000Z' } }], expected: 'C:release' },
      { kind: 'question', about: 'launch-path', cells: [], expected: 'D:proceed' },
    ];
    for (const c of cases) {
      const b = { ...block, kind: c.kind, about: c.about };
      const facts = blockFacts({ block: b, cells: c.cells, prs: [], nowMs: now.getTime(), pull });
      const d = decideBlockAnswer(b, facts, policy);
      const got = d.verdict === 'answer' ? `${d.pattern}:${d.action}` : d.verdict;
      if (got !== c.expected) return simWorldFailure('TC standard answer', `${c.expected}: ${got}`);
    }
    let releases = 0;
    const result = syncBlockClock([block], { stateRoot: join(ctx.universeRoot, 'clock'), now: new Date('2026-12-24T12:10:00.000Z'), clock,
      isCoordinator: s => s === 'TC', coordinatorOf: () => 'TC', post: () => 1,
      release: () => { releases++; return true; }, note: () => true });
    if (result.released.length !== 1 || releases !== 1) return simWorldFailure('90 minute release', JSON.stringify(result));
    // Exercise the real mail arrival router and the steward's durable block sweep in an isolated instance.
    const previous = getElanousConfigDirOverride(), previousSource = getElanousConfigDirOverrideSource();
    const root = join(ctx.universeRoot, `intake-${ctx.engine}-${ctx.seed}`);
    mkdirSync(join(root, 'steward'), { recursive: true });
    setElanousConfigDir(root, 'programmatic');
    try {
      const store = new MsgStore(undefined, { readerProbe: () => true });
      try {
        const m = store.post({ from: 'BLOCK-CLOCK', to: 'TC', kind: 'notice', intent: 'info', refs: ['case:block-unanswered'], body: expected });
        const received = loadStewardMails(store.db, 'TC', '2000-01-01T00:00:00.000Z').find(x => x.id === m.id);
        if (!received || received.body !== expected) return simWorldFailure('mail intake', JSON.stringify({ m, received }));
        const route = liveStewardRoute({ id: received.id, from: received.from, to: received.to, kind: received.kind, intent: received.intent, refs: received.refs, body: received.body });
        if (route?.route !== 'passive' || route.verdict !== 'digest') return simWorldFailure('mail route', JSON.stringify(route));
      } finally { store.close(); }
      const ids = ['TC-SIM-A', 'TC-SIM-B', 'TC-SIM-C', 'TC-SIM-D'];
      for (const id of ids) addItem('0.4.27', { id, title: id, owner: 'TC', doneCriterion: 'Simulated work completes' });
      addItem('0.4.27', { id: 'TC-SIM-OTHER', title: 'Other work', owner: 'HAND-11', doneCriterion: 'Simulated work completes' });
      setWriterIf('0.4.27', 'TC-SIM-C', { expectedOwner: 'TC', expectedWriter: null, to: 'HAND-15', actor: 'TC', reason: 'Synthetic live writer' });
      const atMs = Date.now() + 1_000;
      const at = new Date(atMs).toISOString();
      const rows = [
        { cell: ids[0], by: 'HAND-11', kind: 'question' },
        { cell: ids[1], by: 'HAND-12', kind: 'receipt' },
        { cell: ids[2], by: 'HAND-13', kind: 'question' },
        { cell: ids[3], by: 'HAND-14', kind: 'question', about: 'launch-path' },
      ].map(x => ({ op: 'block', version: '0.4.27', on: 'TC', at, ...x }));
      writeFileSync(cellBlocksPath(root), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      liveBlockAnswerSweep({ source: 'steward:mail', now: new Date(atMs + 1_000) });
      liveBlockAnswerSweep({ source: 'steward:mail', now: new Date(atMs + 1_000) });
      const answers = readBlockAnswers(blockAnswersPath(root)).map(a => `${a.cell}:${a.pattern}:${a.action}`).sort();
      if (JSON.stringify(answers) !== JSON.stringify(['TC-SIM-A:A:release', 'TC-SIM-B:B:proceed', 'TC-SIM-C:C:release', 'TC-SIM-D:D:proceed'])) return simWorldFailure('durable answers', JSON.stringify(answers));
      const resumes = readCellBlockRows(cellBlocksPath(root)).filter(r => r.op === 'resume');
      if (resumes.length !== 2) return simWorldFailure('durable releases', JSON.stringify(resumes));
      const delivered = new MsgStore();
      try {
        const counts = ['HAND-11', 'HAND-12', 'HAND-13', 'HAND-14'].map(h => loadStewardMails(delivered.db, h, '2000-01-01T00:00:00.000Z').filter(m => m.from === 'COS').length);
        if (JSON.stringify(counts) !== '[1,1,1,1]') return simWorldFailure('answer mail deduplication', JSON.stringify(counts));
      } finally { delivered.close(); }
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, previousSource);
    }
    ctx.recorder.event('tc-mail', { digest: digest[0]?.body, releases });
    return { ok: true };
  },
}];
