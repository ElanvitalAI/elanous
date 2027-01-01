// Project row through the real session-list service and desktop menu; only the daemon transport is synthetic.
import { createRequire } from 'node:module';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { ChatConversationList } from '../../../../apps/pwa/src/components/chat/ChatConversationList';
import { runChatTurnAcp } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import type { AcpConnection, AcpFrame } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { LeftMenuContext } from '../../../../apps/pwa/src/lib/left-menu';
import { _resetSessionsServiceSingletonForTest, getSessionsService } from '../../../../apps/pwa/src/lib/sessions-service';
import type { SimWorldScenario } from '../types.js';
import * as acp from '@agentclientprotocol/sdk';
import { join } from 'node:path';
import { createSession, appendMessage } from '../../../session/index.js';
import { handleSessionsStoreList } from '../../../nexus/api/sessions-store.js';
import { runAcpServer } from '../../../acp/server.js';
import { runScheduledTurn } from '../../../acp/scheduled-turn.js';
import { ChatClock, chatClockPolicy } from '../../../domains/chat-clock.js';
import { confirmSchedule, proposeSchedule } from '../../../domains/chat-schedule.js';
import type { AcpConnectionHandler } from '../../../acp/transport/types.js';
import { beginWaitingForYou } from '../../../acp/running-turns.js';
import { createChatEventBus } from '../../../nexus/api/chat-event-bus.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { wireSessionStoreEvents } from '../../../nexus/api/session-store-events.js';
import { handleSseEvents } from '../../../nexus/api/events.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { create, act } = pwa('react-test-renderer');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROJECT-SAYS-WORKING-ONLY-WHILE-IT-WORKS',
  title: 'A project says working only while its chat works',
  async run(ctx) {
    const keys = ['window', 'navigator', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'];
    const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    const put = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const storage = new Map<string, string>();
    const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
    put('localStorage', localStorage);
    put('navigator', { userAgent: 'Mozilla/5.0 Elanous Electron/39.2.0', platform: 'Win32' });
    put('window', Object.assign(new EventTarget(), { localStorage, location: { search: '?project=shop', href: 'http://localhost/app/chat/?project=shop', origin: 'http://localhost', assign() {} } }));
    put('IS_REACT_ACT_ENVIRONMENT', true);
    type Turn = 'running' | 'waiting-for-you' | null;
    const cards: Array<{ id: string; title: string; preview: string; projectId: string; updatedAt: string; messageCount: number; source: string; active: boolean; createdAt: string; turn: Turn }> = [
      { id: 'one', title: 'First', preview: '', projectId: 'shop', updatedAt: new Date().toISOString(), messageCount: 2, source: 'pwa', active: false, createdAt: '', turn: null },
      { id: 'two', title: 'Second', preview: '', projectId: 'shop', updatedAt: new Date().toISOString(), messageCount: 2, source: 'pwa', active: false, createdAt: '', turn: null },
    ];
    let realStore = false;
    let restartedStore: unknown;
    const bus = new NexusEventBus();
    const offEvents = wireSessionStoreEvents(bus, () => Date.now(), createChatEventBus());
    const client = { fetchJson: async (path: string) => path === '/v1/projects' ? { projects: [{ id: 'shop', name: 'Shop' }] } : path === '/v1/usage' ? { rows: [] } : path === '/v1/desktop/terminal-status' ? { terminals: [] } : realStore ? (restartedStore ?? handleSessionsStoreList(new Request(`http://localhost${path}`), { noAuth: true } as never).json()) : { sessions: cards },
      fetchResponse: async (path: string) => handleSseEvents(bus, new URL(path, 'http://localhost')), sessionStoreEventsUrl: () => '' };
    const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'one', setSessionId() {}, setConfig() {} };
    let tree: ReturnType<typeof create> | undefined;
    const failures: string[] = [];
    try {
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(LeftMenuContext.Provider, { value: { open: true, listPlace: null, footPlace: null } }, createElement(ChatConversationList, { desktopMode: 'chat' })))); });
      const refresh = async () => { await act(async () => { await getSessionsService(client as never).forceRefresh(); }); };
      const check = (name: string, expected: string) => {
        const actual = tree!.root.find((node: { props: Record<string, unknown> }) => node.props['data-elanous-project-status'] !== undefined).props['data-elanous-project-status'];
        ctx.recorder.event('project-status.check', { name, actual, expected });
        if (actual !== expected) failures.push(`${name}: expected ${expected}, got ${String(actual)}`);
      };
      await refresh();
      check('recent finished message', 'idle');
      cards[0]!.turn = 'running'; await refresh(); check('turn running', 'working');
      cards[1]!.turn = 'running'; cards[0]!.turn = null; await refresh(); check('other turn still running', 'working');
      cards[1]!.turn = 'waiting-for-you'; await refresh(); check('person must answer', 'Needs your answer');
      cards[1]!.turn = null; await refresh(); check('turn ended', 'idle');

      const env = { ELANOUS_SESSION_ROOT: join(ctx.universeRoot, 'project-status-sessions'), ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: ctx.universeRoot };
      const savedEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
      Object.assign(process.env, env);
      const session = createSession({ source: 'pwa', origin: 'pwa', projectId: 'shop' });
      const second = createSession({ source: 'pwa', origin: 'pwa', projectId: 'shop' });
      appendMessage(session.id, { role: 'user', content: 'A project chat', ts: new Date().toISOString() });
      appendMessage(second.id, { role: 'user', content: 'Another project chat', ts: new Date().toISOString() });
      realStore = true;
      await refresh();
      // Let the real SSE stream deliver its events to React.
      // source: src/ux-sim/sim-world/nexus/chats-running-mark-from-server.ts
      const deliver = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); }); };
      await deliver();
      const shutdown = new AbortController();
      let connect!: AcpConnectionHandler;
      let ready!: () => void;
      const serverReady = new Promise<void>(resolve => { ready = resolve; });
      let entered!: () => void, release!: () => void;
      let entering = new Promise<void>(resolve => { entered = resolve; });
      let gate = new Promise<void>(resolve => { release = resolve; });
      let failTurn = false;
      const server = runAcpServer({
        shutdownSignal: shutdown.signal,
        hasSession: id => id === session.id || id === second.id,
        transportFactory: async handler => { connect = handler; ready(); return { kind: 'in-process', address: 'scene', close: async () => {} }; },
        runTurn: async turn => { entered(); await gate; if (failTurn) throw new Error('Scene turn failed'); await turn.push('Done.'); },
      });
      let phone: ReturnType<ReturnType<typeof acp.client>['connect']> | undefined;
      try {
        await serverReady;
        const up = new TransformStream<Uint8Array, Uint8Array>();
        const down = new TransformStream<Uint8Array, Uint8Array>();
        void Promise.resolve(connect({ readable: up.readable, writable: down.writable, peerId: 'phone:scene', audience: 'operator', webClient: true, close: async () => {} })).catch(() => {});
        let receive: ((frame: AcpFrame) => void) | undefined;
        phone = acp.client({ name: 'elanous-phone' }).onNotification(acp.methods.client.session.update, ({ params }) => receive?.({ kind: 'sessionUpdate', method: 'session/update', params } as AcpFrame)).connect(acp.ndJsonStream(up.writable, down.readable));
        await phone.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientInfo: { name: 'elanous-phone', version: '1' }, clientCapabilities: {} });
        await phone.agent.request(acp.methods.agent.session.load, { sessionId: session.id, cwd: '/', mcpServers: [] });
        const phoneAcp = {
          on: (_kind: string, listener: (frame: AcpFrame) => void) => { receive = listener; return () => { receive = undefined; }; },
          send: (method: string, params: unknown) => phone!.agent.request(method as never, params as never),
        } as unknown as AcpConnection;
        put('navigator', { userAgent: 'Mozilla/5.0 iPhone', platform: 'iPhone' });
        const phoneTurn = runChatTurnAcp(phoneAcp, 'From my phone', { sessionId: session.id, provider: '', client: client as never, setSessionId() {} });
        await entering; await deliver(); check('phone turn running via SSE', 'working');
        const stopWaiting = beginWaitingForYou(session.id);
        await deliver(); check('real turn waits for answer via SSE', 'Needs your answer');
        stopWaiting(); await deliver(); check('real turn resumes via SSE', 'working');
        const releasePhone = release;
        entering = new Promise<void>(resolve => { entered = resolve; });
        gate = new Promise<void>(resolve => { release = resolve; });
        const concurrent = runScheduledTurn(connect, { jobId: 'concurrent', sessionId: second.id, text: 'Another turn', maxMs: chatClockPolicy().max_run_min * 60_000 });
        await entering; await deliver(); check('two actual turns running', 'working');
        releasePhone(); await phoneTurn; await deliver(); check('second actual turn still running', 'working');
        release(); await concurrent; await deliver(); check('both actual turns ended', 'idle');
        entering = new Promise<void>(resolve => { entered = resolve; });
        gate = new Promise<void>(resolve => { release = resolve; });
        const request = { title: 'Morning report', action: { kind: 'prompt', text: 'Scheduled report' }, rule: '0 9 * * *', timezone: 'Asia/Seoul', conversation: session.id };
        const proposal = proposeSchedule(request);
        if ('error' in proposal) throw new Error(proposal.error);
        const set = await confirmSchedule(request);
        if ('error' in set) throw new Error(set.error);
        const due = new Date(proposal.proposal.nextRuns[0]!);
        const clock = new ChatClock({ now: () => due, hasConversation: id => id === session.id, turn: input => runScheduledTurn(connect, input) });
        const scheduled = clock.check();
        await entering; await deliver(); check('scheduled turn running via SSE', 'working');
        release();
        if (await scheduled !== 1) throw new Error('The clock did not run exactly one scheduled turn');
        await deliver(); check('scheduled turn ended via SSE', 'idle');
        entering = new Promise<void>(resolve => { entered = resolve; });
        gate = new Promise<void>(resolve => { release = resolve; });
        failTurn = true;
        const failed = runChatTurnAcp(phoneAcp, 'Fail this turn', { sessionId: session.id, provider: '', client: client as never, setSessionId() {} }).catch(() => undefined);
        await entering; await deliver(); check('failing turn running via SSE', 'working');
        release(); await failed; await deliver(); check('failed turn cleared via SSE', 'idle');

        // A new service process must not inherit an unfinished turn from the killed process.
        const storeModule = new URL('../../../nexus/api/sessions-store.js', import.meta.url).href;
        const turnsModule = new URL('../../../acp/running-turns.js', import.meta.url).href;
        const readStore = `const {handleSessionsStoreList}=await import(${JSON.stringify(storeModule)}); const response=handleSessionsStoreList(new Request('http://localhost/v1/sessions/store'),{noAuth:true}); console.log(JSON.stringify(await response.json()));`;
        const child = Bun.spawn([process.execPath, '-e', `const {beginRunningTurn}=await import(${JSON.stringify(turnsModule)}); beginRunningTurn(${JSON.stringify(session.id)}); ${readStore} await new Promise(resolve=>process.stdin.on('end',resolve));`], { env: process.env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
        try {
          const first = await child.stdout.getReader().read();
          if (first.done) throw new Error('Service exited before reporting its running turn');
          restartedStore = JSON.parse(new TextDecoder().decode(first.value).trim());
          await refresh(); check('service process running', 'working');
        } finally { child.kill(); await child.exited; }
        const restarted = Bun.spawn([process.execPath, '-e', readStore], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
        const restartedOutput = await new Response(restarted.stdout).text();
        if (await restarted.exited !== 0) throw new Error('Restarted service could not read session list');
        restartedStore = JSON.parse(restartedOutput.trim());
        await refresh(); check('restarted service has no stale turn', 'idle');
        restartedStore = undefined;
      } finally {
        release(); phone?.close(); shutdown.abort(); await server;
        for (const [key, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      }
      return failures.length ? { ok: false, reason: failures.join('; '), diff: failures.join('; ') } : { ok: true };
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      _resetSessionsServiceSingletonForTest();
      offEvents();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    }
  },
}];