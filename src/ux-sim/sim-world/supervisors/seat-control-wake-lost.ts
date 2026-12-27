import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import type { FSWatcher, watch } from 'node:fs';
import { runSeatControl } from '../../../cli/seat-control-cli.js';
import {
  requestRemotePtyControl,
  resetPtyControlIpcForTesting,
  watchPtyControlRequests,
} from '../../../pty-shell/pty-control-ipc.js';
import {
  listPtyManifestRows,
  removePtyManifest,
  setPtyManifestDbPathForTesting,
  upsertPtyManifest,
} from '../../../pty-shell/pty-manifest.js';
import { getPtyControlTarget, registerPtyControlTarget } from '../../../pty-shell/registry.js';
import { createSeatControl } from '../../../seat/seat-control.js';
import {
  createSeatStopDriver,
  resetSeatStopGuardForTesting,
  setSeatStopHandler,
} from '../../../tui/seat-stop-port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SEAT-CONTROL-WAKE-LOST',
    title: 'Pending seat-control requests are read within a defined interval even when file notifications are missed',
    async run(ctx) {
      const dbPath = join(ctx.universeRoot, 'pty-manifest.db');
      setPtyManifestDbPathForTesting(dbPath);
      resetPtyControlIpcForTesting();
      resetSeatStopGuardForTesting();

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

      const failures: string[] = [];
      let completed = 0;

      // C1: missed file notification — pending migrate request is read within fallback interval and switches version
      {
        const unregister = registerPtyControlTarget(target);
        upsertPtyManifest({ id, kind: 'tui', cmd: 'eln', seat: 'HAND-101', workdir: join(ctx.universeRoot, 'seats/HAND-101'), startedAt: Date.now(), now: Date.now() });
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
            send: (ptyId, action, payload, options) => requestRemotePtyControl(ptyId, action, payload, { ...options, timeoutMs: 1_000 }),
          });
          busy = false;
          await driver.turnEnded();
          if (result.status !== 'success' || result.reason !== 'waiting' || migrated[0] !== 'sess-hand-101') {
            failures.push(`C1 missed-wake migrate: expected success/waiting + migrated sess-hand-101, observed ${JSON.stringify({ result, migrated })}`);
          } else {
            completed += 1;
          }
        } finally {
          stopWatch();
          unbind();
          unregister();
          removePtyManifest(id);
        }
      }

      // E1: disconnected watcher — pending migrate request still succeeds within fallback interval
      {
        const unregister = registerPtyControlTarget(target);
        upsertPtyManifest({ id, kind: 'tui', cmd: 'eln', seat: 'HAND-102', workdir: join(ctx.universeRoot, 'seats/HAND-102'), startedAt: Date.now(), now: Date.now() });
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
            send: (ptyId, action, payload, options) => requestRemotePtyControl(ptyId, action, payload, { ...options, timeoutMs: 1_000 }),
          });
          if (result.status !== 'success' || result.reason !== 'accepted' || migrated[0] !== 'sess-hand-102') {
            failures.push(`E1 disconnected-watcher migrate: expected success/accepted + migrated sess-hand-102, observed ${JSON.stringify({ result, migrated })}`);
          } else {
            completed += 1;
          }
        } finally {
          stopWatch();
          unbind();
          unregister();
          removePtyManifest(id);
        }
      }

      // Idle CPU bound: fallback polling stays low-frequency and stops on dispose
      {
        let drains = 0;
        const stopWatch = watchPtyControlRequests(getPtyControlTarget, () => false, {
          fallbackPollMs: 80,
          watch: silentFakeWatch(),
          onDrain: () => { drains += 1; },
        });
        await Bun.sleep(210);
        const duringIdle = drains;
        stopWatch();
        await Bun.sleep(150);
        if (duringIdle < 2 || duringIdle > 4 || drains !== duringIdle) {
          failures.push(`idle-cadence: expected 2..4 drains during 210ms and 0 after stop, observed ${JSON.stringify({ duringIdle, afterStop: drains })}`);
        } else {
          completed += 1;
        }
      }

      resetPtyControlIpcForTesting();
      setPtyManifestDbPathForTesting(null);

      ctx.recorder.event('seat-control-wake-lost', { completed, failures });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed, hints: 0 });
      if (failures.length > 0) return simWorldFailure(failures[0]!, failures.join('\n'));
      return { ok: true };
    },
  },
];
