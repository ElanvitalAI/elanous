// ELS-TILE-FPS-SOAK (0.4.5 P2 · FU of ELS-TILE-MODE #40212):
// Verifies:
//   1. Policy loading (`graphs/policies/els-tile-fps.yaml`), `boundTileScreen` cap, adaptive FPS tuner transitions
//      (nominal -> burst-throttled -> recovery -> calm), and soak budget evaluator (pass + negative controls).
//   2. `core.tileFrame` server-side in-flight coalescing, clean-pane cache hit, short burst TTL, and cleanup on close.
//   3. Registered sim world `els/E-TILE-FPS-SOAK` across seeds 1-5 on both `legacy` and `graph` engines (12 panes ×
//      1 MB/s/pane × 10 min soak -> tile fps recorded, RSS delta ≤ 50 MB, CPU avg < 5%, key RTT p99 < 50 ms).
//   4. Real Unix-socket `startElsServer` 12-pane burst + `tile-frame` + keystroke RTT stress test.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { runTileFpsSoak } from '../ux-sim/sim-world/els/tile-fps-soak.js';
import { requestEls } from './client.js';
import { createElsCore, type ElsPty } from './core.js';
import { elsSocketPath, startElsServer } from './server.js';
import { emptyJournal, type SpaceJournal } from './space.js';
import { boundTileScreen, createTileFpsTuner, evaluateTileSoakBudget, loadTileFpsConfig } from './tile-fps.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SOCKET_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();

