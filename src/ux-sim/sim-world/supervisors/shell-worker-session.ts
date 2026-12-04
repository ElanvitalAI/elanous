// SIM-WORLD supervisors · SHELL-WORKER-SESSION (0.4.4 P1 · 내부 문서 `WORKER-UNIFY` §5 S-A · §6-4).
// Drives the real ShellRegistry + ElsCore + Nexus WorkerRegistryStore + createShellWorkerSessionBridge:
//   - Long build (>10s) auto-backgrounds in the SAME els tab (tab count = 1, kind='shell')
//   - Tab badge reports `[▶ working]` during foreground and background phases
//   - Completion emits exactly 1 `working->done` watch event and 1 completion notification (idempotent)
//   - Refusal boundary: duplicate shell binding refused without adding a tab, unknown stop returns false
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { emptyJournal, type SpaceJournal } from '../../../els/space.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createShellRegistry } from '../../../shell-runner/registry.js';
import {
  createShellWorkerSessionBridge,
  shellWorkerId,
  type ShellWorkerCompletionNotice,
} from '../../../shell-runner/shell-worker-session.js';
import type { BoundaryEvent, OutputChunk, ShellHandle, ShellResult, ShellStatus } from '../../../shell-runner/types.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

export function makeSimShellHandle(id: string) {
  let status: ShellStatus = 'running';
  const chunkSubs = new Set<(c: OutputChunk) => void>();
  const boundarySubs = new Set<(ev: BoundaryEvent) => void>();
  const statusSubs = new Set<(s: ShellStatus) => void>();
  let resolveResult!: (r: ShellResult) => void;
  const result = new Promise<ShellResult>((r) => { resolveResult = r; });
  const handle: ShellHandle = {
    id,
    mode: 'inline',
    get status() { return status; },
    bookmark: { row: 0, col: 0, ts: 0, bytes: 0 },
    kill: () => { status = 'killed'; for (const cb of statusSubs) cb('killed'); },
    background: () => {
      if (status !== 'running') return false;
      status = 'backgrounded';
      for (const cb of statusSubs) cb('backgrounded');
      return true;
    },
    promote: () => true,
    write: () => {},
    resize: () => {},
    onChunk: (cb) => { chunkSubs.add(cb); return () => { chunkSubs.delete(cb); }; },
    onBoundary: (cb) => { boundarySubs.add(cb); return () => { boundarySubs.delete(cb); }; },
    onStatus: (cb) => { statusSubs.add(cb); return () => { statusSubs.delete(cb); }; },
    result,
  };
  return {
    handle,
    chunk: (bytes: string, ts: number) => { for (const cb of chunkSubs) cb({ stream: 'stdout', bytes, ts }); },
    done: (exitCode: number, at: number) => {
      for (const cb of boundarySubs) cb({ kind: 'cmd-end', exitCode, source: 'exit', at });
      status = 'completed';
      for (const cb of statusSubs) cb('completed');
      resolveResult({
        exitCode,
        stdout: { text: '' },
        stderr: { text: '' },
        aggregated: { text: '' },
        durationMs: at,
        timedOut: false,
        interrupted: false,
        truncated: false,
        outcome: 'exit',
      });
    },
  };
}

