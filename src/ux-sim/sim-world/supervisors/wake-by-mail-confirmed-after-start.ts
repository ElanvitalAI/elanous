// Exercise the shipped internal-turn acknowledgement with an isolated mail source.
import { join } from 'node:path';
import { MsgStore, readUnreadSource, readUnreadSummary } from '../../../msg/msg-store.js';
import { ledgerRecordDelivered, ledgerRecordSeen } from '../../../tui-client/next-mail-wake.js';
import { createNextTuiWakeup } from '../../../tui-client/next-wakeup.js';
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createSeatMailArrivalWatcher } from '../../../tui/seat-mail-arrival.js';
import { seatMailOnArrived } from '../../../tui/seat-mail-on-arrived.js';
import { seatMailMessageOf } from '../../../tui/seat-message-receipts.js';
import { createSeatMailAdapter } from '../../../tui/turn-events/mail-adapter.js';
import { startInternalTurnWithWakeAck } from '../../../tui/entry.js';
import { createEntryTurnDoor, runDoorTurn } from '../../../tui/turn-events/door-wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAKE-BY-MAIL-CONFIRMED-AFTER-START',
  title: 'Mail wake waits for the turn to start',
  async run(ctx) {
    const delivered: number[] = [];
    let offers = 0;
    const boot = () => createNextTuiWakeup({
      env: { NODE_ENV: 'test' }, isTurnRunning: () => false, getBufferText: () => '', getQueuedCount: () => 0,
      pendingKeyCount: () => 0, lastHumanKeyAt: () => 0, requestYield: () => { offers++; return true; }, notify: () => {}, log: () => {},
      enableSeatMailWake: true,
      mailWakeOptions: {
        seat: 'TC', enabled: true, home: ctx.universeRoot,
        readUnread: () => ({ count: 1, maxId: 7 }), readBudgetUsage: () => null,
        recordDelivered: (_seat, id) => delivered.push(id), log: () => {},
        // source: src/tui-client/next-mail-wake.ts — a short fixture watch replaces the idle watch.
        intervalMs: 10,
      },
    });
    // Wait for the mail watch to poll after a refusal; it runs asynchronously in production too.
    const watch = () => new Promise<void>(resolve => setTimeout(resolve, 30)); // source: src/tui-client/next-mail-wake.ts
    let wake = boot();
    await Promise.resolve();
    const first = wake.takePendingIfIdle(false);
    if (!first || first.origin !== 'msg-wake') return simWorldFailure('expected mail at the shipped turn gate');
    if (delivered.length !== 0) return simWorldFailure('mail marked delivered before turn start');
    const door = createEntryTurnDoor({ humanFirst: () => null, nextIsHuman: () => false, onOffer: () => {}, log: () => {} });
    let refusedStarts = 0;
    const refused = startInternalTurnWithWakeAck(first, () => runDoorTurn(door, () => false, () => { refusedStarts++; }), wake.confirmPendingTurn);
    if (refused || refusedStarts !== 0 || delivered.length !== 0) return simWorldFailure('refused start must leave mail open');
    await watch();
    const retry = wake.takePendingIfIdle(false);
    if (refused || refusedStarts !== 0 || delivered.length !== 0 || !retry || retry.origin !== 'msg-wake') return simWorldFailure('refused mail was not offered again');
    wake.dispose();
    wake = boot();
    await Promise.resolve();
    const restored = wake.takePendingIfIdle(false);
    if (!restored || restored.origin !== 'msg-wake') return simWorldFailure('interrupted mail was not offered after restart');
    let starts = 0;
    const accepted = startInternalTurnWithWakeAck(restored, () => { starts++; return true; }, wake.confirmPendingTurn);
    if (refused || refusedStarts !== 0 || !retry || retry.origin !== 'msg-wake' || !accepted || starts !== 1 || JSON.stringify(delivered) !== '[7]') return simWorldFailure(`started mail expected one delivery: ${JSON.stringify(delivered)}`);
    await watch();
    if (wake.takePendingIfIdle(false) !== null || starts !== 1) return simWorldFailure('started mail was offered twice');
    wake.dispose();

    // Exercise the real mail ledger across a stopped TUI and a reopened database.
    const path = join(ctx.universeRoot, `mail-${ctx.engine}-${ctx.seed}.db`);
    let store = new MsgStore(path);
    const message = store.post({ from: 'OP', to: 'TC', body: 'Please review this message', intent: 'request' });
    store.close();
    const bootLedger = () => createNextTuiWakeup({
      env: { NODE_ENV: 'test' }, isTurnRunning: () => false, getBufferText: () => '', getQueuedCount: () => 0,
      pendingKeyCount: () => 0, lastHumanKeyAt: () => 0, requestYield: () => true, notify: () => {}, log: () => {},
      enableSeatMailWake: true,
      mailWakeOptions: {
        seat: 'TC', enabled: true, home: ctx.universeRoot,
        readUnread: seat => readUnreadSummary(seat, path), readSource: seat => readUnreadSource(seat, path),
        recordDelivered: ledgerRecordDelivered(path), recordSeen: ledgerRecordSeen(path), readBudgetUsage: () => null, log: () => {},
        // source: src/tui-client/next-mail-wake.ts — short fixture watch for repeated polling.
        intervalMs: 10,
      },
    });
    wake = bootLedger();
    await Promise.resolve();
    const interrupted = wake.takePendingIfIdle(false);
    if (!interrupted || interrupted.input !== 'Please review this message') return simWorldFailure('ledger mail did not reach the turn gate');
    wake.dispose();
    store = new MsgStore(path);
    const beforeRestart = store.listReceipts({ messageId: message.id }).map(receipt => receipt.state);
    const unreadBeforeRestart = store.unreadCount('TC');
    store.close();
    if (unreadBeforeRestart !== 1 || JSON.stringify(beforeRestart) !== '["posted"]') return simWorldFailure(`interrupted ledger must remain unread and undelivered: ${JSON.stringify(beforeRestart)}`);
    wake = bootLedger();
    await Promise.resolve();
    const ledgerRetry = wake.takePendingIfIdle(false);
    if (!ledgerRetry || ledgerRetry.input !== 'Please review this message') return simWorldFailure('ledger mail did not return after restart');
    let ledgerStarts = 0;
    const ledgerAccepted = startInternalTurnWithWakeAck(ledgerRetry, () => { ledgerStarts++; return true; }, wake.confirmPendingTurn);
    store = new MsgStore(path);
    const afterStart = store.listReceipts({ messageId: message.id }).map(receipt => receipt.state);
    store.close();
    if (unreadBeforeRestart !== 1 || JSON.stringify(beforeRestart) !== '["posted"]' || !ledgerRetry || !ledgerAccepted || ledgerStarts !== 1 || JSON.stringify(afterStart) !== '["posted","delivered"]') return simWorldFailure(`ledger must record one delivery after start: ${JSON.stringify(afterStart)}`);
    wake.noteTurnFinished(true);
    await watch();
    if (wake.takePendingIfIdle(false) !== null || ledgerStarts !== 1) return simWorldFailure('ledger mail ran twice after start');
    wake.dispose();
    store = new MsgStore(path);
    const unreadAfterAnswer = store.unreadCount('TC');
    const afterAnswer = store.listReceipts({ messageId: message.id }).map(receipt => receipt.state);
    store.close();
    if (unreadAfterAnswer !== 0 || JSON.stringify(afterAnswer) !== '["posted","delivered","seen"]') return simWorldFailure(`answered ledger mail must be seen: ${JSON.stringify(afterAnswer)}`);
    wake = bootLedger();
    await Promise.resolve();
    const afterSecondRestart = wake.takePendingIfIdle(false);
    if (unreadBeforeRestart !== 1 || JSON.stringify(beforeRestart) !== '["posted"]' || !ledgerRetry || !ledgerAccepted || ledgerStarts !== 1 || JSON.stringify(afterStart) !== '["posted","delivered"]' || unreadAfterAnswer !== 0 || afterSecondRestart !== null) return simWorldFailure('seen ledger mail returned after a second restart');
    wake.dispose();
    // The screen's current 1a route: actual ledger → watcher → adapter → queue → human-first door.
    const screenStore = new MsgStore(join(ctx.universeRoot, `screen-mail-${ctx.engine}-${ctx.seed}.db`));
    const screenQueue = createNextTuiQueue({ log: () => {} });
    const screenAdapter = createSeatMailAdapter();
    let knocks = 0;
    let humanFirst = true;
    const screenDoor = createEntryTurnDoor({ humanFirst: () => humanFirst ? 'buffer' : null, nextIsHuman: () => false, onOffer: () => {}, log: () => {} });
    const screenWatcher = createSeatMailArrivalWatcher(ctx.universeRoot, screenQueue, {
      messages: {
        read: (_cwd, after) => ({ seat: 'TC', messages: screenStore.listByRecipient('TC', after).map(seatMailMessageOf) }),
        receipts: { record: input => { screenStore.recordReceipt({ ...input, source: 'tui-queue' }); } },
      },
      mailAdapter: screenAdapter,
      onArrived: seatMailOnArrived({ busy: () => false, injectKey: () => { knocks++; }, queueWake: 'queue' }),
      timer: { set: () => null, clear: () => {} }, log: () => {}, onReadError: error => { throw error; },
    });
    try {
      screenWatcher.poll();
      const screenMail = screenStore.post({ from: 'OP', to: 'TC', body: 'A real screen mail', intent: 'decision' });
      screenWatcher.poll();
      const denied = screenDoor.reserveAuto();
      const pending = screenQueue.logicalItems.filter(item => item.kind === 'notice').map(item => item.msgId);
      const heldReceipts = screenStore.listReceipts({ messageId: screenMail.id }).map(receipt => receipt.state);
      screenWatcher.poll();
      const repeated = screenQueue.logicalItems.filter(item => item.kind === 'notice').map(item => item.msgId);
      humanFirst = false;
      const reservation = screenDoor.reserveAuto();
      let screenStarts = 0;
      const screenStarted = reservation !== null && runDoorTurn(screenDoor, () => false, () => { screenStarts++; screenQueue.dequeue(); });
      const screenReceipts = screenStore.listReceipts({ messageId: screenMail.id }).map(receipt => receipt.state);
      if (knocks !== 1 || denied !== null || JSON.stringify(pending) !== JSON.stringify([screenMail.id]) || JSON.stringify(heldReceipts) !== '["posted","delivered"]' || JSON.stringify(repeated) !== JSON.stringify([screenMail.id]) || !screenStarted || screenStarts !== 1 || JSON.stringify(screenReceipts) !== '["posted","delivered"]') return simWorldFailure(`screen mail must remain queued while the door refuses: ${JSON.stringify({ knocks, denied, pending, heldReceipts, repeated, screenStarted, screenStarts, screenReceipts })}`);
      screenDoor.endTurn('completed');
    } finally { screenWatcher.stop(); screenStore.close(); }
    ctx.recorder.event('mail-start', { starts, delivered, offers, ledgerStarts, afterStart, afterAnswer });
    return { ok: true };
  },
}];