describe('ELS-TILE-FPS-SOAK policy, tuner, and server tileFrame coalescing', () => {
  test('policy loads from graphs/policies/els-tile-fps.yaml and boundTileScreen caps oversized burst screens', () => {
    const cfg = loadTileFpsConfig();
    expect(cfg.soakBudget.panes).toBe(12);
    expect(cfg.soakBudget.burstBytesPerSecPerPane).toBe(1_048_576);
    expect(cfg.soakBudget.durationMinutes).toBe(10);
    expect(cfg.soakBudget.maxRssDeltaMb).toBe(50);
    expect(cfg.soakBudget.maxCpuAvgPct).toBe(5);
    expect(cfg.soakBudget.maxKeyRttP99Ms).toBe(50);

    const header = '[screen 120x40 cursor=(row 39, col 0, visible true)]\n';
    const huge = header + Array.from({ length: 400 }, (_, i) => `line-${i}-${'a'.repeat(200)}`).join('\n');
    const bounded = boundTileScreen(huge, cfg.tileFps.maxScreenBytes, cfg.tileFps.maxScreenLines);
    expect(bounded.startsWith(header)).toBe(true);
    expect(bounded.length).toBeLessThanOrEqual(cfg.tileFps.maxScreenBytes);
    expect(bounded).toContain('line-399-');
    expect(bounded).not.toContain('line-0-');
  });

  test('adaptive tile FPS tuner throttles under 1 MB/s burst and recovers cleanly when calm', () => {
    const cfg = loadTileFpsConfig();
    let clock = 1_000;
    const tuner = createTileFpsTuner(cfg.tileFps, () => clock);

    expect(tuner.shouldPoll(clock)).toBe(true);
    // Burst triggers throttle to burstIntervalMs (1000ms = 1 fps)
    const throttled = tuner.recordPoll({
      durationMs: 12,
      changedPanes: 12,
      totalPanes: 12,
      rendered: true,
      burstBytesPerSec: cfg.soakBudget.burstBytesPerSecPerPane,
      nowMs: clock,
    });
    expect(throttled.mode).toBe('burst-throttled');
    expect(throttled.currentIntervalMs).toBe(cfg.tileFps.burstIntervalMs);
    expect(tuner.shouldPoll(clock + 500)).toBe(false);
    expect(tuner.shouldPoll(clock + 1_000)).toBe(true);

    // Consecutive calm polls step back to nominal, then calm (4 fps)
    for (let i = 0; i < cfg.tileFps.calmRecoveryPolls; i++) {
      clock += cfg.tileFps.burstIntervalMs;
      tuner.recordPoll({ durationMs: 2, changedPanes: 0, totalPanes: 12, rendered: false, burstBytesPerSec: 0, nowMs: clock });
    }
    expect(tuner.snapshot(clock).mode).toBe('nominal');
    for (let i = 0; i < cfg.tileFps.calmRecoveryPolls; i++) {
      clock += cfg.tileFps.nominalIntervalMs;
      tuner.recordPoll({ durationMs: 2, changedPanes: 0, totalPanes: 12, rendered: false, burstBytesPerSec: 0, nowMs: clock });
    }
    expect(tuner.snapshot(clock).mode).toBe('calm');
    expect(tuner.snapshot(clock).currentIntervalMs).toBe(cfg.tileFps.calmIntervalMs);
  });

  test('evaluateTileSoakBudget passes within budget and flags negative controls (RSS > 50MB, CPU >= 5%, p99 >= 50ms)', () => {
    expect(evaluateTileSoakBudget({
      panes: 12, burstBytesPerSecPerPane: 1_048_576, soakMinutes: 10,
      tileFps: 1.0, rssDeltaMb: 8.5, cpuAvgPct: 0.9, keyRttP99Ms: 6.2,
    })).toEqual({ ok: true, violations: [] });

    const red = evaluateTileSoakBudget({
      panes: 12, burstBytesPerSecPerPane: 1_048_576, soakMinutes: 10,
      tileFps: 0.1, rssDeltaMb: 54, cpuAvgPct: 5.2, keyRttP99Ms: 55,
    });
    expect(red.ok).toBe(false);
    expect(red.violations).toHaveLength(4);
  });

  test('core.tileFrame coalesces concurrent reads, skips unchanged panes, honors burst TTL, and drops cache on close', async () => {
    let clock = 10_000;
    let outputAt = 10_000;
    let renders = 0;
    let journal: SpaceJournal = emptyJournal();
    const core = createElsCore({
      load: () => journal,
      save: (next) => { journal = next; },
      now: () => clock,
      spawn: (): ElsPty => ({
        id: 'pty-coalesce',
        isAlive: () => true,
        lastOutputAt: () => outputAt,
        write: () => {},
        renderScreen: async () => {
          renders++;
          await new Promise((r) => setTimeout(r, 5));
          return `[screen 80x24]\nrender-${renders}`;
        },
        onExit: () => {},
        kill: () => {},
      }),
    });
    const created = core.newPane({ ws: 'COALESCE', title: 'p1', cwd: '/tmp', command: ['/bin/cat'] });
    const pane = (JSON.parse(created.message) as { pane: string }).pane;

    // Concurrent calls coalesce into a single renderScreen()
    const [a, b, c] = await Promise.all([core.tileFrame(pane), core.tileFrame(pane), core.tileFrame(pane)]);
    expect(a.exitCode).toBe(0);
    expect(b.message).toBe(a.message);
    expect(c.message).toBe(a.message);
    expect(renders).toBe(1);

    // Burst output within TTL returns cached frame without re-rendering
    clock += 50;
    outputAt = clock;
    const withinTtl = await core.tileFrame(pane);
    expect(withinTtl.exitCode).toBe(0);
    expect(renders).toBe(1);

    // Past TTL with newer output renders fresh screen
    clock += 200;
    outputAt = clock;
    const fresh = await core.tileFrame(pane);
    expect(fresh.message).toContain('render-2');
    expect(renders).toBe(2);

    // Same lastOutputAt well past TTL still hits unchanged-pane cache (0 extra renders)
    clock += 1_000;
    const unchanged = await core.tileFrame(pane);
    expect(unchanged.message).toBe(fresh.message);
    expect(renders).toBe(2);

    core.close(pane);
  });
});