async function runShellWorkerSession(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  let clockMs = 1_700_000_000_000 + Math.floor(ctx.random() * 10_000);
  const timers: Array<{ fireAt: number; cb: () => void; cleared: boolean }> = [];
  const scheduler = {
    setTimeout: (cb: () => void, ms: number) => {
      const entry = { fireAt: clockMs + ms, cb, cleared: false };
      timers.push(entry);
      return entry;
    },
    clearTimeout: (t: unknown) => {
      const entry = t as { cleared?: boolean } | null;
      if (entry) entry.cleared = true;
    },
  };
  const advance = (deltaMs: number) => {
    clockMs += deltaMs;
    for (const t of [...timers]) {
      if (!t.cleared && t.fireAt <= clockMs) {
        t.cleared = true;
        t.cb();
      }
    }
  };

  let journal: SpaceJournal = emptyJournal();
  const elsCore = createElsCore({
    load: () => journal,
    save: (next) => { journal = next; },
    spawn: () => ({} as ElsPty),
    isCwdDirectory: async () => true,
  });
  const shellRegistry = createShellRegistry({
    backgroundAfterMs: 10_000,
    bgTtlMs: 300_000,
    now: () => clockMs,
    scheduler,
  });
  const store = new WorkerRegistryStore(':memory:', () => new Date(clockMs));
  const notices: ShellWorkerCompletionNotice[] = [];
  const bindOnRegister = ctx.engine === 'graph' ? 'all' : 'explicit';
  const bridge = createShellWorkerSessionBridge({
    shellRegistry,
    elsCore,
    store,
    ws: `SIM-WS-${ctx.seed}`,
    cwd: '/tmp/sim-build',
    owner: `SEAT-SIM-${ctx.seed}`,
    bindOnRegister,
    now: () => clockMs,
    onNotification: (n) => notices.push(n),
  });

  try {
    const shellId = `build-s${ctx.seed}`;
    const sim = makeSimShellHandle(shellId);
    const bound = ctx.engine === 'graph'
      ? (() => {
          shellRegistry.register(sim.handle);
          const b = bridge.getBinding(shellId);
          if (!b) throw new Error('graph bus bind failed');
          return b;
        })()
      : bridge.registerShell(sim.handle, { command: 'bun run build', title: 'S-A build' });
    const badgeStart = bridge.badgeFor(shellId, clockMs);
    if (badgeStart?.label !== '[▶ working]' || journal.tabs.length !== 1) {
      return fail('start-tab-or-badge-mismatch', { badgeStart, tabs: journal.tabs.length });
    }

    // Cross >10s background threshold -> must stay on the SAME tab with badge [▶ working].
    sim.chunk(`step-1 seed=${ctx.seed}\n`, clockMs + 4_000);
    advance(12_000);
    const afterBg = bridge.getBinding(shellId);
    const badgeBg = bridge.badgeFor(shellId, clockMs);
    if (!afterBg?.backgrounded || afterBg.paneId !== bound.paneId || journal.tabs.length !== 1 || badgeBg?.label !== '[▶ working]') {
      return fail('background-not-same-tab', { afterBg, tabs: journal.tabs.length, badgeBg });
    }

    // Complete -> 1 working->done watch event + 1 completion notice.
    sim.chunk('BUILD_OK\n', clockMs + 8_000);
    advance(8_000);
    sim.done(0, clockMs);
    sim.done(0, clockMs + 100); // duplicate must be ignored

    const stateTransitions = store
      .eventsSince(0)
      .filter((e) => e.workerId === bound.workerId && e.type === 'state')
      .map((e) => `${e.fromState}->${e.toState}`);
    if (stateTransitions.join(',') !== 'working->done' || notices.length !== 1) {
      return fail('completion-event-or-notice-mismatch', { stateTransitions, noticesCount: notices.length });
    }

    // Refusal boundary check: duplicate bind refused, unknown stop returns false.
    let dupRefused = false;
    try { bridge.registerShell(sim.handle, { command: 'dup' }); } catch { dupRefused = true; }
    if (!dupRefused || bridge.stopShellWorker('nonexistent') !== false || journal.tabs.length !== 1) {
      return fail('refusal-boundary-failed', { dupRefused, tabs: journal.tabs.length });
    }

    // Engine-specific edge coverage: pre-registered attach vs graph stop cancellation.
    let extraOk = false;
    if (ctx.engine === 'graph') {
      const cancelSim = makeSimShellHandle(`cancel-s${ctx.seed}`);
      shellRegistry.register(cancelSim.handle);
      extraOk = bridge.stopShellWorker(cancelSim.handle.id, 'SIGTERM')
        && store.getWorker(shellWorkerId(cancelSim.handle.id))?.actualState === 'failed';
    } else {
      const preReg = makeSimShellHandle(`prereg-s${ctx.seed}`);
      shellRegistry.register(preReg.handle);
      const preBound = bridge.registerShell(preReg.handle, { command: 'echo pre', title: 'Pre-reg' });
      preReg.done(0, clockMs);
      extraOk = store.getWorker(preBound.workerId)?.actualState === 'done';
    }
    if (!extraOk) {
      return fail('engine-branch-invariant-failed', { engine: ctx.engine });
    }

    ctx.recorder.event('shell-worker-session', {
      seed: ctx.seed,
      engine: ctx.engine,
      bindOnRegister,
      workerId: bound.workerId,
      paneId: bound.paneId,
      sameTabOnBg: afterBg.paneId === bound.paneId,
      stateTransitions,
      noticesCount: notices.filter((notice) => notice.workerId === bound.workerId).length,
      extraOk,
    });
    return { ok: true };
  } finally {
    bridge.dispose();
    shellRegistry.dispose();
    store.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SHELL-WORKER-SESSION',
    title: 'S-A session shell = 1 els tab = 1 Nexus shell worker: long build (>10s) auto-backgrounds in same tab, badge=[▶ working], 1 working->done watch event, 1 completion notice, refusal boundaries enforced',
    run: runShellWorkerSession,
  },
];
