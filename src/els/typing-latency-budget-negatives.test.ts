import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLineDecoder } from './wire.js';
import {
  evaluateTypingBudgetViolations,
  measureTyping,
  startPollers,
  targetCredential,
  type PollerStats,
  type TypingResult,
} from '../../scripts/els-typing-latency.js';

interface WireFixture {
  readonly socketPath: string;
  readonly credential: string;
  setLsPanes(count: number): void;
  close(): Promise<void>;
}

/** Real Unix-socket els wire fixture (zero PTYs) speaking auth/attach/input/frame/ls for deterministic negative controls. */
async function startWireFixture(initialLsPanes = 2): Promise<WireFixture> {
  const dir = mkdtempSync(join(tmpdir().length > 40 ? '/tmp' : tmpdir(), 'els-lat-neg-')); // 출처: #39545 macOS 103-byte socket limit
  chmodSync(dir, 0o700);
  const token = 'els-neg-control-owner-token';
  writeFileSync(join(dir, 'owner-token'), `${token}\n`, { mode: 0o600 });
  const socketPath = join(dir, 'els.sock');
  let lsPanes = initialLsPanes;
  let seq = 0;

  const server: Server = createServer((socket) => {
    let prompt = '$ ';
    let typed = '';
    const sendFrame = (pane: string): void => {
      seq += 1;
      socket.write(`${JSON.stringify({
        type: 'frame',
        pane,
        seq,
        cols: 220, // 출처: #39545 measureTyping attach cols
        rows: 40, // 출처: #39545 measureTyping attach rows
        screen: `${prompt}${typed}`,
        back: 0,
      })}\n`);
    };
    let activePane = 'p1';
    const decode = createLineDecoder((line) => {
      let msg: { op?: string; pane?: string; bytes?: string };
      try { msg = JSON.parse(line) as typeof msg; } catch { return; }
      if (msg.op === 'auth') {
        socket.write('{"exitCode":0,"message":"auth: owner"}\n');
      } else if (msg.op === 'attach') {
        activePane = msg.pane ?? 'p1';
        sendFrame(activePane);
      } else if (msg.op === 'input' && typeof msg.bytes === 'string') {
        if (msg.bytes.includes("PS1='LAT> '")) {
          prompt = 'LAT> ';
          typed = '';
        } else if (msg.bytes === '\u0015') {
          typed = '';
        } else {
          typed += msg.bytes;
        }
        sendFrame(activePane);
      } else if (msg.op === 'ls') {
        const panes = Array.from({ length: lsPanes }, (_, i) => ({ id: `p${i + 1}` }));
        socket.end(`${JSON.stringify({ exitCode: 0, message: JSON.stringify({ panes }) })}\n`);
      }
    });
    socket.on('data', (chunk: Buffer) => decode.push(chunk));
  });

  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  const credential = targetCredential(socketPath);
  return {
    socketPath,
    credential,
    setLsPanes: (count: number) => { lsPanes = count; },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function healthyTypingResult(overrides: Partial<TypingResult> = {}): TypingResult {
  return {
    keys: 50, // 출처: #39545 canonical 50-key typing budget
    intervalMs: 120, // 출처: #39545 canonical key spacing
    p50: 2.1, // 출처: #39545 healthy fixture under 10 ms p50 budget
    p95: 4.5, // 출처: #39545 healthy fixture
    p99: 7.2, // 출처: #39545 healthy fixture under 30 ms p99 budget
    max: 11.4, // 출처: #39545 healthy fixture under 100 ms max budget
    backlogMsAfterLast: 4.0, // 출처: #39545 healthy fixture under 100 ms backlog budget
    missing: 0,
    sendLagMaxMs: 1.0, // 출처: #39545 healthy fixture
    serverCpuPct: 1.2, // 출처: #39545 healthy fixture under 5% CPU budget
    latenciesMs: [],
    windowStartMs: 0,
    windowEndMs: 6_000, // 출처: #39545 6s typing window
    ...overrides,
  };
}

function healthyPollerStats(overrides: Partial<PollerStats> = {}): PollerStats {
  return {
    attempts: 30, // 출처: #39545 5 pollers x 6s window
    ok: 30, // 출처: #39545 100% healthy ls completions
    okPerSec: 5.0, // 출처: #39545 >= 4 ls/s budget
    okMs: [],
    perPoller: [],
    ...overrides,
  };
}

describe('ELS-BUDGET-GATE-NEGATIVE-CONTROLS-FU (#39545 JUD-C): 3 isolated violation negative controls', () => {
  test('pure budget evaluator isolates CPU-only, input-delay-only, and load-degradation-only violations', () => {
    expect(evaluateTypingBudgetViolations(healthyTypingResult(), healthyPollerStats())).toEqual([]);

    // 1. CPU-only negative control: only server CPU crosses 5%, latency & load stay clean.
    const cpuOnly = evaluateTypingBudgetViolations(
      healthyTypingResult({ serverCpuPct: 14.5 }), // 출처: #39545 CPU-only violation fixture (> 5%)
      healthyPollerStats(),
    );
    expect(cpuOnly).toHaveLength(1);
    expect(cpuOnly[0]).toMatch(/^server CPU /);

    // 2. Input-delay-only negative control: only typing latency crosses budget, CPU & load stay clean.
    const delayOnly = evaluateTypingBudgetViolations(
      healthyTypingResult({
        p50: 22.0, // 출처: #39545 input-delay-only p50 violation (>= 10 ms)
        p99: 48.0, // 출처: #39545 input-delay-only p99 violation (>= 30 ms)
        max: 112.0, // 출처: #39545 input-delay-only max violation (>= 100 ms)
      }),
      healthyPollerStats(),
    );
    expect(delayOnly.some((v) => v.startsWith('p50 '))).toBe(true);
    expect(delayOnly.some((v) => v.startsWith('p99 '))).toBe(true);
    expect(delayOnly.some((v) => v.startsWith('max '))).toBe(true);
    expect(delayOnly.some((v) => v.startsWith('server CPU '))).toBe(false);
    expect(delayOnly.some((v) => v.startsWith('load: '))).toBe(false);

    // 3a. Load-degradation-only negative control (low ok/s): only load rate fails, CPU & latency stay clean.
    const lowRate = evaluateTypingBudgetViolations(
      healthyTypingResult(),
      healthyPollerStats({
        attempts: 10, // 출처: #39545 degraded load attempts
        ok: 10, // 출처: #39545 degraded load ok count
        okPerSec: 1.6, // 출처: #39545 degraded load rate (< 4 ls/s)
      }),
    );
    expect(lowRate).toHaveLength(1);
    expect(lowRate[0]).toMatch(/^load: .*successful ls\/s/);

    // 3b. Load-degradation-only negative control (low success ratio < 80%): only load ratio fails.
    const lowSuccessRatio = evaluateTypingBudgetViolations(
      healthyTypingResult(),
      healthyPollerStats({
        attempts: 40, // 출처: #39545 degraded load ratio attempts
        ok: 24, // 출처: #39545 degraded load ratio 60% (< 80%)
        okPerSec: 4.5, // 출처: #39545 ok/s above floor while success ratio fails
      }),
    );
    expect(lowSuccessRatio).toHaveLength(1);
    expect(lowSuccessRatio[0]).toMatch(/^load: .*completed ls succeeded/);
  });

  test('wire negative controls 1, 2, 3: measureTyping + startPollers isolate CPU, input delay, and load degradation independently', async () => {
    const fx = await startWireFixture(2);
    try {
      // Control 0 (healthy baseline over real wire): 0 violations.
      const healthyPollers = startPollers(fx.socketPath, fx.credential, 5, 250, 2); // 출처: #39545 healthy poller load (>= 4 ls/s)
      let cpuStep = 0;
      const idleCpu = async () => { cpuStep += 1; return cpuStep * 1_000; }; // 출처: #39545 < 1% idle server CPU
      try {
        const clean = await measureTyping(fx.socketPath, 'p1', fx.credential, {
          keys: 50, // 출처: #39545 canonical 50-key budget
          intervalMs: 25, // 출처: #39545 compact wire-test cadence
          serverCpuMicros: idleCpu,
        });
        const cleanLs = healthyPollers.stats({ startMs: clean.windowStartMs, endMs: clean.windowEndMs });
        expect(evaluateTypingBudgetViolations(clean, cleanLs)).toEqual([]);

        // Negative control 1 (CPU-only): inject > 5% server CPU while typing & load stay healthy.
        let burnCalls = 0;
        const hotCpu = async () => { burnCalls += 1; return burnCalls === 1 ? 0 : 400_000; }; // 출처: #39545 > 20% CPU burn over ~1.25s window
        const cpuRes = await measureTyping(fx.socketPath, 'p1', fx.credential, {
          keys: 50, // 출처: #39545 canonical 50-key budget
          intervalMs: 25, // 출처: #39545 compact wire-test cadence
          serverCpuMicros: hotCpu,
        });
        const cpuLs = healthyPollers.stats({ startMs: cpuRes.windowStartMs, endMs: cpuRes.windowEndMs });
        const cpuViolations = evaluateTypingBudgetViolations(cpuRes, cpuLs);
        expect(cpuViolations.some((v) => v.startsWith('server CPU '))).toBe(true);
        expect(cpuViolations.some((v) => v.startsWith('p50 ') || v.startsWith('p99 '))).toBe(false);
        expect(cpuViolations.some((v) => v.startsWith('load: '))).toBe(false);

        // Negative control 2 (input-delay-only): inject 45 ms input delay while CPU & load stay healthy.
        const delayRes = await measureTyping(fx.socketPath, 'p1', fx.credential, {
          keys: 50, // 출처: #39545 canonical 50-key budget
          intervalMs: 55, // 출처: #39545 cadence above 45ms delay so keys stay non-overlapping
          injectInputDelayMs: 45, // 출처: #39545 isolated input-delay injection (> 30 ms p99)
          serverCpuMicros: idleCpu,
        });
        const delayLs = healthyPollers.stats({ startMs: delayRes.windowStartMs, endMs: delayRes.windowEndMs });
        const delayViolations = evaluateTypingBudgetViolations(delayRes, delayLs);
        expect(delayViolations.some((v) => v.startsWith('p50 '))).toBe(true);
        expect(delayViolations.some((v) => v.startsWith('p99 '))).toBe(true);
        expect(delayViolations.some((v) => v.startsWith('server CPU '))).toBe(false);
        expect(delayViolations.some((v) => v.startsWith('load: '))).toBe(false);
      } finally {
        await healthyPollers.stop();
      }

      // Negative control 3 (load-degradation-only): ls returns insufficient panes while typing & CPU stay healthy.
      fx.setLsPanes(0);
      const degradedPollers = startPollers(fx.socketPath, fx.credential, 5, 250, 2); // 출처: #39545 expects 2 panes, gets 0 -> load failure
      try {
        const loadRes = await measureTyping(fx.socketPath, 'p1', fx.credential, {
          keys: 50, // 출처: #39545 canonical 50-key budget
          intervalMs: 25, // 출처: #39545 compact wire-test cadence
          serverCpuMicros: idleCpu,
        });
        const degradedLs = degradedPollers.stats({ startMs: loadRes.windowStartMs, endMs: loadRes.windowEndMs });
        const loadViolations = evaluateTypingBudgetViolations(loadRes, degradedLs);
        expect(loadViolations.some((v) => v.startsWith('load: '))).toBe(true);
        expect(loadViolations.some((v) => v.startsWith('server CPU '))).toBe(false);
        expect(loadViolations.some((v) => v.startsWith('p50 ') || v.startsWith('p99 '))).toBe(false);
      } finally {
        await degradedPollers.stop();
      }
    } finally {
      await fx.close();
    }
  }, 60_000); // 출처: #39545 isolated wire negative-controls bound
});
