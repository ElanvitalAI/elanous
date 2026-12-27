import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePresence } from '../../../away/presence.js';
import { renderTelegramResultCard } from '../../../rtcu/telegram-result-card.js';
import { TelegramBot } from '../../../telegram.js';
import { runOutputFirstCard, renderOutputCard } from '../../../rtcu/output-first-card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-TELEGRAM-RESULT-CARD-PROOF',
  title: 'Synthetic RTCU completion delivers one result card to the explicit Telegram recipient',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'rtcu-away-'));
    const priorRoot = process.env.ELANOUS_STATE_DIR;
    const priorSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    try {
    writePresence(true, 'scene');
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
    if (done.status !== 'done' || done.telegram !== 'sent' || count() !== 1 || first?.body.chat_id !== target.chatId)
      return simWorldFailure(`C1 away completion expected one sent card to ${target.chatId}; observed status=${done.status}, delivery=${done.telegram}, count=${count()}, chat=${first?.body.chat_id}`);
    if (JSON.stringify(done.evidence.stepLines) !== JSON.stringify(['Recorded action']))
      return simWorldFailure(`U1 tool evidence expected ["Recorded action"]; observed ${JSON.stringify(done.evidence.stepLines)}`);
    const rendererProbe = renderTelegramResultCard({ ...done, evidence: { ...done.evidence, stepLines: ['ARGUMENT_FREE_TOOL_STEP'] } });
    if (rendererProbe.includes('ARGUMENT_FREE_TOOL_STEP'))
      return simWorldFailure('U1 Telegram renderer expected zero tool steps; observed ARGUMENT_FREE_TOOL_STEP');
    if (done.status !== 'done' || done.telegram !== 'sent' || count() !== 1
        || first?.method !== 'sendMessage' || first.body.chat_id !== target.chatId
        || first.body.message_thread_id !== target.threadId
        || !String(first.body.text).includes('Done · Format the report')
        || !String(first.body.text).includes('View process:')
        || String(first.body.text).includes('PRIVATE_TOOL_LINE')
        || String(first.body.text).includes('Thinking')) return simWorldFailure(`Completion expected one result-only card to ${target.chatId}/${target.threadId}; observed count=${count()}, status=${done.status}, delivery=${done.telegram}, request=${JSON.stringify(first)}`);

    // Independently measure both boundaries: the card must not retain provider arguments,
    // and even the argument-free action summary must not reach Telegram.
    const steps = done.evidence.stepLines;
    if (!steps?.length || steps.some(line => line.includes('PRIVATE_TOOL_LINE')))
      return simWorldFailure('Provider tool content survived in the result card steps');
    if (steps.some(line => String(first.body.text).includes(line)))
      return simWorldFailure('A result card step was rendered in Telegram');

    const universe = await make('universe');
    const universeRequest = requests[1];
    if (universe.status !== 'done' || universe.telegram !== 'sent' || count() !== 2 || universeRequest?.method !== 'sendMessage' || universeRequest.body.chat_id !== target.chatId || universeRequest.body.message_thread_id !== target.threadId || String(universeRequest.body.text).includes('PRIVATE_TOOL_LINE') || String(universeRequest.body.text).includes('Recorded action'))
      return simWorldFailure(`U1 away completion expected one result card to ${target.chatId} without tool content; observed newCount=${count() - 1}, status=${universe.status}, delivery=${universe.telegram}, chat=${universeRequest?.body.chat_id}, text=${JSON.stringify(universeRequest?.body.text)}`);
    requests.pop(); // Keep the original scene's count assertions unchanged.
    writePresence(false, 'scene');
    const present = await make('present');
    if (present.status !== 'done' || present.telegram !== undefined || count() !== 1)
      return simWorldFailure(`E1 present completion expected zero new Telegram cards and no delivery status; observed ${count() - 1} new cards, status=${present.status}, delivery=${present.telegram}`);
    writePresence(true, 'scene');
    await make('local', 'done', false);
    if (count() !== 1) return simWorldFailure(`A run without a recipient expected zero new cards; observed ${count() - 1}`);
    const blocked = await make('blocked', 'needs-human');
    if (blocked.telegram !== 'sent' || count() !== 2 || !String(requests[1]?.body.text).includes('Next step:'))
      return simWorldFailure(`Blocked result expected one sent card with Next step; observed count=${count() - 1}, delivery=${blocked.telegram}, text=${JSON.stringify(requests[1]?.body.text)}`);
    // Telegram protocol bound, including an oversized synthetic instruction.
    await make('long', 'done', true, 'x'.repeat(8192));
    if (count() !== 3 || String(requests[2]?.body.text).length > 4096)
      return simWorldFailure(`Oversized result expected one card of at most 4096 characters; observed newCount=${count() - 2}, length=${String(requests[2]?.body.text).length}`);
    reject = true;
    const failedDelivery = await make('unreachable');
    if (failedDelivery.status !== 'done' || failedDelivery.telegram !== 'failed'
        || !renderOutputCard(failedDelivery).includes('Telegram delivery failed'))
      return simWorldFailure(`Failed delivery expected done local result and visible delivery failure; observed status=${failedDelivery.status}, delivery=${failedDelivery.telegram}, text=${JSON.stringify(renderOutputCard(failedDelivery))}`);
    ctx.recorder.event('rtcu.telegram-result', { cardsBeforeFailure: 3, requests: requests.length, localResult: failedDelivery.status });
    // proc-lifecycle/{setsid,double-fork,sync-busy,reaper,windows,inherited-fd}: n/a; no processes are spawned.
    return { ok: true };
    } finally {
      if (priorRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorRoot;
      if (priorSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = priorSource;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
