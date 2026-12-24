import { TelegramBot } from '../../../telegram.js';
import { runOutputFirstCard, renderOutputCard } from '../../../rtcu/output-first-card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-TELEGRAM-RESULT-CARD-PROOF',
  title: 'Synthetic RTCU completion delivers one result card to the explicit Telegram recipient',
  async run(ctx) {
    const requests: { method: string; body: Record<string, unknown> }[] = [];
    const count = () => requests.length;
    let reject = false;
    const bot = new TelegramBot({
      token: `${ctx.seed}:synthetic`, allowedUsers: [], onMessage: async () => {},
      perChatGapMs: 0, sleepImpl: async () => {},
      fetchImpl: (async (url, init) => {
        requests.push({ method: new URL(String(url)).pathname.split('/').at(-1)!, body: JSON.parse(String(init?.body)) });
        return reject
          ? Response.json({ ok: false, error_code: 403, description: 'Synthetic recipient unavailable' }, { status: 403 })
          : Response.json({ ok: true, result: { message_id: requests.length } });
      }) as typeof fetch,
    });
    const target = { bot, chatId: -ctx.seed, threadId: ctx.seed };
    const progress: string[] = [];
    const make = (run: string, outcome = 'done', telegram = true, title = 'Format the report') => runOutputFirstCard(
      { say: title, app: 'Fixture editor' }, { graph: 'synthetic-rtcu', run, node: 'screen' }, {
        focus: { current: () => 'user-document' },
        onProgress: line => progress.push(line),
        ...(telegram ? { telegram: target } : {}),
        provider: async () => ({ ok: true, outcome, evidence: {
          mode: 'dry-run', frameHashes: ['synthetic-frame'], lines: ['PRIVATE_TOOL_LINE'], stopReason: 'completed',
        } }),
      });
    const done = await make('complete');
    const first = requests[0];
    if (done.status !== 'done' || done.telegram !== 'sent' || count() !== 1
        || first?.method !== 'sendMessage' || first.body.chat_id !== target.chatId
        || first.body.message_thread_id !== target.threadId
        || !String(first.body.text).includes('Done · Format the report')
        || !String(first.body.text).includes('View process:')
        || String(first.body.text).includes('PRIVATE_TOOL_LINE')
        || String(first.body.text).includes('Thinking')) return simWorldFailure('Completion did not send exactly one result-only card');

    // Recipient omission is not E1: the product has no presence input to suppress a configured recipient.
    await make('local', 'done', false);
    if (count() !== 1) return simWorldFailure('A run without a recipient sent a message');
    const blocked = await make('blocked', 'needs-human');
    if (blocked.telegram !== 'sent' || count() !== 2 || !String(requests[1]?.body.text).includes('Next step:'))
      return simWorldFailure('Blocked result lost its human hand-off');
    // Telegram protocol bound, including an oversized synthetic instruction.
    await make('long', 'done', true, 'x'.repeat(8192));
    if (count() !== 3 || String(requests[2]?.body.text).length > 4096)
      return simWorldFailure('An oversized result was split into multiple cards');
    reject = true;
    const failedDelivery = await make('unreachable');
    if (failedDelivery.status !== 'done' || failedDelivery.telegram !== 'failed'
        || !renderOutputCard(failedDelivery).includes('Telegram delivery failed'))
      return simWorldFailure('Delivery failure hid or changed the local task result');
    ctx.recorder.event('rtcu.telegram-result', { cardsBeforeFailure: 3, requests: requests.length, localResult: failedDelivery.status });
    // proc-lifecycle/{setsid,double-fork,sync-busy,reaper,windows,inherited-fd}: n/a; no processes are spawned.
    return { ok: true };
  },
}];
