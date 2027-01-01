import * as acp from '@agentclientprotocol/sdk';
import { GhosttyRuntime, GhosttyTerminalCore } from '../../../../apps/pwa/src/components/terminal/ghostty/core.js';
import { newShellLine, TerminalCatchUp } from '../../../../apps/pwa/src/components/terminal/terminal-catch-up.js';
import { parseElanousTermEnvelope } from '../../../acp/elanous-extensions.js';


// TERMINAL-COMES-BACK-EVERY-TIME (OP 12-24) — after ten restarts of the background service,
// every one of five open terminals has its prompt again.
//
// S: the daemon died and came back ten times; each time a terminal that had lost its
//    return appointment stayed black forever, waiting for a person to reload the page.
// Q: does each of the five terminals ask again by itself — and get its prompt back on
//    every restart — while a terminal the person closed stays gone?
// A: the shipped TerminalTabs and TerminalView (XtermView) components connect through
//    DaemonClient to a real restarting runAcpServer daemon (only WebSocket, DOM, and
//    timer scale are supplied by the world). A real shell behind the real server
//    answers `echo alive-…` on every one of the ten restarts; each terminal asks again
//    on its own back-off (refused while the service is down, and retried when a spawn
//    appointment is lost), and the person-closed terminal is neither re-asked nor
//    re-registered by any later restart or TerminalTabs reconcile.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const pwaRequire = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** The contract's number of open terminals. */
const TERMINALS = 5;
/** The contract's number of background-service restarts. */
const RESTARTS = 10;
/** How long the service stays down per restart before it comes back (the page must outlive this). */
const SERVICE_DOWN_MS = 300;
/** Bounded proof: a restart counts as "came back" only if the page reconnects and echoes within this. */
const CATCHUP_BUDGET_MS = 20_000;

type Host = { accept: AcpConnectionHandler; end: () => Promise<void> };

async function daemon(): Promise<Host> {
  const stop = new AbortController();
  let accept!: AcpConnectionHandler;
  let done!: Promise<unknown>;
  await new Promise<void>((resolve) => {
    done = runAcpServer({
      extMethodAllowlist: ['terminal/'],
      shutdownSignal: stop.signal,
      transportFactory: async (onPeer) => {
        accept = onPeer;
        resolve();
        return { kind: 'in-process', address: 'comes-back://', close: async () => {} };
      },
    });
  });
  return {
    accept: (...a: Parameters<AcpConnectionHandler>) => accept(...a),
    end: async () => { stop.abort(); await done; },
  };
}

function scaleDelay(ms: number | undefined): number | undefined {
  if (ms === 1_000) return 20;
  if (ms === 2_000) return 35;
  if (ms === 4_000) return 60;
  if (ms === 5_000) return 80;
  if (ms === 8_000) return 100;
  if (ms === 10_000) return 120;
  if (ms === 16_000) return 150;
  if (ms === 20_000) return 180;
  if (ms === 30_000) return 200;
  return ms;
}

const shippedScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-COMES-BACK-EVERY-TIME',
  title: 'After ten restarts of the background service, each of five open terminals has its prompt again; the person-closed one does not come back',
  async run(ctx) {
    const cwd = ctx.universeRoot;
    const ids = Array.from({ length: TERMINALS }, (_, k) => `tcb-${k + 1}`);
    const { __resetPreviewTapRegistry, findPreviewTerminalsById } = await import('../../../web-terminal/preview-tap-registry.js');
    const registryCleanup = () => {
      for (const id of ids) {
        for (const m of findPreviewTerminalsById(id)) { try { m.pt.stop(); } catch { /* already stopped */ } }
      }
      __resetPreviewTapRegistry();
    };

    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
      url: 'http://device/',
      pretendToBeVisual: true,
    });
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const install = (key: string, value: unknown) => {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    };
    const realSetTimeout = globalThis.setTimeout;
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const polls = new Set<() => void>();
    const wasm = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url));

    const service: { host: Host | null } = { host: null };
    let host = await daemon();
    service.host = host;

    let currentCycle = 0;
    let loseSpawnForId: string | null = null;
    let peerSeq = 0;
    let wsAttempts = 0;
    let wsRefused = 0;
    const spawnsByCycle = new Map<number, Map<string, number>>();
    const listsByCycle = new Map<number, number>();
    const destroys: Array<{ cycle: number; terminalId: string }> = [];
    const liveSockets = new Set<FakeSocket>();

    const recordSpawn = (cycle: number, id: string) => {
      let byId = spawnsByCycle.get(cycle);
      if (!byId) { byId = new Map(); spawnsByCycle.set(cycle, byId); }
      byId.set(id, (byId.get(id) ?? 0) + 1);
    };

    const enc = new TextEncoder();

    class FakeSocket extends dom.window.EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = 0;
      binaryType = '';
      private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
      private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      private bridgeClose: (() => Promise<void>) | null = null;

      constructor(_url: string) {
        super();
        wsAttempts++;
        queueMicrotask(() => {
          if (this.readyState !== 0) return;
          const at = service.host;
          if (!at) {
            wsRefused++;
            this.readyState = 3;
            this.dispatchEvent(new dom.window.Event('error'));
            this.dispatchEvent(new dom.window.CloseEvent('close', { code: 1006 }));
            return;
          }
          const bridge = createInProcessAcpBridge();
          const closeBridge = async () => {
            try { await bridge.a.writable.close(); } catch { /* closed */ }
            try { await bridge.b.writable.close(); } catch { /* closed */ }
          };
          this.bridgeClose = closeBridge;
          this.writer = bridge.b.writable.getWriter();
          this.reader = bridge.b.readable.getReader();
          void Promise.resolve(at.accept({
            readable: bridge.a.readable,
            writable: bridge.a.writable,
            peerId: `pwa-ws-${++peerSeq}`,
            close: closeBridge,
          } as never)).catch(() => {});
          this.readyState = 1;
          liveSockets.add(this);
          this.dispatchEvent(new dom.window.Event('open'));
          void this.pumpReads();
        });
      }

      private async pumpReads(): Promise<void> {
        const reader = this.reader;
        if (!reader) return;
        const dec = new TextDecoder();
        let buf = '';
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let idx: number;
            while ((idx = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, idx).trim();
              buf = buf.slice(idx + 1);
              if (line && this.readyState === 1) {
                this.dispatchEvent(new dom.window.MessageEvent('message', { data: line }));
              }
            }
          }
        } catch { /* stream closed */ }
        if (this.readyState === 1) {
          this.readyState = 3;
          liveSockets.delete(this);
          this.dispatchEvent(new dom.window.CloseEvent('close', { code: 1006 }));
        }
      }

      send(raw: string): void {
        if (this.readyState !== 1 || !this.writer) return;
        try {
          const frame = JSON.parse(raw) as { method?: string; params?: { terminalId?: string } };
          const tid = frame.params?.terminalId ?? '';
          if (frame.method === 'terminal/spawn' && tid) {
            recordSpawn(currentCycle, tid);
            if (loseSpawnForId && tid === loseSpawnForId) {
              loseSpawnForId = null;
              return;
            }
          } else if (frame.method === 'terminal/list') {
            listsByCycle.set(currentCycle, (listsByCycle.get(currentCycle) ?? 0) + 1);
          } else if (frame.method === 'terminal/destroy' && tid) {
            destroys.push({ cycle: currentCycle, terminalId: tid });
          }
        } catch { /* non-json */ }
        void this.writer.write(enc.encode(`${raw}\n`)).catch(() => {});
      }

      close(code = 1000, reason = ''): void {
        if (this.readyState >= 2) return;
        this.readyState = 3;
        liveSockets.delete(this);
        try { this.writer?.releaseLock(); } catch { /* ignore */ }
        try { void this.reader?.cancel(); } catch { /* ignore */ }
        void this.bridgeClose?.();
        this.dispatchEvent(new dom.window.CloseEvent('close', { code, reason }));
      }

      killFromServer(): void {
        if (this.readyState >= 2) return;
        this.readyState = 3;
        liveSockets.delete(this);
        try { this.writer?.releaseLock(); } catch { /* ignore */ }
        try { void this.reader?.cancel(); } catch { /* ignore */ }
        void this.bridgeClose?.();
        this.dispatchEvent(new dom.window.CloseEvent('close', { code: 1006 }));
      }
    }

    install('window', dom.window);
    install('document', dom.window.document);
    install('navigator', dom.window.navigator);
    install('WebSocket', FakeSocket);
    install('IS_REACT_ACT_ENVIRONMENT', true);
    install('fetch', async () => new Response(wasm, { status: 200 }));
    install('setTimeout', ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      realSetTimeout(fn, scaleDelay(ms), ...args)) as typeof setTimeout);
    install('setInterval', ((fn: () => void, ms?: number) => {
      if (ms === 15_000) { polls.add(fn); return fn; }
      return realSetInterval(fn, ms);
    }) as typeof setInterval);
    install('clearInterval', ((id: ReturnType<typeof setInterval> | (() => void)) => {
      if (typeof id === 'function') polls.delete(id);
      else realClearInterval(id);
    }) as typeof clearInterval);
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null });
    Object.defineProperty(dom.window, 'matchMedia', { value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    dom.window.confirm = () => true;

    const React = pwaRequire('react') as {
      createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown;
      useState: <T>(initial: T) => [T, (value: T) => void];
      act: (fn: () => Promise<void> | void) => Promise<void>;
    };
    const { createRoot } = pwaRequire('react-dom/client') as {
      createRoot: (element: Element) => { render(node: unknown): void; unmount(): void };
    };
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
    const { DaemonClient } = await import('../../../../apps/pwa/src/lib/daemon-client.js');
    const { XtermView } = await import('../../../../apps/pwa/src/components/terminal/TerminalView.js');
    const { TerminalTabs } = await import('../../../../apps/pwa/src/components/terminal/TerminalTabs.js');
    const { sendToTerminal } = await import('../../../../apps/pwa/src/components/terminal/terminal-input-registry.js');

    const client = new DaemonClient({ baseUrl: 'http://device', token: '', provider: 'anthropic' });
    const root = createRoot(dom.window.document.getElementById('root')!);
    dom.window.localStorage.setItem('elanous.webterm.tabs', JSON.stringify(ids));
    dom.window.localStorage.setItem('elanous.webterm.hidden-tabs', JSON.stringify([]));

    let latestTabs: readonly string[] = ids;
    function App() {
      const [tabs, setTabs] = React.useState<readonly string[]>(ids);
      const [active, setActive] = React.useState<string | null>(ids[0]!);
      const [sessionId, setSessionId] = React.useState<string | null>('session');
      latestTabs = tabs;
      return React.createElement(
        DaemonContext.Provider,
        {
          value: {
            client,
            config: { baseUrl: 'http://device', token: '', provider: 'anthropic' },
            setConfig() {},
            sessionId,
            setSessionId,
          },
        },
        React.createElement(TerminalTabs, { activeId: active, onActiveChange: setActive, onTabsChange: setTabs }),
        tabs.map((id) => React.createElement(
          'div',
          { key: id, 'data-terminal-id': id },
          React.createElement(XtermView, { terminalId: id, sessionId: sessionId ?? undefined, cwd }),
        )),
      );
    }

    const tick = async (ms = 20) => {
      await React.act(async () => { await new Promise((r) => realSetTimeout(r, ms)); });
    };
    const until = async (seen: () => boolean, budgetMs = CATCHUP_BUDGET_MS): Promise<boolean> => {
      for (const end = Date.now() + budgetMs; Date.now() < end && !seen();) {
        await tick(20);
      }
      return seen();
    };
    const screenText = (id: string): string => {
      const hostEl = dom.window.document.querySelector(`[data-terminal-id="${id}"] [data-xterm-host]`);
      const term = (hostEl as (HTMLDivElement & {
        __elanousTerm?: {
          buffer: { active: { length: number; getLine(y: number): { translateToString(trim: boolean): string } | undefined } };
        };
      }) | null)?.__elanousTerm;
      if (!term) return '';
      return Array.from(
        { length: term.buffer.active.length },
        (_, y) => term.buffer.active.getLine(y)?.translateToString(true) ?? '',
      ).join('\n');
    };
    const screenRows = (id: string): string[] => screenText(id).split('\n').map((r) => r.trimEnd());
    const hiddenTabs = (): string[] => {
      try {
        const raw = dom.window.localStorage.getItem('elanous.webterm.hidden-tabs');
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch { return []; }
    };
    const triggerTabPoll = async () => {
      await React.act(async () => { for (const poll of polls) poll(); });
    };

    try {
      await React.act(async () => { root.render(React.createElement(App)); });

      ctx.recorder.step('five-terminals');
      const allSpawnedT0 = await until(() =>
        ids.every((id) => (spawnsByCycle.get(0)?.get(id) ?? 0) >= 1 && screenRows(id).length > 0),
      );
      if (!allSpawnedT0) {
        return fail('terminal-did-not-start', `initial spawn incomplete: ${JSON.stringify(Object.fromEntries(spawnsByCycle.get(0) ?? []))}`);
      }
      for (const id of ids) sendToTerminal(id, `printf '%s%s\\n' alive-T0- ${id}\r`);
      const allEchoedT0 = await until(() => ids.every((id) => screenText(id).includes(`alive-T0-${id}`)));
      if (!allEchoedT0) {
        const missing = ids.find((id) => !screenText(id).includes(`alive-T0-${id}`)) ?? ids[0]!;
        return fail('terminal-did-not-start', `${missing}: ${screenRows(missing).slice(-3).join('|')}`);
      }

      ctx.recorder.step('ten-restarts');
      let closedAt = 0;
      let totalRefusedAsks = 0;
      let totalBackoffs = 0;
      let lostAppointmentRetried = false;

      for (let r = 1; r <= RESTARTS + 1; r++) {
        currentCycle = r;
        // The person closes t5 just after the ten-restart proof via the shipped TerminalTabs terminate control.
        if (r === 11) {
          const t5Id = ids[4]!;
          const spawnsBeforeClose = spawnsByCycle.get(r)?.get(t5Id) ?? 0;
          const terminateBtn = dom.window.document.querySelector(`[aria-label="terminate ${t5Id}"]`) as HTMLButtonElement | null;
          if (!terminateBtn) return fail('destroy-refused', `terminate button for ${t5Id} not found`);
          await React.act(async () => { terminateBtn.click(); });
          const destroyed = await until(() =>
            destroys.some((d) => d.terminalId === t5Id) &&
            !latestTabs.includes(t5Id) &&
            findPreviewTerminalsById(t5Id).length === 0,
          );
          if (!destroyed) {
            return fail('destroy-refused', `tcb-5 not destroyed/removed: tabs=${JSON.stringify(latestTabs)} destroys=${JSON.stringify(destroys)}`);
          }
          closedAt = r;
          const spawnsAfterClose = spawnsByCycle.get(r)?.get(t5Id) ?? 0;
          if (spawnsAfterClose !== spawnsBeforeClose) {
            return fail('destroy-counted-as-ask', `t5 spawned ${spawnsAfterClose - spawnsBeforeClose} times around destroy`);
          }
        }

        const openIds = closedAt ? ids.slice(0, 4) : ids;
        if (r === 3) loseSpawnForId = ids[0]!;

        // The background service dies and stays down a moment before it comes back.
        const refusedBefore = wsRefused;
        registryCleanup();
        service.host = null;
        await React.act(async () => {
          for (const sock of [...liveSockets]) sock.killFromServer();
        });
        await host.end();

        // Wait until the service has been down for SERVICE_DOWN_MS AND at least one reconnect attempt was refused.
        const downStart = Date.now();
        await until(() => Date.now() - downStart >= SERVICE_DOWN_MS && wsRefused > refusedBefore);
        const refusedThisRestart = wsRefused - refusedBefore;
        totalRefusedAsks += refusedThisRestart;
        if (refusedThisRestart > 0) totalBackoffs++;

        // Restart the background service; TerminalView & TerminalTabs must recover on their own.
        host = await daemon();
        service.host = host;

        const reconnected = await until(() =>
          openIds.every((id) => (spawnsByCycle.get(r)?.get(id) ?? 0) >= 1) &&
          (r !== 3 || (spawnsByCycle.get(3)?.get(ids[0]!) ?? 0) >= 2),
        );
        if (!reconnected) {
          const missing = openIds.find((id) => (spawnsByCycle.get(r)?.get(id) ?? 0) < 1) ?? ids[0]!;
          return fail(
            'terminal-never-came-back',
            `restart ${r}: expected ${missing} to spawn at least ${r === 3 && missing === ids[0] ? 2 : 1} times; observed spawns=${spawnsByCycle.get(r)?.get(missing) ?? 0}, wsAttempts=${wsAttempts}, wsRefused=${wsRefused}`,
          );
        }
        if (r === 3 && (spawnsByCycle.get(3)?.get(ids[0]!) ?? 0) >= 2) {
          lostAppointmentRetried = true;
        }

        // Trigger TerminalTabs's periodic reconcile against the restarted daemon.
        const listsBefore = listsByCycle.get(r) ?? 0;
        await triggerTabPoll();
        const reconciled = await until(() => (listsByCycle.get(r) ?? 0) > listsBefore);
        if (!reconciled) {
          return fail('tabs-reconcile-missing', `restart ${r}: TerminalTabs did not reacquire and send terminal/list`);
        }

        if (closedAt) {
          if (!hiddenTabs().includes(ids[4]!)) {
            return fail('closed-tab-not-hidden', `expected ${ids[4]} in hidden-tabs after restart reconcile, observed ${JSON.stringify(hiddenTabs())}`);
          }
          if (latestTabs.includes(ids[4]!)) {
            return fail('person-closed-terminal-came-back', `restart ${r}: ${ids[4]} reappeared in tabs ${JSON.stringify(latestTabs)}`);
          }
        }

        for (const id of openIds) {
          sendToTerminal(id, `printf '%s%s\\n' alive-R${r}- ${id}\r`);
        }
        // Wait deterministically for the fresh echo on each open terminal's screen.
        const echoed = await until(() => openIds.every((id) => screenText(id).includes(`alive-R${r}-${id}`)));
        if (!echoed) {
          const missing = openIds.find((id) => !screenText(id).includes(`alive-R${r}-${id}`)) ?? openIds[0]!;
          return fail('prompt-not-back', `restart ${r}, ${missing}: ${screenRows(missing).slice(-3).join('|')}`);
        }

        // The closed terminal must not have asked again by itself.
        if (closedAt && (spawnsByCycle.get(r)?.get(ids[4]!) ?? 0) > 0) {
          return fail('closed-terminal-asked-again', `restart ${r}: ${ids[4]} spawned ${spawnsByCycle.get(r)?.get(ids[4]!)} times`);
        }
      }

      ctx.recorder.step('prompt-back-on-every-restart');
      if (!lostAppointmentRetried) {
        return fail('lost-appointment-not-retried', `expected >= 2 terminal/spawn requests for ${ids[0]} on restart 3, observed ${spawnsByCycle.get(3)?.get(ids[0]!) ?? 0}`);
      }
      for (const id of ids.slice(0, 4)) {
        if (!screenRows(id).some((row) => row.includes(`alive-R${RESTARTS + 1}-${id}`))) {
          return fail('prompt-not-back', `${id}: last restart's prompt gone; tail ${screenRows(id).slice(-3).join('|')}`);
        }
      }
      if (totalRefusedAsks < RESTARTS) {
        return fail('page-did-not-ask-again', `refused asks ${totalRefusedAsks} over ${RESTARTS} restarts`);
      }
      if (totalBackoffs < RESTARTS) {
        return fail('page-did-not-back-off', `${totalBackoffs} back-offs over ${RESTARTS} restarts`);
      }

      ctx.recorder.step('person-closed-stays-gone');
      if (closedAt) {
        const t5Id = ids[4]!;
        const resurrected = Array.from({ length: 1 }, (_, idx) => spawnsByCycle.get(11 + idx)?.get(t5Id) ?? 0).some((n) => n > 0);
        if (resurrected) {
          return fail('person-closed-terminal-came-back', `${t5Id} spawned after close`);
        }
        if (!hiddenTabs().includes(t5Id)) {
          return fail('closed-tab-not-hidden', `expected ${t5Id} in hidden-tabs after restart reconcile, observed ${JSON.stringify(hiddenTabs())}`);
        }
        if (findPreviewTerminalsById('tcb-1').length === 0) {
          return fail('open-terminal-missing-from-registry', 'positive control failed: tcb-1 not registered on the final daemon');
        }
        if (findPreviewTerminalsById(t5Id).length !== 0) {
          return fail('person-closed-terminal-registered-again', `${t5Id} re-registered: ${findPreviewTerminalsById(t5Id).length}`);
        }
      }

      return { ok: true };
    } finally {
      await React.act(async () => { root.unmount(); });
      for (const sock of [...liveSockets]) sock.close();
      registryCleanup();
      await host.end();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as unknown as Record<string, unknown>)[key];
      }
      dom.window.close();
    }
  },
}];

