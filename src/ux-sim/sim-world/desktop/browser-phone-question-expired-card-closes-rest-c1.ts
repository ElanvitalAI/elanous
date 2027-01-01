// BROWSER-PHONE-QUESTION-EXPIRED-CARD-CLOSES-REST-C1 — the real approval-card store, the real Telegram relay and its real
// directory watcher, the real timer and clock; only the Telegram bot transport is made up. Proof: when the card's waiting time is over with no answer
// anywhere, the phone message says so (the one expired line) and its buttons are gone — and a late tap after that is refused.
// REST-C1 of BROWSER-PHONE-QUESTION-EXPIRED-CARD-CLOSES: expiry closes the card everywhere, with nothing else happening in the folder.
import { strict as assert } from 'node:assert';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { FileApprovalCardStore, type ApprovalCard } from '../../../hitl/store.js';
import { createTelegramCardRelay, EXPIRED_LINE } from '../../../hitl/approval-card-telegram.js';

const OWNER_CHAT = 4242;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(condition: () => boolean, message: string) {
  const end = Date.now() + 5000;
  while (!condition()) { if (Date.now() > end) throw new Error(message); await wait(20); }
}

/** A fake Telegram transport: records posts/edits, keeps the callback handler reachable for a late tap. */
function fakeBot() {
  let handler: ((q: { id: string; userId: number; chatId: number; data: string }) => Promise<void> | void) | undefined;
  const posts: { chatId: number; text: string; data: string[] }[] = [];
  const edits: { messageId: number; text: string }[] = [];
  const cleared: number[] = [];
  const toasts: string[] = [];
  return {
    bot: {
      onCallbackQuery: (h: unknown) => { handler = h as typeof handler; return () => { handler = undefined; }; },
      answerCallbackQuery: async (_id: string, opts: { text?: string } = {}) => { toasts.push(opts.text ?? ''); },
      sendInlineKeyboard: async (chatId: number, text: string, buttons: Array<Array<{ text: string; data: string }>>) => {
        posts.push({ chatId, text, data: buttons.flat().map(b => b.data) });
        return { messageId: 700 + posts.length };
      },
      editMessageText: async (_chatId: number, messageId: number, text: string) => { edits.push({ messageId, text }); },
      clearMessageReplyMarkup: async (_chatId: number, messageId: number) => { cleared.push(messageId); },
    },
    tap: async (data: string) => { await handler?.({ id: `cb-${data.length}`, userId: 7, chatId: OWNER_CHAT, data }); },
    posts, edits, cleared, toasts,
  };
}

export const simWorldScenarios: readonly import('../types.js').SimWorldScenario[] = [{
  id: 'BROWSER-PHONE-QUESTION-EXPIRED-CARD-CLOSES-REST-C1',
  title: 'When the asking app ends or its waiting time is over, the phone card says so and its buttons are gone',
  async run(ctx) {
    const cardsDir = join(ctx.universeRoot, 'cards');
    // The watcher's caller contract (the unit tests spell it out): the directory must exist and be the real path —
    // fs.watch arms once at creation, and FSEvents reports the real path (/var → /private/var on macOS).
    mkdirSync(cardsDir, { recursive: true });
    const dir = realpathSync(cardsDir);
    const store = new FileApprovalCardStore(cardsDir);
    const tg = fakeBot();
    const relay = createTelegramCardRelay({ bot: tg.bot, chatId: OWNER_CHAT, store, dir });
    try {
      // 1. A real card is opened through the real store and posted to the phone with Approve/Reject buttons.
      const { approvalId } = store.open({ pane: 'pa1', seat: 'SEAT-A1', title: 'Run: git push origin feature', kind: 'bash', ttlMs: 1_500 });
      const card = store.card(approvalId) as ApprovalCard;
      await relay.cardOpened(card);
      await until(() => tg.posts.length === 1, 'the card was never posted to the phone');
      assert.equal(tg.posts[0]!.chatId, OWNER_CHAT);
      assert.deepEqual(tg.posts[0]!.data, [`elanous-card:${approvalId}:yes`, `elanous-card:${approvalId}:no`]);

      // 2. The waiting time runs out with no answer anywhere. Nobody taps and nothing is written in the folder: the message turns into the one
      //    expired line and the buttons are removed — once.
      await until(() => tg.edits.length === 1 && tg.cleared.length === 1,
        `the card did not expire by itself: edits=${JSON.stringify(tg.edits)} cleared=${JSON.stringify(tg.cleared)}`);
      assert.ok(Date.now() >= card.expiresAt, 'the message closed before the waiting time was over');
      assert.equal(EXPIRED_LINE, 'Expired — the waiting time is over');
      assert.deepEqual(tg.edits, [{ messageId: 701, text: 'Expired — the waiting time is over' }]);
      assert.deepEqual(tg.cleared, [701]);

      // 3. A late tap after expiry is refused on the phone, and the message is not touched twice.
      await tg.tap(`elanous-card:${approvalId}:no`);
      await until(() => tg.toasts.length === 1, 'the late tap was never answered with a toast');
      assert.equal(tg.toasts[0], 'This approval has expired');
      assert.equal(tg.edits.length, 1);

      ctx.recorder.event('card.expired', { postedButtonsGone: true, expiredLine: EXPIRED_LINE, lateTapToast: tg.toasts[0]! });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally {
      relay.stop();
    }
  },
}];
