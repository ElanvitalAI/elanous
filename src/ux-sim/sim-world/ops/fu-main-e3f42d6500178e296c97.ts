// RECOVERY 25C223A3A5167CB7DF24-103: the original fixture omitted informational intent
// and was refused by the TC act-door policy on main. Exercise the real ledger tools and inbox.
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { dispatchMsgPost, dispatchMsgList, dispatchMsgAck } from '../../../skills/tools/ops-ledger.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testId = 'src/skills/tools/ops-ledger.test.ts > ops-ledger msg tools (우편) > post → list → ack → list 왕복 · 커서 전진 · 300ms 이내';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-E3F42D6500178E296C97',
  title: 'RECOVERY mail ledger test reproduction and pinned placement',
  async run(ctx) {
    const deps = { openStore: () => new MsgStore(join(ctx.universeRoot, 'messages.db')) };
    let refused = false;
    try { await dispatchMsgPost({ from: 'OP', to: 'TC', body: '릴리스 컷 18시 KST' }, deps); }
    catch (e) { refused = String(e).includes('no-act-door'); }
    ctx.recorder.event('original-fixture', { refused });
    if (!refused) return simWorldFailure('original fixture did not reproduce', 'expected no-act-door refusal');
    const posted = await dispatchMsgPost({ from: 'OP', to: 'TC', body: '릴리스 컷 18시 KST', intent: 'info' }, deps);
    const listed = await dispatchMsgList({ to: 'TC' }, deps);
    if (!posted.message || posted.message.id !== 1 || listed.count !== 1 || listed.after !== 0 || listed.messages[0]?.body !== '릴리스 컷 18시 KST')
      return simWorldFailure('post/list mismatch', 'expected one informational notice');
    const ack = await dispatchMsgAck({ to: 'TC', id: 1 }, deps);
    const after = await dispatchMsgList({ to: 'TC' }, deps);
    ctx.recorder.event('round-trip', { ack: ack.cursor, count: after.count, after: after.after });
    if (!ack.ok || ack.cursor !== 1 || after.count !== 0 || after.after !== 1)
      return simWorldFailure('ack/list mismatch', 'expected cursor 1 and empty inbox');
    const first = recordFailure(testId, { kind: 'test', ref: testId }, ctx.universeRoot, 1800000000000);
    const second = recordFailure(testId, { kind: 'test', ref: testId }, ctx.universeRoot, 1800000000001);
    const rows = failures(ctx.universeRoot);
    ctx.recorder.event('replaced', { first, second, count: rows[0]?.count });
    if (first !== '25C223A3A5167CB7DF24-0' || second !== first || rows.length !== 1 || rows[0]?.count !== 2)
      return simWorldFailure('failure identity not pinned', 'expected a single repeated failure');
    return { ok: true };
  },
}];
