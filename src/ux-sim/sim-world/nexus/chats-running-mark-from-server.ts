// Real session cards and event stream, read by two independent PWA session services.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beginRunningTurn, beginWaitingForYou } from '../../../acp/running-turns.js';
import { createChatEventBus } from '../../../nexus/api/chat-event-bus.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { wireSessionStoreEvents } from '../../../nexus/api/session-store-events.js';
import { handleSseEvents } from '../../../nexus/api/events.js';
import { handleSessionsStoreList } from '../../../nexus/api/sessions-store.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { appendMessage, createSession } from '../../../session/index.js';
import { SessionsService } from '../../../../apps/pwa/src/lib/sessions-service.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const page = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/${file}`, import.meta.url)));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
interface RenderNode { type: unknown; props: Record<string, any>; children: (RenderNode | string)[]; findAll(test: (node: RenderNode) => boolean): RenderNode[] }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHATS-RUNNING-MARK-FROM-SERVER',
  title: 'Server turn state reaches session subscribers',
  async run(ctx) {
    const before = getElanousConfigDirOverride();
    const windowBefore = Object.getOwnPropertyDescriptor(globalThis, 'window');
    setElanousConfigDir(ctx.universeRoot);
    Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
    const bus = new NexusEventBus(), turns = createChatEventBus();
    const off = wireSessionStoreEvents(bus, () => 1, turns);
    const phone: unknown[] = [], desktop: unknown[] = [];
    const unsubPhone = bus.subscribe((e) => phone.push(e.detail), ['session.updated']);
    const unsubDesktop = bus.subscribe((e) => desktop.push(e.detail), ['session.updated']);
    const services: SessionsService[] = [];
    let end: (() => void) | undefined;
    let tree: { root: RenderNode; unmount(): void } | undefined;
    let server: ReturnType<typeof Bun.spawn> | undefined;
    const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const actBefore = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    try {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'ko-KR', platform: 'Mac' } });
      const { id } = createSession({ source: 'pwa', origin: 'pwa' });
      appendMessage(id, { role: 'user', content: 'Hello', ts: new Date().toISOString() });
      const client = () => ({
        fetchJson: async () => handleSessionsStoreList(new Request('http://scene/v1/sessions/store', { headers: { authorization: 'Bearer scene' } }), { bearerToken: 'scene' } as never).json(),
        fetchResponse: async (path: string) => handleSseEvents(bus, new URL(path, 'http://scene')),
      });
      const device = async () => { const s = new SessionsService(client() as never); services.push(s); s.start(); await s.forceRefresh(); await new Promise((r) => setTimeout(r, 20)); return s; };
      const phonePage = await device(), desktopPage = await device();
      const observed = (s: SessionsService) => s.list().find((row) => row.id === id)?.running;
      assert.equal(observed(desktopPage), false, `desktop idle: expected false, observed ${String(observed(desktopPage))}`);
      end = beginRunningTurn(id);
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(observed(phonePage), true, 'phone running: expected true');
      assert.equal(observed(desktopPage), true, 'desktop running: expected true');
      // Open the actual list on a second device after the phone has started the turn.
      const desktopClient = client();
      const { ChatConversationList } = page('components/chat/ChatConversationList.tsx');
      const { DaemonContext } = page('components/providers/DaemonProvider.tsx');
      const { getSessionsService } = page('lib/sessions-service.ts');
      await act(async () => {
        tree = create(createElement(DaemonContext.Provider, { value: { client: desktopClient, config: { baseUrl: '' }, sessionId: '', setSessionId() {} } }, createElement(ChatConversationList)));
        await getSessionsService(desktopClient).forceRefresh();
        await new Promise((r) => setTimeout(r, 30));
      });
      const text = (node: RenderNode | string): string => typeof node === 'string' ? node : node.children.map(text).join('');
      const rendered = () => {
        const rows = tree!.root.findAll((n) => n.type === 'button' && n.props['data-elanous-running-chat'] === id);
        return rows.map(text).join(' | ');
      };
      assert.ok(rendered().includes('작업 중'), `desktop running badge: expected 작업 중, observed ${JSON.stringify(rendered())}`);
      const reloaded = await device();
      assert.equal(observed(reloaded), true, 'reloaded desktop running: expected true');
      const endWaiting = beginWaitingForYou(id);
      await new Promise((r) => setTimeout(r, 30));
      for (const page of [phonePage, desktopPage, reloaded]) {
        const actual = page.list().find((row) => row.id === id)?.turn;
        assert.equal(actual, 'waiting-for-you', `waiting: expected waiting-for-you, observed ${String(actual)}`);
      }
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      assert.ok(rendered().includes('기다리는 중'), `desktop waiting badge: expected 기다리는 중, observed ${JSON.stringify(rendered())}`);
      const phoneClient = client();
      await act(async () => { tree!.unmount(); page('lib/sessions-service.ts')._resetSessionsServiceSingletonForTest();
        tree = create(createElement(DaemonContext.Provider, { value: { client: phoneClient, config: { baseUrl: '' }, sessionId: '', setSessionId() {} } }, createElement(ChatConversationList)));
        await getSessionsService(phoneClient).forceRefresh(); await new Promise((r) => setTimeout(r, 30)); });
      assert.ok(rendered().includes('기다리는 중'), `phone waiting badge: expected 기다리는 중, observed ${JSON.stringify(rendered())}`);
      await act(async () => { tree!.unmount(); page('lib/sessions-service.ts')._resetSessionsServiceSingletonForTest();
        tree = create(createElement(DaemonContext.Provider, { value: { client: desktopClient, config: { baseUrl: '' }, sessionId: '', setSessionId() {} } }, createElement(ChatConversationList)));
        await getSessionsService(desktopClient).forceRefresh(); await new Promise((r) => setTimeout(r, 30)); });
      const waitingReload = await device();
      assert.equal(waitingReload.list().find((row) => row.id === id)?.turn, 'waiting-for-you', 'reload expected waiting-for-you');
      endWaiting();
      end(); end = undefined;
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(observed(phonePage), false, 'phone ended: expected false');
      assert.equal(observed(desktopPage), false, 'desktop ended: expected false');
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      assert.equal(rendered(), '', `desktop ended badge: expected no running row, observed ${JSON.stringify(rendered())}`);
      const restarted = await device();
      assert.equal(observed(restarted), false, 'fresh page after turn ends: expected false');

      // A separate computer process owns a turn until it is killed, without calling its disposer.
      // Both processes use the same on-disk sessions; a new process gets fresh turn memory.
      const script = join(ctx.universeRoot, 'running-server-scene.ts');
      const ready = join(ctx.universeRoot, 'running-server-ready');
      const runningModule = pathToFileURL(resolve('src/acp/running-turns.ts')).href;
      const configModule = pathToFileURL(resolve('src/elanous-config-dir.ts')).href;
      const storeModule = pathToFileURL(resolve('src/nexus/api/sessions-store.ts')).href;
      writeFileSync(script, `import { beginRunningTurn } from ${JSON.stringify(runningModule)};
import { setElanousConfigDir } from ${JSON.stringify(configModule)};
import { handleSessionsStoreList } from ${JSON.stringify(storeModule)};
import { writeFileSync } from 'node:fs';
setElanousConfigDir(process.argv[2]);
if (process.argv[5] === 'running') beginRunningTurn(process.argv[3]);
const server = Bun.serve({ port: 0, fetch: (request) => handleSessionsStoreList(request, { bearerToken: 'scene' } as never) });
writeFileSync(process.argv[4], String(server.port));`);
      const startServer = async (mode: string) => {
        if (existsSync(ready)) unlinkSync(ready);
        server = Bun.spawn([process.execPath, script, ctx.universeRoot, id, ready, mode], { stdout: 'ignore', stderr: 'inherit' });
        for (let n = 0; n < 200 && !existsSync(ready); n++) await new Promise((r) => setTimeout(r, 10));
        assert.ok(existsSync(ready), `server ${mode}: expected ready file, observed none`);
        return `http://127.0.0.1:${readFileSync(ready, 'utf8')}`;
      };
      let address = await startServer('running');
      const restartClient = {
        fetchJson: async (path: string) => (await fetch(new URL(path, address), { headers: { authorization: 'Bearer scene' } })).json(),
        fetchResponse: async () => new Response(null, { status: 503 }),
      };
      await act(async () => { tree!.unmount(); page('lib/sessions-service.ts')._resetSessionsServiceSingletonForTest();
        tree = create(createElement(DaemonContext.Provider, { value: { client: restartClient, config: { baseUrl: '' }, sessionId: '', setSessionId() {} } }, createElement(ChatConversationList)));
        await getSessionsService(restartClient).forceRefresh(); await new Promise((r) => setTimeout(r, 30)); });
      assert.ok(rendered().includes('작업 중'), `before server restart: expected 작업 중, observed ${JSON.stringify(rendered())}`);
      server!.kill(); await server!.exited; server = undefined;
      address = await startServer('idle');
      await act(async () => { await getSessionsService(restartClient).forceRefresh(); await new Promise((r) => setTimeout(r, 30)); });
      assert.equal(rendered(), '', `after mid-turn server restart: expected no running row, observed ${JSON.stringify(rendered())}`);

      phone.length = 0; desktop.length = 0;
      end = beginRunningTurn('scene-chat');
      turns.publish('scene-chat', { event: 'turn-begin', data: {} });
      end(); end = undefined;
      turns.publish('scene-chat', { event: 'turn-end', data: {} });
      const expected = [
        { sessionId: 'scene-chat', turn: 'running' },
        { sessionId: 'scene-chat', turn: 'running' },
        { sessionId: 'scene-chat', turn: 'running' },
        { sessionId: 'scene-chat', turn: null },
      ];
      assert.deepEqual(phone, expected, `phone expected ${JSON.stringify(expected)}, observed ${JSON.stringify(phone)}`);
      assert.deepEqual(desktop, expected, `desktop expected ${JSON.stringify(expected)}, observed ${JSON.stringify(desktop)}`);
      ctx.recorder.event('turn-state', { phone, desktop });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally {
      if (server) { server.kill(); await server.exited; }
      if (tree) await act(async () => { tree!.unmount(); });
      page('lib/sessions-service.ts')._resetSessionsServiceSingletonForTest();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = actBefore;
      if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore); else Reflect.deleteProperty(globalThis, 'navigator');
      end?.(); for (const s of services) s.dispose(); unsubPhone(); unsubDesktop(); off();
      if (before) setElanousConfigDir(before); else resetElanousConfigDir();
      if (windowBefore) Object.defineProperty(globalThis, 'window', windowBefore); else delete (globalThis as { window?: Window }).window;
    }
  },
}];
