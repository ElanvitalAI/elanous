import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIL-BUILD-SIM-DEVICE',
  title: 'Mail device delivers an order and persists its receipt in an isolated universe',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'mail-device-'));
    const path = join(root, 'mail.sqlite');
    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    let store = new MsgStore(path, { addressBook: null, readers: null, cosDoor: null });
    try {
      const order = store.post({ from: 'OP', to: 'TC', kind: 'request', body: 'Inspect the release', refs: ['cell:MAIL-DEVICE'] });
      check('recipient receives order', [order.id], store.list('TC').map(m => m.id));
      check('other recipient receives no order', [], store.list('UX').map(m => m.id));
      store.recordReceipt({ messageId: order.id, recipient: 'TC', state: 'rejected', source: 'cli', reason: 'Needs evidence' });
      const receipt = () => store.listReceipts({ messageId: order.id }).filter(r => r.state === 'rejected').map(r => [r.recipient, r.reason]);
      check('rejection is recorded once', [['TC', 'Needs evidence']], receipt());
      store.close();
      store = new MsgStore(path, { addressBook: null, readers: null, cosDoor: null });
      check('order survives reopening', 'Inspect the release', store.getMessage(order.id)?.body ?? null);
      check('receipt survives reopening', [['TC', 'Needs evidence']], receipt());
      ctx.recorder.event('mail.device', { orderId: order.id, failures });
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally { store.close(); }
  },
}];
