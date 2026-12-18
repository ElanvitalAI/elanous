import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';
import { exchange } from './telegram-op-room-in-product.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TELEGRAM-OP-ROOM-IN-PRODUCT-1',
  title: 'Three Telegram bots reply on their own channels and deliver one shared room message to OP',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'telegram');
    // Round 1 gives both room bots message 11, with distinct Telegram update IDs.
    const { received, sent } = await exchange(root, 1);
    ctx.recorder.event('telegram.bot-receipts', { received, sent });
    if (!isDeepStrictEqual(received, ['101:41:10', '202:-10042:11', '303:-10042:12'])
      || !isDeepStrictEqual(sent, ['101:41', '202:-10042', '303:-10042'])) {
      return { ok: false, diff: 'Expected one update and one matching reply for each bot and chat.' };
    }

    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const origin = 'telegram-op-room:-10042:11';
      const delivery = store.findByProvenanceKey(origin);
      const inbox = store.list('OP').filter(message => message.from === 'TELEGRAM');
      ctx.recorder.event('telegram.op-delivery', { origin, messageId: delivery?.id, count: inbox.length });
      if (delivery?.from !== 'TELEGRAM' || delivery.to !== 'OP' || delivery.kind !== 'question'
        || delivery.body !== 'OP room dispatch 1' || inbox.length !== 1 || inbox[0]?.id !== delivery.id) {
        return { ok: false, diff: 'Expected only room message 11 in OP mail, once across both bots, excluding private /help.' };
      }
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
