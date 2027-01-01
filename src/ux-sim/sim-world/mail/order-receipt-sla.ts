import { join } from 'node:path';
import { disposeInboxBacklog } from '../../../loop-agent/own-inbox.js';
import { foldOwnBacklog, runOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { withOrderDoorPolicies } from '../../../msg/order-doors.js';
import { gatePost, storeGateDeps } from '../../../msg/post-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function runOrderReceipt({ universeRoot }: { universeRoot: string }) {
  const store = new MsgStore(join(universeRoot, 'msg', 'messages.db'));
  try {
    const refusals: unknown[] = [];
    const deps = { ...storeGateDeps(store, join(universeRoot, 'diverted')),
      log(event: string, data: Record<string, unknown>) { if (event === 'msg.post.refused') refusals.push(data.reason); } };
    const send = (from: string, to: string, refs: string[], entrance: 'cli' | 'tool', explicitIntent = false) => {
      const result = gatePost({ entrance, envelope: { from, to, kind: 'request', ...(explicitIntent ? { intent: 'request' as const, needsAck: true } : {}), refs,
        body: 'Please check act:judge-scene-request' } }, deps);
      return result.action === 'post' ? store.post(result.envelope, { dedupe: false }).id
        : result.action === 'refuse' ? result.error : 'diverted';
    };
    const count = () => store.db.query('SELECT count(*) FROM msg_messages').values()[0]![0];
    let voiceCalls = 0;
    const tick = (address: string) => runOwnInboxPass({ store, address, stateRoot: universeRoot, l0: 'OP', now: new Date(),
      voice: async () => { voiceCalls += 1; return { reply: 'Answer', refs: [], folded: false }; } });
    const receipts = (messageId: number) => store.listReceipts({ messageId })
      .filter(r => r.source === 'loop-agent').map(r => [r.state, r.reason].join(':'));

    const wrong = send('OP', 'JUDGE-BUTLER', ['act:judge-unknown-door'], 'cli');
    const missing = send('OP', 'JUDGE-BUTLER', [], 'tool');
    if (typeof wrong !== 'string' || !wrong.startsWith('no-act-door: JUDGE-BUTLER has no door judge-unknown-door') ||
        !wrong.includes('judge-scene-request') || typeof missing !== 'string' || !missing.includes('acts only through doors') ||
        count() !== 0 || refusals.join() !== 'no-act-door,no-act-door')
      return simWorldFailure(JSON.stringify({ wrong, missing, refusals, rows: count() }), 'invalid orders must not post');

    const id = send('OP', 'TRAIN-MANAGER', ['act:land-order-pin'], 'tool');
    if (typeof id !== 'number') return simWorldFailure(id, 'expected order');
    await tick('TRAIN-MANAGER');
    const states = receipts(id);
    if (voiceCalls !== 1 || !states.includes('seen:') || !states.includes('accepted:act:land-order-pin') || count() !== 2)
      return simWorldFailure(JSON.stringify({ voiceCalls, states, rows: count() }), 'expected one voice reply and seen and accepted receipts');

    const kindOnly = send('HAND-01', 'JUDGE-BUTLER', ['act:judge-unknown-door'], 'cli');
    if (typeof kindOnly !== 'string' || !kindOnly.startsWith('no-act-door: JUDGE-BUTLER has no door judge-unknown-door') || count() !== 2)
      return simWorldFailure(JSON.stringify({ kindOnly, rows: count() }), 'kind-only requests must respect door ownership');

    // #49641: an organ needs an act ref. This case checks an unnamed seat request's reply receipt.
    const hand = send('HAND-01', 'HAND-02', [], 'cli', true);
    if (typeof hand !== 'number') return simWorldFailure(hand, 'expected hand request');
    store.post({ from: 'HAND-02', to: 'HAND-01', replyTo: hand, kind: 'reply', body: 'Assigned' });
    await tick('HAND-02');
    if (!receipts(hand).includes('accepted:replied') || count() !== 4)
      return simWorldFailure(JSON.stringify({ states: receipts(hand), rows: count() }), 'expected receiver reply receipt');

    // #49137: JUDGE-BUTLER aliases REVIEW-LOOP. Use the active owner for the multi-ref rejection case.
    const bypass = store.post({ from: 'OP', to: 'TRAIN-MANAGER', intent: 'request', kind: 'request',
      needsAck: true, refs: ['act:land-order-pin', 'act:judge-unknown-door'], body: 'Legacy order' }).id;
    await tick('TRAIN-MANAGER');
    if (!receipts(bypass).includes('rejected:no-act-door:judge-unknown-door') || count() !== 5)
      return simWorldFailure(JSON.stringify(receipts(bypass)), 'expected legacy rejection');

    const lever = send('OP', 'GUARDIAN', ['lever:review-bin-supply:example'], 'cli');
    if (typeof lever !== 'number') return simWorldFailure(lever, 'expected lever with argument');
    await tick('GUARDIAN');
    if (!receipts(lever).includes('accepted:act:review-bin-supply') || count() !== 7)
      return simWorldFailure(JSON.stringify(receipts(lever)), 'expected lever receipt');

    const retryId = send('OP', 'TRAIN-MANAGER', ['act:land-order-pin'], 'tool');
    if (typeof retryId !== 'number') return simWorldFailure(retryId, 'expected retry order');
    // Abort only the decision insert, after the seen receipt and its compatibility ACK.
    store.db.exec(`CREATE TEMP TRIGGER fail_decision BEFORE INSERT ON msg_receipts
      WHEN NEW.message_id = ${retryId} AND NEW.state = 'accepted'
      BEGIN SELECT RAISE(ABORT, 'Injected decision failure'); END`);
    try { await tick('TRAIN-MANAGER'); }
    finally { store.db.exec('DROP TRIGGER fail_decision'); }
    const failed = receipts(retryId);
    const rowsAfterFailure = count();
    const ack = store.db.query('SELECT status FROM msg_message_acks WHERE message_id = ?').get(retryId);
    await tick('TRAIN-MANAGER');
    if (rowsAfterFailure !== 8 || ack || failed.some(r => /^(seen|accepted|rejected):/.test(r)))
      return simWorldFailure(JSON.stringify({ rowsAfterFailure, failed, ack, retry: receipts(retryId) }), 'decision failure must roll back reply, seen and ACK');
    const retry = receipts(retryId);
    if (!retry.some(r => r.startsWith('seen:')) || !retry.includes('accepted:act:land-order-pin') || count() !== 9)
      return simWorldFailure(JSON.stringify({ failed, retry, rows: count() }), 'expected seen and accepted on retry without a duplicate reply');

    const pastWindow = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const old = send('OP', 'TRAIN-MANAGER', ['act:land-order-pin'], 'tool');
    if (typeof old !== 'number') return simWorldFailure(old, 'expected old order');
    foldOwnBacklog({ store, address: 'TRAIN-MANAGER', now: pastWindow });
    const folded = receipts(old);
    if (!folded.some(r => r.startsWith('seen:backlog-fold:')) ||
        !folded.some(r => r.endsWith(':stale-order:land-order-pin')) || folded.some(r => r.startsWith('accepted:')))
      return simWorldFailure(JSON.stringify(folded), 'folding an old order must reject it as stale');

    const replied = send('OP', 'GUARDIAN', ['lever:review-bin-supply:example'], 'cli');
    if (typeof replied !== 'number') return simWorldFailure(replied, 'expected backlog lever');
    store.post({ from: 'GUARDIAN', to: 'OP', replyTo: replied, kind: 'reply', body: 'Unable to act' });
    disposeInboxBacklog({ store, address: 'GUARDIAN', now: pastWindow });
    const disposed = receipts(replied);
    if (!disposed.some(r => r.startsWith('seen:backlog-dispose:')) ||
        !disposed.some(r => r.endsWith(':stale-order:review-bin-supply')) || disposed.some(r => r.startsWith('accepted:')))
      return simWorldFailure(JSON.stringify(disposed), 'disposing a replied order must reject it as stale');

    const noDuty = gatePost({ entrance: 'cli', envelope: { from: 'OP', to: 'JUDGE-BUTLER',
      kind: 'request', intent: 'request', needsAck: true, body: 'Check the scene' } }, { ...deps, prescription: null });
    if (noDuty.action !== 'post') return simWorldFailure(noDuty.action, 'null prescription must disable strict senders');

    const nonStrictNoDoor = gatePost({ entrance: 'cli', envelope: { from: 'TC', to: 'TRAIN-MANAGER',
      kind: 'request', intent: 'request', needsAck: true, body: 'Check the scene' } }, deps);
    if (nonStrictNoDoor.action !== 'refuse' || !nonStrictNoDoor.error.includes('[land-order-pin, land-repair, land-stack-rebind]'))
      return simWorldFailure(nonStrictNoDoor.action === 'refuse' ? nonStrictNoDoor.error : nonStrictNoDoor.action, 'non-strict sender must receive every TRAIN-MANAGER door');
    const nonStrictRetry = gatePost({ entrance: 'cli', envelope: { from: 'TC', to: 'TRAIN-MANAGER',
      kind: 'request', intent: 'request', needsAck: true, refs: ['act:land-order-pin'], body: 'Check the scene' } }, deps);
    if (nonStrictRetry.action !== 'post')
      return simWorldFailure(nonStrictRetry.action, 'non-strict sender must retry successfully with a listed door');

    return await withOrderDoorPolicies(join(universeRoot, 'missing-policies'), async () => {
      // #49641: missing door policy cannot turn an organ request into an unnamed order.
      const before = count();
      const closed = send('OP', 'TRAIN-MANAGER', [], 'tool');
      if (typeof closed !== 'string' || !closed.startsWith('no-act-door: TRAIN-MANAGER acts only through doors') || count() !== before)
        return simWorldFailure(JSON.stringify({ closed, rows: count() }), 'missing policy must keep organ orders closed');
      const open = send('OP', 'HAND-02', [], 'tool');
      if (typeof open !== 'number') return simWorldFailure(open, 'missing policy must allow unnamed seat requests');
      await tick('HAND-02');
      const seen = receipts(open);
      if (!seen.includes('seen:') || seen.some(r => /^(accepted:act:|rejected:)/.test(r)))
        return simWorldFailure(JSON.stringify(seen), 'missing policy must preserve seen without a door decision');
      return { ok: true } as const;
    });
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORDER-LEDGER-RECEIPT-SLA',
  title: 'Refuse unknown order doors and record decisions without ACK mail',
  run: runOrderReceipt,
}];
