import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FSWatcher, watch } from 'node:fs';

const previousStateDir = process.env.ELANOUS_STATE_DIR;
const stateDir = mkdtempSync(join(tmpdir(), 'pty-wake-lost-test-'));
process.env.ELANOUS_STATE_DIR = stateDir;

const {
  requestRemotePtyControl,
  resetPtyControlIpcForTesting,
  watchPtyControlRequests,
} = await import('./pty-control-ipc.js');
const {
  listPtyManifestRows,
  removePtyManifest,
  upsertPtyManifest,
} = await import('./pty-manifest.js');
const { getPtyControlTarget, registerPtyControlTarget } = await import('./registry.js');
const { runSeatControl } = await import('../cli/seat-control-cli.js');
const { createSeatControl } = await import('../seat/seat-control.js');
const { createSeatStopDriver, resetSeatStopGuardForTesting, setSeatStopHandler } = await import('../tui/seat-stop-port.js');

function silentFakeWatch(): typeof watch {
  return (() => {
    const emitter = new EventEmitter() as EventEmitter & FSWatcher;
    emitter.close = () => {};
    emitter.ref = () => emitter;
    emitter.unref = () => emitter;
    return emitter;
  }) as unknown as typeof watch;
}

function disconnectingFakeWatch(): typeof watch {
  return (() => {
    const emitter = new EventEmitter() as EventEmitter & FSWatcher;
    emitter.close = () => {};
    emitter.ref = () => emitter;
    emitter.unref = () => emitter;
    queueMicrotask(() => emitter.emit('error', new Error('watcher disconnected')));
    return emitter;
  }) as unknown as typeof watch;
}

function registerLiveTui(seat: string, workdir: string) {
  const id = `tui:${process.pid}`;
  const target = {
    id,
    isAlive: () => true,
    accessMode: 'auto' as const,
    transitionPolicy: 'open' as const,
    setAccessMode: () => false,
    canWrite: () => false,
    write: () => {},
    resize: () => {},
    kill: () => {},
  };
  const unregister = registerPtyControlTarget(target);
  upsertPtyManifest({ id, kind: 'tui', cmd: 'eln', seat, workdir, startedAt: Date.now(), now: Date.now() });
  return {
    id,
    cleanup: () => {
      unregister();
      removePtyManifest(id);
    },
  };
}

describe('SEAT-CONTROL-WAKE-LOST: watchPtyControlRequests fallback polling', () => {
  beforeEach(() => {
    resetPtyControlIpcForTesting();
    resetSeatStopGuardForTesting();
    removePtyManifest(`tui:${process.pid}`);
  });

  afterAll(() => {
    resetPtyControlIpcForTesting();
    if (previousStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousStateDir;
    rmSync(stateDir, { recursive: true, force: true });
  });

  test('reads pending seat-stop migrate request within fallback interval when file notifications are missed', async () => {
    const tui = registerLiveTui('HAND-101', join(stateDir, 'seats/HAND-101'));
    const migrated: string[] = [];
    let busy = true;
    const control = createSeatControl({
      checkpoint: async () => {},
      exit: () => {},
      migrate: (sessionId) => { migrated.push(sessionId); },
      abort: () => {},
    });
    const driver = createSeatStopDriver({ control, busy: () => busy });
    const unbind = setSeatStopHandler((req) => driver.request(req, 'sess-hand-101'));
    const stopWatch = watchPtyControlRequests(getPtyControlTarget, () => false, {
      fallbackPollMs: 40,
      watch: silentFakeWatch(),
    });

    try {
      const result = await runSeatControl('HAND-101', 'migrate', {
        sender: () => 'OP',
        rows: listPtyManifestRows,
        send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, { ...options, timeoutMs: 1_000 }),
      });
      expect(result).toEqual({ status: 'success', reason: 'waiting' });

      const duplicate = await runSeatControl('HAND-101', 'migrate', {
        sender: () => 'OP',
        rows: listPtyManifestRows,
        send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, { ...options, timeoutMs: 1_000 }),
      });
      expect(duplicate).toEqual({ status: 'denied', reason: 'already-requested' });

      busy = false;
      await driver.turnEnded();
      expect(migrated).toEqual(['sess-hand-101']);
    } finally {
      stopWatch();
      unbind();
      tui.cleanup();
    }
  });

  test('reads pending seat-stop migrate request when watcher disconnects with error', async () => {
    const tui = registerLiveTui('HAND-102', join(stateDir, 'seats/HAND-102'));
    const migrated: string[] = [];
    const control = createSeatControl({
      checkpoint: async () => {},
      exit: () => {},
      migrate: (sessionId) => { migrated.push(sessionId); },
      abort: () => {},
    });
    const driver = createSeatStopDriver({ control, busy: () => false });
    const unbind = setSeatStopHandler((req) => driver.request(req, 'sess-hand-102'));
    const stopWatch = watchPtyControlRequests(getPtyControlTarget, () => false, {
      fallbackPollMs: 40,
      watch: disconnectingFakeWatch(),
    });

    try {
      const result = await runSeatControl('HAND-102', 'migrate', {
        sender: () => 'OP',
        rows: listPtyManifestRows,
        send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, { ...options, timeoutMs: 1_000 }),
      });
      expect(result).toEqual({ status: 'success', reason: 'accepted' });
      expect(migrated).toEqual(['sess-hand-102']);
    } finally {
      stopWatch();
      unbind();
      tui.cleanup();
    }
  });

  test('idle tab fallback polling stays low-frequency and stops cleanly on dispose', async () => {
    let drains = 0;
    const stopWatch = watchPtyControlRequests(getPtyControlTarget, () => false, {
      fallbackPollMs: 80,
      watch: silentFakeWatch(),
      onDrain: () => { drains += 1; },
    });

    await Bun.sleep(210);
    const duringIdle = drains;
    expect(duringIdle).toBeGreaterThanOrEqual(2);
    expect(duringIdle).toBeLessThanOrEqual(4);

    stopWatch();
    await Bun.sleep(150);
    expect(drains).toBe(duringIdle);
  });
});