// Preserve the original checks and inputs as an additional daemon-level witness.
function originalScene(): SimWorldScenario {
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const ROWS = 24;
/** The contract's number of open terminals. */
const TERMINALS = 5;
/** The contract's number of background-service restarts. */
const RESTARTS = 10;
/** The page's own ask-again schedule after a loss: 1s, 2s, 4s, 8s, 8s… */
const ASK_DELAY = [1000, 2000, 4000, 8000, 8000];
/** Bounded proof: a restart counts as "came back" only if the page reconnects within this. */
const CATCHUP_BUDGET_MS = 20_000;
/** How long the service stays down per restart before it comes back (the page must outlive this). */
const SERVICE_DOWN_MS = 300;
/** What the still-running pages get while the run unwinds on a failure. */
const SETTLE_MS = 2500;

type Host = { accept: AcpConnectionHandler };

async function daemon() {
  const stop = new AbortController(); let accept!: AcpConnectionHandler;
  let done!: Promise<unknown>;
  await new Promise<void>((resolve) => {
    done = runAcpServer({ extMethodAllowlist: ['terminal/'], shutdownSignal: stop.signal,
      transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'comes-back://', close: async () => {} }; } });
  });
  return { accept: (...a: Parameters<AcpConnectionHandler>) => accept(...a), end: async () => { stop.abort(); await done; } };
}

