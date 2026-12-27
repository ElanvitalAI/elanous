import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { createTerminalInputSender } from '../../../../apps/pwa/src/components/terminal/terminal-input-sender';
import type { SimWorldScenario } from '../types.js';
import { connect as dial, createServer, type AddressInfo } from 'node:net';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client';
import { createWsBridge } from '../../../boot/ws-bridge.js';
import type { PreviewTerminal } from '../../../preview/terminal.js';
import { __resetPreviewTapRegistry } from '../../../web-terminal/preview-tap-registry.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';

function createRemoteShell() {
  let received = '';
  const shell = {
    isAlive: true,
    pid: 1,
    cols: 80,
    rows: 24,
    start() {},
    stop() {},
    render: () => '',
    resize() {},
    addRawOutputTap: () => () => {},
    write(data: string) {
      received += data;
    },
  };
  return { shell: shell as unknown as PreviewTerminal, received: () => received };
}

// Mount the shipped own-terminal view against an in-memory browser and the real
// local ACP bridge. Only the browser device and one lost acknowledgement are fake.
async function checkShippedTyping(port: number, universeRoot: string, remoteShells: ReturnType<typeof createRemoteShell>[], injectFailure = false) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  const globals = ['window', 'document', 'navigator', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT', 'fetch'] as const;
  const previous = new Map(globals.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const originalFetch = globalThis.fetch;
  let root: { render(element: unknown): void; unmount(): void } | undefined;
  let act: ((callback: () => void | Promise<void>) => Promise<void>) | undefined;
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: (fn: () => void) => setTimeout(fn, 16) });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) });
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/app/libghostty/ghostty-vt.wasm') return Promise.reject(new Error('offline synthetic display'));
      return originalFetch(input, init);
    } });
    // jsdom has no canvas renderer; keyboard input itself remains the shipped implementation.
    dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as typeof dom.window.HTMLCanvasElement.prototype.getContext;
    const require = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
    const React = require('react') as {
      act(callback: () => void | Promise<void>): Promise<void>;
      createElement(...args: unknown[]): unknown;
    };
    act = React.act;
    const { createRoot } = require('react-dom/client') as {
      createRoot(element: Element): { render(element: unknown): void; unmount(): void };
    };
    const { TerminalView } = await import('../../../../apps/pwa/src/components/terminal/TerminalView');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
    for (const loseAck of [false, true]) {
      const client = new DaemonClient({ baseUrl: `http://127.0.0.1:${port}`, token: '', provider: 'test' } as never);
      let inputCount = 0;
      let completed = 0;
      let done!: () => void;
      const settled = new Promise<void>(resolve => { done = resolve; });
      const wrapper = {
        connectAcp: (options: Parameters<DaemonClient['connectAcp']>[0]) => {
          const connection = client.connectAcp(options);
          const send = connection.send.bind(connection);
          connection.send = async (method, params, options) => {
            if (method !== 'terminal/input') return send(method, params, options);
            const index = inputCount++;
            try {
              const response = await send(method, params, options);
              if (loseAck && index === 29) throw new Error('synthetic lost acknowledgement');
              return response;
            } finally {
              if (++completed === 60) done();
            }
          };
          return connection;
        },
      };
      const shellIndex = remoteShells.length;
      root = createRoot(dom.window.document.getElementById('root')!);
      await React.act(async () => {
        root!.render(React.createElement(DaemonContext.Provider, {
          value: { client: wrapper as unknown as DaemonClient, config: { baseUrl: `http://127.0.0.1:${port}` } as never, setSessionId: () => {}, setConfig: () => {}, sessionId: '' },
        }, React.createElement(TerminalView, { mode: 'own', sessionId: '', terminalId: loseAck ? 'shipped-failed' : 'shipped-typed', cwd: universeRoot })));
      });
      if (injectFailure) throw new Error('synthetic shipped-entry assertion failure');
      // A new shell opens its input gate after the shipped two-second cap.
      await Bun.sleep(2200);
      assert.equal(remoteShells.length, shellIndex + 1, 'shipped view must spawn the remote terminal');
      const input = dom.window.document.querySelector('textarea[aria-label="Terminal input"]') as HTMLTextAreaElement | null;
      assert.ok(input, 'shipped terminal input must exist');
      const started = performance.now();
      await React.act(async () => {
        for (const key of 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefgh') {
          input.value += key;
          input.dispatchEvent(new dom.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: key }));
        }
      });
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const timedOut = new Promise<false>(resolve => { timeout = setTimeout(() => resolve(false), 1000); });
        assert.equal(await Promise.race([settled.then(() => true), timedOut]), true, 'shipped typing must settle all 60 sends within one second at 100ms RTT');
      } finally { clearTimeout(timeout); }
      assert.ok(performance.now() - started < 1000, 'shipped typing must finish within one second');
      assert.equal(remoteShells[shellIndex]!.received(), 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefgh', 'shipped typing must reach the remote terminal once and in order even after a lost acknowledgement');
      assert.equal(inputCount, 60, 'shipped typing must not retry or duplicate a failed send');
      await React.act(async () => { root!.unmount(); });
      root = undefined;
    }
  } finally {
    try {
      if (root && act) await act(async () => { root?.unmount(); });
    } finally {
      dom.window.close();
      for (const name of globals) {
        const descriptor = previous.get(name);
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  }
}

interface ProofPack {
  readonly proof: {
    readonly keyCount: number;
    readonly roundTripMs: number;
    readonly maxElapsedMs: number;
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-KEYS-PIPELINED',
  title: 'Sixty typed keys arrive in order within one second at 100ms RTT',
  async run(ctx) {
    const pack = parse(readFileSync(
      new URL('../../worlds/packs/nexus/TERMINAL-KEYS-PIPELINED.yaml', import.meta.url), 'utf8',
    )) as ProofPack;
    const { keyCount, roundTripMs, maxElapsedMs } = pack.proof;
    assert.equal(keyCount, 60);
    assert.equal(roundTripMs, 100);
    assert.equal(maxElapsedMs, 1000);

    const typed = Array.from({ length: keyCount }, (_, index) => String.fromCharCode(97 + (index % 26)));
    const accepted: string[] = [];
    let completed = 0;
    let finish!: () => void;
    const allResponses = new Promise<void>(resolve => { finish = resolve; });
    const sender = createTerminalInputSender({
      send: async (_method, params) => {
        accepted.push(params.data);
        await Bun.sleep(roundTripMs);
        completed += 1;
        if (completed === keyCount) finish();
      },
      ready: Promise.resolve('session'),
      getSessionId: () => 'session',
      terminalId: 'terminal',
      getPeerId: () => 'peer',
      log: () => {},
    });

    try {
      await Bun.sleep(0);
      const startedAt = performance.now();
      for (const key of typed) sender.push(key);
      const timeout = Bun.sleep(maxElapsedMs).then(() => false);
      const completedInTime = await Promise.race([allResponses.then(() => true), timeout]);
      const elapsedMs = performance.now() - startedAt;
      ctx.recorder.event('terminal.keys.pipelined', {
        typed: typed.length,
        accepted: accepted.length,
        completed,
        elapsedMs: Math.round(elapsedMs),
        roundTripMs,
      });
      assert.equal(completed, 60, 'the 100ms line must return all 60 key responses within one second');
      assert.equal(completedInTime, true, `all ${keyCount} responses must settle within ${maxElapsedMs}ms`);
      assert.deepEqual(accepted, typed, 'the receiver must observe every typed key in order');
      assert.equal(completed, keyCount, 'every typed key must receive a response');
      assert.ok(elapsedMs <= maxElapsedMs, `elapsed ${elapsedMs}ms exceeded ${maxElapsedMs}ms`);

      const remoteShells: ReturnType<typeof createRemoteShell>[] = [];
      const stopServer = new AbortController();
      let acceptPeer!: AcpConnectionHandler;
      let acpServerDone: Promise<void> | null = null;
      let httpServer: ReturnType<typeof Bun.serve> | null = null;
      let rttProxy: ReturnType<typeof createServer> | null = null;
      let page: ReturnType<DaemonClient['connectAcp']> | null = null;
      let remoteSender: ReturnType<typeof createTerminalInputSender> | null = null;
      let failSender: ReturnType<typeof createTerminalInputSender> | null = null;
      let disposeSender: ReturnType<typeof createTerminalInputSender> | null = null;
      let ambiguousSender: ReturnType<typeof createTerminalInputSender> | null = null;

      try {
        await new Promise<void>((resolve) => {
          acpServerDone = runAcpServer({
            shutdownSignal: stopServer.signal,
            extMethodAllowlist: ['terminal/'],
            createWebTerminal: () => {
              const remote = createRemoteShell();
              remoteShells.push(remote);
              return remote.shell;
            },
            transportFactory: async (onPeer) => {
              acceptPeer = onPeer;
              resolve();
              return { kind: 'in-process', address: 'keys-ws://', close: async () => {} };
            },
          });
        });

        const bridge = createWsBridge({ acpOnConnection: acceptPeer, hostname: '127.0.0.1', port: 0, trace: () => {} });
        httpServer = Bun.serve({
          port: 0,
          hostname: '127.0.0.1',
          fetch: (req, srv) => bridge.tryUpgrade(req, srv as never) ?? new Response(''),
          websocket: bridge.websocket as never,
        });

        const oneWayMs = roundTripMs / 2;
        const delayPipe = (from: NodeJS.ReadableStream, to: NodeJS.WritableStream & { writableEnded?: boolean }) => {
          from.on('data', (chunk) => {
            setTimeout(() => {
              if (!to.writableEnded) {
                try { to.write(chunk); } catch { /* socket closed during teardown */ }
              }
            }, oneWayMs);
          });
        };
        rttProxy = createServer((down) => {
          const up = dial(httpServer!.port!, '127.0.0.1');
          delayPipe(up, down);
          delayPipe(down, up);
          for (const end of [up, down]) end.on('error', () => {});
          down.on('close', () => up.destroy());
        });
        await new Promise<void>((resolve) => { rttProxy!.listen(0, '127.0.0.1', resolve); });
        const { port } = rttProxy.address() as AddressInfo;

        page = new DaemonClient({ baseUrl: `http://127.0.0.1:${port}`, token: '', provider: 'test' } as never).connectAcp({});
        const sessionId = await page.ready;

        // C1 + U1: Receiver-observed remote-terminal run at 100ms RTT
        await page.send('terminal/spawn', { sessionId, terminalId: 'remote-pipelined', cwd: ctx.universeRoot, shell: '/bin/sh' });
        const remoteLost: number[] = [];
        remoteSender = createTerminalInputSender({
          send: (method, params) => page!.send(method, params),
          ready: page.ready,
          getSessionId: () => sessionId,
          terminalId: 'remote-pipelined',
          getPeerId: () => 'remote-peer',
          log: (_event, details) => { remoteLost.push(details.dropped); },
        });
        await Bun.sleep(0);

        const expectedLine = typed.join('');
        const remoteStartedAt = performance.now();
        for (const key of typed) remoteSender.push(key);
        while (remoteShells[0]!.received().length < expectedLine.length && performance.now() - remoteStartedAt <= maxElapsedMs) {
          await Bun.sleep(5);
        }
        const remoteElapsedMs = performance.now() - remoteStartedAt;
        ctx.recorder.event('terminal.keys.remote_pipelined', {
          typed: typed.length,
          received: remoteShells[0]!.received().length,
          elapsedMs: Math.round(remoteElapsedMs),
          roundTripMs,
        });
        assert.equal(remoteShells[0]!.received(), 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefgh', 'remote terminal receives the literal 60-key line once in order');
        assert.equal(
          remoteShells[0]!.received(),
          expectedLine,
          `remote terminal must receive all ${keyCount} keys in order; got ${remoteShells[0]!.received().length} chars`,
        );
        assert.ok(
          remoteElapsedMs <= maxElapsedMs,
          `remote terminal delivery took ${Math.round(remoteElapsedMs)}ms, exceeding ${maxElapsedMs}ms at ${roundTripMs}ms RTT`,
        );
        assert.deepEqual(remoteLost, [], 'no keys should be reported lost on healthy 100ms RTT run');

        // E1: Middle send failure — no duplicates or reordering, and failure is reported without waiting for in-flight keys
        await page.send('terminal/spawn', { sessionId, terminalId: 'remote-middle-fail', cwd: ctx.universeRoot, shell: '/bin/sh' });
        const failIndex = 29;
        let sendCallIndex = 0;
        const middleLost: { reason: string; dropped: number }[] = [];
        let middleCompleted = 0;
        let middleResolve!: () => void;
        const middleSettled = new Promise<void>((resolve) => { middleResolve = resolve; });
        failSender = createTerminalInputSender({
          send: async (method, params) => {
            const idx = sendCallIndex++;
            if (idx === failIndex) {
              throw new Error('simulated-middle-send-failure');
            }
            try {
              return await page!.send(method, params);
            } finally {
              middleCompleted += 1;
              if (middleCompleted === keyCount - 1) middleResolve();
            }
          },
          ready: page.ready,
          getSessionId: () => sessionId,
          terminalId: 'remote-middle-fail',
          getPeerId: () => 'remote-peer',
          log: (_event, details) => { middleLost.push(details); },
        });
        await Bun.sleep(0);

        for (const key of typed) failSender.push(key);
        // At 25ms, the 59 succeeding keys are still in flight (100ms RTT); reportLost must already have fired.
        await Bun.sleep(25);
        assert.equal(
          middleLost.length,
          1,
          `middle send failure must be reported immediately via reportLost while other keys are still in flight (observed ${middleLost.length} reports at 25ms)`,
        );
        assert.equal(
          middleLost[0]?.dropped,
          1,
          `expected 1 dropped byte reported for failed middle key, observed ${middleLost[0]?.dropped}`,
        );

        const middleInTime = await Promise.race([middleSettled.then(() => true), Bun.sleep(maxElapsedMs).then(() => false)]);
        assert.equal(middleInTime, true, 'remaining 59 keys after middle failure must settle within 1000ms');
        assert.equal(remoteShells[1]!.received(), 'abcdefghijklmnopqrstuvwxyzabcefghijklmnopqrstuvwxyzabcdefgh', 'remote terminal receives the literal 59-key line with only the failed d omitted');
        const expectedAfterMiddleFail = typed.filter((_, idx) => idx !== failIndex).join('');
        assert.equal(
          remoteShells[1]!.received(),
          expectedAfterMiddleFail,
          'remote terminal must receive the 59 non-failed keys once each and in strict order',
        );

        // E1 dispose flush: a failed send queued right before dispose() must still be reported
        const disposeLost: { reason: string; dropped: number }[] = [];
        disposeSender = createTerminalInputSender({
          send: async () => { throw new Error('simulated-dispose-failure'); },
          ready: Promise.resolve(sessionId),
          getSessionId: () => sessionId,
          terminalId: 'remote-middle-fail',
          getPeerId: () => 'remote-peer',
          log: (_event, details) => { disposeLost.push(details); },
        });
        await Bun.sleep(0);
        disposeSender.push('z');
        await Promise.resolve();
        disposeSender.dispose();
        assert.equal(
          disposeLost.length,
          1,
          `dispose() must flush reportLost() for failed key before marking disposed (observed ${disposeLost.length})`,
        );

        // Negative control: sequential (non-pipelined) sends at 100ms RTT cannot deliver 60 keys within 1000ms
        await page.send('terminal/spawn', { sessionId, terminalId: 'remote-sequential', cwd: ctx.universeRoot, shell: '/bin/sh' });
        let stopSeq = false;
        const seqDone = (async () => {
          for (const key of typed) {
            if (stopSeq) return false;
            await page!.send('terminal/input', { sessionId, terminalId: 'remote-sequential', data: key, peerId: 'remote-peer' });
          }
          return true;
        })();
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
        process.on('unhandledRejection', onUnhandled);
        let seqCompletedInTime: boolean;
        try {
          seqCompletedInTime = await Promise.race([seqDone, Bun.sleep(maxElapsedMs).then(() => { stopSeq = true; return false; })]);
        } finally {
          stopSeq = true;
          const [result] = await Promise.allSettled([seqDone]);
          process.removeListener('unhandledRejection', onUnhandled);
          assert.equal(result!.status, 'fulfilled', 'sequential negative control must settle before page teardown');
          assert.deepEqual(unhandled, [], 'sequential negative control must not cause unhandled rejections');
        }
        ctx.recorder.event('terminal.keys.negative_control_sequential', {
          completedInTime: seqCompletedInTime,
          arrived: remoteShells[2]!.received().length,
          expected: keyCount,
        });
        assert.equal(seqCompletedInTime, false, 'negative control: non-pipelined sequential sends at 100ms RTT must not finish within 1000ms');
        assert.ok(
          remoteShells[2]!.received().length < keyCount,
          `negative control: expected fewer than ${keyCount} keys in 1000ms when sequential, got ${remoteShells[2]!.received().length}`,
        );
        // A lost acknowledgement is ambiguous: the remote side already accepted this key.
        await page.send('terminal/spawn', { sessionId, terminalId: 'remote-lost-ack', cwd: ctx.universeRoot, shell: '/bin/sh' });
        let ambiguousIndex = 0;
        let ambiguousCompleted = 0;
        let settleAmbiguous!: () => void;
        const ambiguousSettled = new Promise<void>(resolve => { settleAmbiguous = resolve; });
        const ambiguousLost: number[] = [];
        ambiguousSender = createTerminalInputSender({
          send: async (method, params) => {
            const index = ambiguousIndex++;
            try {
              const result = await page!.send(method, params);
              if (index === 29) throw new Error('simulated-lost-acknowledgement');
              return result;
            } finally {
              if (++ambiguousCompleted === 60) settleAmbiguous();
            }
          },
          ready: page.ready,
          getSessionId: () => sessionId,
          terminalId: 'remote-lost-ack',
          getPeerId: () => 'remote-peer',
          log: (_event, details) => { ambiguousLost.push(details.dropped); },
        });
        await Bun.sleep(0);
        for (const key of typed) ambiguousSender.push(key);
        let ambiguousTimeout: ReturnType<typeof setTimeout> | undefined;
        try {
          const timedOut = new Promise<false>(resolve => { ambiguousTimeout = setTimeout(() => resolve(false), 1000); });
          assert.equal(await Promise.race([ambiguousSettled.then(() => true), timedOut]), true, 'all 60 ambiguous-ack sends settle within one second');
        } finally {
          clearTimeout(ambiguousTimeout);
        }
        await Bun.sleep(20);
        assert.equal(remoteShells[3]!.received(), 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefgh', 'lost acknowledgement must not duplicate or reorder the already delivered key');
        assert.deepEqual(ambiguousLost, [1], 'the lost acknowledgement must be reported once');

        // A single batch has no preceding key response to wait for: the contract
        // is delivery and timing, not a requirement for one request per key.
        const batchShell = remoteShells.length;
        await page.send('terminal/spawn', { sessionId, terminalId: 'remote-batch', cwd: ctx.universeRoot, shell: '/bin/sh' });
        const batchStarted = performance.now();
        await page.send('terminal/input', { sessionId, terminalId: 'remote-batch', data: 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefgh', peerId: 'remote-peer' });
        const batchElapsed = performance.now() - batchStarted;
        assert.equal(remoteShells[batchShell]!.received(), 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefgh', 'a single sequential batch delivers all 60 keys exactly once and in order');
        assert.ok(batchElapsed < 1000, 'a single sequential batch completes within one second at 100ms RTT');
        ctx.recorder.event('terminal.keys.single_batch', { requests: 1, elapsedMs: Math.round(batchElapsed), received: remoteShells[batchShell]!.received().length });
        const windowBeforeFailure = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const fetchBeforeFailure = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
        await assert.rejects(checkShippedTyping(port, ctx.universeRoot, remoteShells, true), /synthetic shipped-entry assertion failure/);
        assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'window'), windowBeforeFailure, 'failed shipped typing restores window');
        assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'fetch'), fetchBeforeFailure, 'failed shipped typing restores fetch');
        await checkShippedTyping(port, ctx.universeRoot, remoteShells);
      } finally {
        try { ambiguousSender?.dispose(); } catch { /* ignore */ }
        try { disposeSender?.dispose(); } catch { /* ignore */ }
        try { failSender?.dispose(); } catch { /* ignore */ }
        try { remoteSender?.dispose(); } catch { /* ignore */ }
        try { page?.close(); } catch { /* ignore */ }
        try { rttProxy?.close(); } catch { /* ignore */ }
        try { await httpServer?.stop(true); } catch { /* ignore */ }
        stopServer.abort();
        try { await acpServerDone; } catch { /* ignore */ }
        __resetPreviewTapRegistry();
      }
      return { ok: true };
    } finally {
      sender.dispose();
    }
  },
}];
