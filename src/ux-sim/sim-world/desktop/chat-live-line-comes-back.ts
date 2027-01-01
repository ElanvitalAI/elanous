// CHAT-LIVE-LINE-COMES-BACK — an open chat holds one line for all its news: the list of chats, the account, what the AI is doing. The
// line breaks. It comes back by itself, what the AI does is shown again, and the list and the account are asked for once, because the
// news of the break were not sent again. An AI that finished during the break does not stand there as working: what is true now is asked.
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client';
import { subscribeFeatureViewerChanges } from '../../../../apps/pwa/src/lib/feature-viewer-events';
import { SessionsService } from '../../../../apps/pwa/src/lib/sessions-service';
import { AgentStatusStore } from '../../../agent-status/store';
import { wireAgentStatusEvents } from '../../../nexus/api/agent-status-event-bridge';
import { NexusEventBus } from '../../../nexus/api/event-bus';
import { handleSseEvents } from '../../../nexus/api/events';
import { handleAgentStatusGet } from '../../../nexus/api/meta-api';
import { simWorldFailure, type SimWorldScenario } from '../types';

const until = async (is: () => boolean): Promise<void> => { for (let i = 0; i < 300 && !is(); i++) await Bun.sleep(10); }; // wait-reason: the line comes back after its first pause of a second

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-LIVE-LINE-COMES-BACK',
  title: 'The one line for the news of a chat page breaks and comes back by itself',
  async run(ctx) {
    ctx.readProduct('apps/pwa/src/lib/live-events.ts');
    ctx.readProduct('apps/pwa/src/lib/daemon-client.ts');
    const bus = new NexusEventBus(), asked: string[] = [], lines = new Set<() => void>(), failures: string[] = [];
    const agents = new AgentStatusStore(), present: string[] = []; wireAgentStatusEvents(bus, agents);
    let lists = 0, account = 0;
    /** The product's own answer to /v1/events, on a line this scene can cut. */
    class Service extends DaemonClient {
      override async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
        if (path === '/v1/agent-status') return handleAgentStatusGet(new Request(`http://service${path}`, { headers: { authorization: 'Bearer scene' } }), { bearerToken: 'scene', agentStatusStore: agents } as never);
        if (!path.startsWith('/v1/events')) { lists += 1; return Response.json({ ok: true, sessions: [], total: 0 }); }
        asked.push(path);
        const reader = handleSseEvents(bus, new URL(path, 'http://service')).body!.getReader();
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            const cut = (): void => { if (!lines.delete(cut)) return; void reader.cancel(); controller.error(new Error('the line was cut')); };
            lines.add(cut); init?.signal?.addEventListener('abort', cut);
            void (async () => { for (;;) { const { value, done } = await reader.read(); if (done || !lines.has(cut)) return; controller.enqueue(value); } })();
          },
        }), { headers: { 'content-type': 'text/event-stream' } });
      }
    }
    const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
    if (!had) Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    const client = new Service({ baseUrl: 'http://service', token: '', provider: '' }), doing: string[] = [];
    const list = new SessionsService(client);
    const leave = [
      subscribeFeatureViewerChanges(client, () => { account += 1; }),
      client.subscribeChatFeedbackEvents('chat', { agentStatus: { onFeedback: (said) => doing.push(String((said.payload as { lastEvent?: string }).lastEvent)), onNow: (now) => present.push([...now].map(([name, is]) => `${name} ${is.status}`).join()) }, hudSegment: { onFeedback: () => {} } }),
    ];
    const works = (lastEvent: string): void => { agents.set('a', 'working', lastEvent); };
    try {
      list.start();
      await until(() => lines.size > 0);
      if (asked.length !== 1 || lines.size !== 1) failures.push(`${asked.length} openings and ${lines.size} lines instead of one`);
      for (const topic of ['session.', 'config.changed', 'agent.status', 'hud.segment']) if (!asked[0]?.includes(topic)) failures.push(`the line does not ask for ${topic}`);
      works('reads the table'); await until(() => doing.length === 1);
      const before = [lists, account];
      [...lines][0]?.();
      works('lost in the break'); agents.set('b', 'done');
      await until(() => asked.length === 2);
      await until(() => present.length === 1);
      if (present.join() !== 'a working,b done') failures.push(`after the break the agents were said to be «${present.join()}»`);
      works('writes the answer'); await until(() => doing.length === 2);
      await until(() => lists > before[0]!);
      if (doing.join('; ') !== 'reads the table; writes the answer') failures.push(`what the AI is doing said «${doing.join('; ')}»`);
      if (lists !== before[0]! + 1) failures.push(`the list was read ${lists - before[0]!} times after the break`);
      if (account !== before[1]! + 1) failures.push(`the account was asked ${account - before[1]!} times after the break`);
      if (lines.size !== 1) failures.push(`${lines.size} lines after the break`);
      ctx.recorder.event('chat.live-line', { openings: asked.length, doing, lists: lists - before[0]!, account: account - before[1]! });
      list.stop(); leave.splice(0).forEach((go) => go());
      if (lines.size) failures.push('a line stayed open after the page was left');
    } finally {
      list.dispose(); leave.forEach((go) => go());
      if (!had) delete (globalThis as { window?: unknown }).window;
    }
    return failures.length ? simWorldFailure(failures.join('; ')) : { ok: true };
  },
}];
