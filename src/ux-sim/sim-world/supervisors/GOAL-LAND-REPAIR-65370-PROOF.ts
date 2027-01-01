import { join } from 'node:path';
import { MsgStore, readUnreadSource, readUnreadSummary } from '../../../msg/msg-store.js';
import { createNextMailWake, ledgerRecordDelivered } from '../../../tui-client/next-mail-wake.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as reservationScenarios } from './wake-by-mail-confirmed-after-start.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65370-PROOF',
  title: 'Direct starts and queued mail starts preserve their delivery boundaries',
  async run(ctx) {
    const path = join(ctx.universeRoot, `mail-repair-${ctx.engine}.db`);
    const store = new MsgStore(path);
    const message = store.post({ from: 'OP', to: 'SIM-TC', body: 'Direct mail body', intent: 'decision' });
    const texts: string[] = [];
    const wake = createNextMailWake({
      seat: 'SIM-TC', enabled: true,
      readUnread: seat => readUnreadSummary(seat, path),
      readSource: seat => readUnreadSource(seat, path),
      recordDelivered: ledgerRecordDelivered(path),
      startTurnIfIdle: text => { texts.push(text); return { opened: true, turnId: 'direct-turn' }; },
      log: () => {},
    });
    try {
      wake.poll();
      wake.poll();
      const beforeConfirm = store.listReceipts({ messageId: message.id }).filter(row => row.state === 'delivered' && row.source === 'tui-mail-wake');
      wake.confirmDelivery();
      wake.confirmDelivery();
      const afterConfirm = store.listReceipts({ messageId: message.id }).filter(row => row.state === 'delivered' && row.source === 'tui-mail-wake');
      if (texts.length !== 1 || !texts[0]?.includes('Direct mail body') || beforeConfirm.length !== 1 || afterConfirm.length !== 1 || afterConfirm[0]?.queueItemId !== 'direct-turn') return simWorldFailure('Direct start must carry the body and record delivery once, before confirmation');
    } finally { wake.dispose(); store.close(); }
    return reservationScenarios[0]!.run(ctx);
  },
}];