describe('ELS-TILE-FPS-SOAK sim world (seeds 1-5 × legacy & graph) and socket server burst', () => {
  test('sim world els E-TILE-FPS-SOAK passes across seeds 1-5 on both legacy and graph engines', async () => {
    const root = mkdtempSync(join(tmpdir(), 'els-tile-fps-soak-sim-'));
    dirs.push(root);
    const verdicts: string[] = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorlds({
        worldId: 'els',
        seed,
        engine: 'both',
        only: 'E-TILE-FPS-SOAK',
        expectBaseFile: null,
        stateRoot: root,
        runId: `tile-soak-${seed}`,
        isolate: 'inline',
      });
      expect(summary.ok, JSON.stringify(summary.scenarios)).toBe(true);
      for (const row of summary.scenarios) verdicts.push(`${row.engine}:${seed}:${row.scenario}:${row.verdict}`);
    }
    expect(verdicts).toEqual([
      'legacy:1:E-TILE-FPS-SOAK:pass',
      'graph:1:E-TILE-FPS-SOAK:pass',
      'legacy:2:E-TILE-FPS-SOAK:pass',
      'graph:2:E-TILE-FPS-SOAK:pass',
      'legacy:3:E-TILE-FPS-SOAK:pass',
      'graph:3:E-TILE-FPS-SOAK:pass',
      'legacy:4:E-TILE-FPS-SOAK:pass',
      'graph:4:E-TILE-FPS-SOAK:pass',
      'legacy:5:E-TILE-FPS-SOAK:pass',
      'graph:5:E-TILE-FPS-SOAK:pass',
    ]);

    // Emit raw soak summary metrics into test output for auditability.
    const report = await runTileFpsSoak({ seed: 1, engine: 'graph', random: () => 0.5 });
    console.log(`[els-tile-fps-soak] ${JSON.stringify(report)}`);
    expect(report.ok).toBe(true);
    expect(report.panes).toBe(12);
    expect(report.totalBurstMb).toBeGreaterThanOrEqual(7_200);
    expect(report.rssDeltaMb).toBeLessThanOrEqual(50);
    expect(report.cpuAvgPct).toBeLessThan(5);
    expect(report.keyRttP99Ms).toBeLessThan(50);
  }, 60_000);

  test('real startElsServer unix-socket 12-pane tile-frame + keystroke RTT under burst stays within budget', async () => {
    const stateRoot = mkdtempSync(join(SOCKET_TMP, 'els-tile-srv-'));
    dirs.push(stateRoot);
    let seq = 0;
    const screens = new Map<string, string>();
    const started = await startElsServer({
      stateRoot,
      stall: false,
      spawn: (): ElsPty => {
        const id = `pty-srv-${++seq}`;
        let typed = '';
        let outAt = Date.now();
        screens.set(id, `[screen 80x24]\ninit-${id}`);
        return {
          id,
          isAlive: () => true,
          lastOutputAt: () => outAt,
          write(text: string): void {
            typed += text;
            outAt = Date.now();
            screens.set(id, `[screen 80x24]\n${'burst-'.repeat(40)}\nKEY> ${typed}`);
          },
          renderScreen: async () => screens.get(id) ?? '',
          onExit: () => {},
          kill: () => {},
        };
      },
    });
    if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
    const socketPath = elsSocketPath(stateRoot);
    const ownerToken = readFileSync(join(stateRoot, 'els', 'owner-token'), 'utf8').trim();
    try {
      const panes: string[] = [];
      for (let i = 0; i < 12; i++) {
        const res = await requestEls(socketPath, { op: 'new', ws: 'TILE-SRV', title: `pane-${i + 1}`, cwd: stateRoot, command: ['/bin/cat'] });
        expect(res.exitCode).toBe(0);
        panes.push((JSON.parse(res.message) as { pane: string }).pane);
      }

      const rssBefore = process.memoryUsage().rss;
      const rtts: number[] = [];
      for (let round = 0; round < 10; round++) {
        const frames = await Promise.all(panes.map((pane) => requestEls(socketPath, { op: 'tile-frame', pane })));
        for (const f of frames) expect(f.exitCode).toBe(0);
        const t0 = performance.now();
        const inheritedPaneToken = process.env.ELANOUS_ELS_PANE_TOKEN;
        const inheritedOwnerToken = process.env.ELANOUS_ELS_OWNER_TOKEN;
        delete process.env.ELANOUS_ELS_PANE_TOKEN;
        process.env.ELANOUS_ELS_OWNER_TOKEN = ownerToken;
        let inp;
        try {
          inp = await requestEls(socketPath, { op: 'input', pane: panes[0]!, bytes: 'a' });
        } finally {
          if (inheritedPaneToken === undefined) delete process.env.ELANOUS_ELS_PANE_TOKEN;
          else process.env.ELANOUS_ELS_PANE_TOKEN = inheritedPaneToken;
          if (inheritedOwnerToken === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN;
          else process.env.ELANOUS_ELS_OWNER_TOKEN = inheritedOwnerToken;
        }
        expect(inp.exitCode, inp.message).toBe(0);
        const read = await requestEls(socketPath, { op: 'read', pane: panes[0]! });
        rtts.push(performance.now() - t0);
        expect(read.exitCode).toBe(0);
        expect(read.message).toContain('KEY>');
      }
      const rssDeltaMb = Math.max(0, process.memoryUsage().rss - rssBefore) / 1_048_576;
      const sorted = [...rtts].sort((a, b) => a - b);
      const p99 = sorted[Math.min(sorted.length - 1, Math.ceil(0.99 * sorted.length) - 1)]!;
      expect(rssDeltaMb).toBeLessThanOrEqual(50);
      expect(p99).toBeLessThan(50);

      for (const pane of panes) await requestEls(socketPath, { op: 'close', pane, confirmed: true });
    } finally {
      await started.close();
    }
  }, 30_000);
});
