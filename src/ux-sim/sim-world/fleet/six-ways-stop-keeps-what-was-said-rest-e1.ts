// SIX-WAYS-STOP-KEEPS-WHAT-WAS-SAID-REST-E1 — stop preserves received words and ignores late words.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AcpConnection, AcpFrame, AcpFrameHandler } from '../../../../apps/pwa/src/lib/daemon-client';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function textChunk(sessionId: string, text: string): AcpFrame {
  return {
    kind: 'sessionUpdate',
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  } as AcpFrame;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-STOP-KEEPS-WHAT-WAS-SAID-REST-E1',
  title: 'Stopping preserves received words and ignores later words',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    ctx.readProduct('apps/pwa/src/lib/chat-runtime.ts');
    const sessionId = 'sim-stop-session';
    const requestDir = join(ctx.universeRoot, 'fake-device');
    mkdirSync(requestDir, { recursive: true });
    const requestPath = join(requestDir, 'request.json');
    writeFileSync(requestPath, JSON.stringify({ sessionId, prompt: 'stop this answer' }));
    const request = JSON.parse(readFileSync(requestPath, 'utf8')) as { sessionId: string; prompt: string };

    const handlers = new Set<AcpFrameHandler>();
    const sent: string[] = [];
    let promptStarted!: () => void;
    const started = new Promise<void>((resolve) => { promptStarted = resolve; });
    let finishPrompt!: (value: unknown) => void;
    const prompt = new Promise<unknown>((resolve) => { finishPrompt = resolve; });
    const acp = {
      send: async (method: string) => {
        sent.push(method);
        if (method === 'session/prompt') {
          handlers.forEach((handler) => handler(textChunk(request.sessionId, 'already received')));
          promptStarted();
          return prompt;
        }
        return null;
      },
      on: (kind: string, handler: AcpFrameHandler) => {
        if (kind === 'sessionUpdate') {
          handlers.add(handler);
          return () => handlers.delete(handler);
        }
        return () => {};
      },
      onAny: () => () => {},
      onRequest: () => () => {},
      onState: () => () => {},
      state: 'OPEN' as const,
      close: () => {},
      readyState: 1,
      ready: Promise.resolve(request.sessionId),
    } as unknown as AcpConnection;

    const { DaemonClient } = await import('../../../../apps/pwa/src/lib/daemon-client');
    const { runChatTurnAcp } = await import('../../../../apps/pwa/src/lib/chat-runtime');
    const client = new DaemonClient({ baseUrl: 'http://simulated.local', token: 'sim-token', provider: 'anthropic' });
    const controller = new AbortController();
    const partials: string[] = [];
    const sessionIdChanges: string[] = [];
    const running = runChatTurnAcp(acp, request.prompt, {
      client,
      sessionId: request.sessionId,
      provider: 'anthropic',
      setSessionId: (nextSessionId) => sessionIdChanges.push(nextSessionId),
    }, {
      signal: controller.signal,
      onPartial: (full) => partials.push(full),
    });

    await started;
    const deliveredPieceBeforeStop = partials.slice();
    controller.abort();
    const sentAfterFirstStop = sent.slice();
    const partialsAfterFirstStop = partials.slice();
    const sessionIdChangesAfterFirstStop = sessionIdChanges.slice();
    controller.abort();
    const secondStopNoOtherSideEffects =
      JSON.stringify(sent) === JSON.stringify(sentAfterFirstStop)
      && JSON.stringify(partials) === JSON.stringify(partialsAfterFirstStop)
      && JSON.stringify(sessionIdChanges) === JSON.stringify(sessionIdChangesAfterFirstStop);
    handlers.forEach((handler) => handler(textChunk(request.sessionId, ' words after stop')));
    finishPrompt({ stopReason: 'cancelled' });
    const result = await running;

    const secondStopDoesNothing = sent.filter((method) => method === 'session/cancel').length === 1;
    const lateWordsAreNotAdded = result.message.text === 'already received' && partials.join('|') === 'already received';
    const c1SecondStopAndLateWordsAreIgnored = secondStopDoesNothing && secondStopNoOtherSideEffects && lateWordsAreNotAdded;
    const deliveredPieceArrivedBeforeStop = deliveredPieceBeforeStop.length === 1 && deliveredPieceBeforeStop[0] === 'already received';
    const deliveredPieceRepresentationStays = result.message.role === 'assistant'
      && result.message.text === 'already received'
      && result.message.incomplete === true
      && result.message.meta?.stopReason === 'cancelled'
      && result.message.blocks === undefined;
    const realEntryPointWasUsed = sent[0] === 'session/prompt' && request.prompt === 'stop this answer';
    ctx.recorder.event('six-ways-stop-keeps-what-was-said-rest-e1', {
      C1_second_stop_and_late_words_ignored: c1SecondStopAndLateWordsAreIgnored,
      C1_second_stop_does_nothing: secondStopDoesNothing,
      C1_second_stop_no_other_side_effects: secondStopNoOtherSideEffects,
      C1_late_words_not_added: lateWordsAreNotAdded,
      E1_delivered_piece_arrived_before_stop: deliveredPieceArrivedBeforeStop,
      E1_delivered_piece_representation_stays: deliveredPieceRepresentationStays,
      U1_real_entry_point: realEntryPointWasUsed,
    });
    if (!c1SecondStopAndLateWordsAreIgnored) return simWorldFailure(`C1 second stop or late words changed state, observed ${sent.join(',')} / ${result.message.text}`);
    if (!deliveredPieceArrivedBeforeStop) return simWorldFailure(`E1 expected delivered words before stop, observed ${deliveredPieceBeforeStop.join('|')}`);
    if (!deliveredPieceRepresentationStays) return simWorldFailure(`E1 expected delivered representation to stay, observed ${JSON.stringify(result.message)}`);
    if (!realEntryPointWasUsed) return simWorldFailure('U1 expected the real ACP chat entry point with synthetic input');
    return { ok: true };
  },
}];
