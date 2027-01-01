// FU-MAIN-516E5AAC02073C4C26C8: reproduce the recovered test through the real mail tools.
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { dispatchMsgPost, dispatchMsgList } from '../../../skills/tools/ops-ledger.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testId = 'src/skills/tools/ops-ledger.test.ts > ops-ledger msg tools (우편) > 좌석 정규화 · ALL 발신 거부 · 인자 검증';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-516E5AAC02073C4C26C8',
  title: 'Recovery mail alias validation',
  async run(ctx) {
    const deps = { openStore: () => new MsgStore(join(ctx.universeRoot, 'messages.db')) };
    const posted = await dispatchMsgPost({ from: 'coo', to: 'cto', body: 'alias seat', kind: 'info' }, deps);
    const listed = await dispatchMsgList({ to: 'TC' }, deps);
    if (posted.message?.from !== 'OP' || posted.message?.to !== 'TC' || listed.messages.length !== 1 || listed.messages[0]?.body !== 'alias seat')
      return simWorldFailure('alias mail mismatch', 'expected OP to TC informational mail in TC inbox');
    for (const [args, expected] of [
      [{ from: 'ALL', to: 'OP', body: 'broad' }, 'ALL cannot send messages'],
      [{ from: 'OP', to: 'TC' }, "'body' must be a nonempty string"],
    ] as const) {
      try { await dispatchMsgPost(args, deps); return simWorldFailure('invalid post accepted', expected); }
      catch (error) { if (!(error instanceof Error) || !error.message.includes(expected)) return simWorldFailure('wrong post error', String(error)); }
    }
    for (const [args, expected] of [
      [{ to: 'TC', limit: 1001 }, "'limit' must be an integer between 1 and 1000"],
      [{ to: 'TC', after: -1 }, "'after'"],
      [{}, "'to' must be a nonempty string"],
    ] as const) {
      try { await dispatchMsgList(args, deps); return simWorldFailure('invalid list accepted', expected); }
      catch (error) { if (!(error instanceof Error) || !error.message.includes(expected)) return simWorldFailure('wrong list error', String(error)); }
    }
    // The actual failure hash identifies the original test; repeating it pins the inbox identity.
    const report = { kind: 'test' as const, ref: testId, by: 'RECOVERY', goalId: 'FU-MAIN-516E5AAC02073C4C26C8' };
    const first = recordFailure(testId, report, ctx.universeRoot, 1800000000000);
    const again = recordFailure(testId, report, ctx.universeRoot, 1800000000001);
    const rows = failures(ctx.universeRoot);
    ctx.recorder.event('recovery', { first, again, count: rows[0]?.count, goalId: rows[0]?.goalId });
    if (first !== '0554D8A818156989CFC5-0' || again !== first || rows.length !== 1 || rows[0]?.count !== 2 || rows[0]?.goalId !== 'FU-MAIN-516E5AAC02073C4C26C8')
      return simWorldFailure('recovery identity mismatch', 'expected pinned test and goal');
    return { ok: true };
  },
}];