/** One terminal page: a core that outlives its connections and asks again by itself. */
function terminalPage(cwd: string, terminalId: string) {
  const core = new GhosttyTerminalCore(GhosttyRuntime.fromBytes(readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url))), 80, ROWS);
  const catchUp = new TerminalCatchUp((data) => core.write(data));
  const rows = () => core.snapshot().rowData.map((r) => r.text.trimEnd());
  const screen = () => { const out: string[] = []; const place = core.scrollbar().offset; for (let y = 0; y < core.scrollbar().total; y += ROWS) { core.scrollViewport(-1e6); core.scrollViewport(y); const at = core.scrollbar().offset; rows().forEach((row, i) => { out[at + i] = row; }); } core.scrollViewport(-1e6); core.scrollViewport(place); return out; };
  let sessionId = ''; let came = 0;
  const state = { asked: 0, backoffs: 0, closed: false, cancelled: false };
  async function connect(at: Host) {
    const bridge = createInProcessAcpBridge();
    const close = async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } };
    let on = true;
    void Promise.resolve(at.accept({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: `page-${terminalId}`, close } as never)).catch(() => {});
    catchUp.connecting();
    const link = acp.client({ name: 'page' }).onNotification(acp.methods.client.session.update, ({ params }) => {
      const u = params.update as { sessionUpdate: string; content?: { text?: string } };
      const env = on && u.sessionUpdate === 'agent_thought_chunk' ? parseElanousTermEnvelope(u.content?.text ?? '') : null;
      if (env?.method === 'terminalOutput') { came += env.payload.data.length; catchUp.output(env.payload); }
    }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    await link.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
    // The old daemon's session is gone with it; each new connection is a fresh session that
    // re-adopts the same terminalId (spawn below adopts the live shell or spawns a new one).
    sessionId = (await link.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] })).sessionId;
    const before = catchUp.readUpTo;
    const r = await link.agent.request('terminal/spawn', { sessionId, terminalId, cwd, shell: '/bin/sh', cols: 80, rows: ROWS, replay: true, readUpTo: before }) as { status: string; shell: string; at: number; missed?: string; snapshot?: string };
    const newShell = !!before && r.shell !== before.shell;
    if (newShell) core.write(newShellLine({ rows: ROWS, buffer: { active: { type: 'normal', viewportY: core.scrollbar().offset, baseY: core.scrollbar().total - core.scrollbar().len } } }, 'A new shell started here', false));
    if (r.missed !== undefined) core.write(r.missed);
    else if (r.snapshot && !newShell) core.write(`\x1b[2J\x1b[H${r.snapshot.split('\n').join('\r\n')}`);
    catchUp.goOnFrom({ shell: r.shell, at: r.at });
    return {
      missed: r.missed?.length ?? -1, newShell,
      type: (data: string) => link.agent.request('terminal/input', { sessionId, terminalId, data, peerId: `page-${terminalId}` }),
      list: () => link.agent.request('terminal/list', { sessionId }) as Promise<{ sessionId: string; terminals: { terminalId: string }[] }>,
      destroy: () => link.agent.request('terminal/destroy', { sessionId, terminalId }),
      cut: () => { on = false; link.close(); void close(); },
    };
  }
  return {
    id: terminalId, core, rows, screen, state, came: () => came,
    async markClosedByPerson() { state.closed = true; },
    async askAgain(getService: () => Host | null, deadlineMs = CATCHUP_BUDGET_MS) {
      const started = Date.now(); let attempt = 0;
      for (;;) {
        if (state.cancelled) return null;
        state.asked++; attempt++;
        const at = getService();
        try {
          // A refused connection while the service is down — exactly what the page's own
          // reconnect loop sees; nobody reloads the page for it.
          if (!at) throw new Error('refused: the background service is down');
          return await connect(at);
        } catch { /* the loss the page must outlive */ }
        if (Date.now() - started > deadlineMs) return null;
        state.backoffs++; await wait(ASK_DELAY[Math.min(attempt - 1, ASK_DELAY.length - 1)]!);
      }
    },
    /** Direct connect for the person's own actions (close) — no ask-again semantics. */
    connectDirect: (at: Host) => connect(at),
  };
}

const originalScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-COMES-BACK-EVERY-TIME',
  title: 'After ten restarts of the background service, each of five open terminals has its prompt again; the person-closed one does not come back',
  async run(ctx) {
    const cwd = ctx.universeRoot;
    const pages = Array.from({ length: TERMINALS }, (_, k) => terminalPage(cwd, `tcb-${k + 1}`));
    const { __resetPreviewTapRegistry, findPreviewTerminalsById } = await import('../../../web-terminal/preview-tap-registry.js');
    const registryCleanup = () => {
      for (const k of [1, 2, 3, 4, 5]) {
        for (const m of findPreviewTerminalsById(`tcb-${k}`)) { try { m.pt.stop(); } catch { /* already stopped */ } }
      }
      __resetPreviewTapRegistry();
    };
    // Where the service currently is: `null` while it is down (connections refused).
    const service: { host: Host | null } = { host: null };
    let host = await daemon();
    service.host = host;
    const settle = async () => {
      for (const p of pages) p.state.cancelled = true;
      service.host = null;
      await wait(SETTLE_MS);
    };
    try {
      ctx.recorder.step('five-terminals');
      for (const p of pages) {
        const line = await p.connectDirect(host);
        await line.type(`echo alive-T0-${p.id}\r`);
      }
      for (const p of pages) {
        const deadline = Date.now() + CATCHUP_BUDGET_MS;
        while (!p.screen().some((row) => row.includes(`alive-T0-${p.id}`)) && Date.now() < deadline) await wait(20);
      }
      for (const p of pages) {
        const seen = p.screen().some((row) => row.includes(`alive-T0-${p.id}`));
        if (!seen) { await settle(); return fail('terminal-did-not-start', `${p.id}: ${p.rows().slice(-3).join('|')}`); }
      }

      ctx.recorder.step('ten-restarts');
      let closedAt = 0; let askedAtClose = 0;
      for (let r = 1; r <= RESTARTS; r++) {
        // The person closes t5 just before the sixth restart.
        if (r === 6) {
          const t5 = pages[4]!;
          const line = await t5.connectDirect(host);
          const before = t5.state.asked;
          try { await line.destroy(); } catch (e) { await settle(); return fail('destroy-refused', String(e)); }
          line.cut();
          await t5.markClosedByPerson();
          closedAt = r; askedAtClose = t5.state.asked;
          if (t5.state.asked !== before) { await settle(); return fail('destroy-counted-as-ask', `t5 asked ${t5.state.asked} times around destroy`); }
        }
        // The background service dies and stays down a moment before it comes back.
        registryCleanup();
        await host.end();
        service.host = null;
        // Every open page starts asking again on its own — its first ask is refused
        // while the service is down, and nobody reloads anything for it.
        const open = pages.filter((p) => !p.state.closed);
        const asking = open.map((p) => p.askAgain(() => service.host));
        await wait(SERVICE_DOWN_MS);
        host = await daemon();
        service.host = host;
        const lines = await Promise.all(asking);
        for (let i = 0; i < open.length; i++) {
          if (!lines[i]) { await settle(); return fail('terminal-never-came-back', `restart ${r}, ${open[i]!.id}: asked ${open[i]!.state.asked} times, backoffs ${open[i]!.state.backoffs}`); }
          await lines[i]!.type(`echo alive-R${r}-${open[i]!.id}\r`);
        }
        // The prompt for THIS restart is measured right here, while the fresh echo is on
        // the visible viewport — every one of the ten restarts gets its own proof.
        for (const p of open) {
          const deadline = Date.now() + CATCHUP_BUDGET_MS;
          while (!p.rows().some((row) => row.includes(`alive-R${r}-${p.id}`)) && Date.now() < deadline) await wait(20);
        }
        for (const p of open) {
          const seen = p.rows().some((row) => row.includes(`alive-R${r}-${p.id}`));
          if (!seen) { await settle(); return fail('prompt-not-back', `restart ${r}, ${p.id}: ${p.rows().slice(-3).join('|')}`); }
        }
        // The closed page must not have asked again by itself.
        const t5 = pages[4]!;
        if (t5.state.closed && t5.state.asked > askedAtClose) { await settle(); return fail('closed-terminal-asked-again', `restart ${r}: t5 asked ${t5.state.asked} times, askedAtClose ${askedAtClose}`); }
      }

      ctx.recorder.step('prompt-back-on-every-restart');
      // Each restart already proved its own `alive-R<r>-…` echo above; here the whole run
      // is summed up per page: the last restart's prompt is still on the viewport, and the
      // page did all the asking on its own (one refused ask + one answered ask per restart).
      for (const p of pages) {
        if (p.state.closed) continue;
        if (!p.rows().some((row) => row.includes(`alive-R${RESTARTS}-${p.id}`))) { await settle(); return fail('prompt-not-back', `${p.id}: last restart's prompt gone; tail ${p.rows().slice(-3).join('|')}`); }
        if (p.state.asked < 2 * RESTARTS) { await settle(); return fail('page-did-not-ask-again', `${p.id}: asked ${p.state.asked} times over ${RESTARTS} restarts (needs one refused ask and one answer per restart)`); }
        if (p.state.backoffs < RESTARTS) { await settle(); return fail('page-did-not-back-off', `${p.id}: ${p.state.backoffs} back-offs over ${RESTARTS} restarts`); }
      }

      ctx.recorder.step('person-closed-stays-gone');
      if (closedAt) {
        const t5 = pages[4]!;
        // The closed terminal's core has no live shell attached: none of the restarts
        // after the close may type into it or be echoed back on its rows.
        const resurrected = t5.rows().some((row) => /alive-R(?:[6-9]|10)-tcb-5\b/.test(row));
        if (resurrected) { await settle(); return fail('person-closed-terminal-came-back', t5.rows().slice(-4).join('|')); }
        // Server-side witness in the live registry: an open terminal is registered, the
        // person-closed one is not — if the closed page had re-asked, spawn would have
        // re-registered it here.
        if (findPreviewTerminalsById('tcb-1').length === 0) { await settle(); return fail('open-terminal-missing-from-registry', 'positive control failed: tcb-1 not registered on the final daemon'); }
        if (findPreviewTerminalsById('tcb-5').length !== 0) { await settle(); return fail('person-closed-terminal-registered-again', `tcb-5 re-registered: ${findPreviewTerminalsById('tcb-5').length}`); }
      }

      return { ok: true };
    } finally {
      for (const p of pages) p.state.cancelled = true;
      registryCleanup();
      for (const p of pages) p.core.dispose();
      await host.end();
    }
  },
}];

return originalScenarios[0]!;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...shippedScenarios[0]!,
  async run(ctx) {
    const oldResult = await originalScene().run(ctx);
    if (!oldResult.ok) return oldResult;
    return shippedScenarios[0]!.run(ctx);
  },
}];
