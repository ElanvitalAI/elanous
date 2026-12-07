import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHolder, type Holder, type HolderStart } from '../../../els/holder.js';
import { processPtyControlRequests, requestRemotePtyControl, requestRemotePtyControlCapabilities, resetPtyControlIpcForTesting } from '../../../pty-shell/pty-control-ipc.js';
import { setPtyManifestDbPathForTesting } from '../../../pty-shell/pty-manifest.js';
import { getPtyControlTarget, requestPtyTakeover, setPtyAdapterForTesting, setPtyManifestEnabledForTesting } from '../../../pty-shell/registry.js';
import type { SimWorldScenario } from '../types.js';

// Holder PTYs retain manifest visibility and cross-process control while idle.
const holderOptions: Omit<HolderStart, 'cwd' | 'stateRoot'> = {
  command: ['sh'], paneId: 'p00000001', title: 'Idle holder',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-HOLDER-IDLE-CPU',
  title: 'An idle holder arms no control polling interval and wakes for a queued request',
  async run({ recorder }) {
    // Keep the prefix short so the holder socket fits within sockaddr_un.
    const root = mkdtempSync(join(tmpdir(), 'els-'));
    const manifest = join(root, 'manifest.sqlite');
    const intervals: number[] = [];
    const setInterval = globalThis.setInterval;
    let holder: Holder | undefined;
    const writes: string[] = [];
    setPtyManifestDbPathForTesting(manifest);
    setPtyManifestEnabledForTesting(true);
    setPtyAdapterForTesting(() => ({
      pid: process.pid,
      write: input => { writes.push(input); },
      kill() {},
      onData: () => ({ dispose() {} }),
      onExit: () => ({ dispose() {} }),
    }));
    try {
      globalThis.setInterval = new Proxy(setInterval, {
        apply(target, receiver, args) {
          intervals.push(args[1] ?? 0);
          return Reflect.apply(target, receiver, args);
        },
      });
      try {
        holder = await startHolder({ ...holderOptions, stateRoot: root, cwd: root });
      } finally {
        globalThis.setInterval = setInterval;
      }
      if (intervals.some(ms => ms < 15_000)) {
        return { ok: false, diff: `Idle holder armed intervals (ms): ${intervals.join(', ')}` };
      }
      // A foreground PTY may share the queue with the holder.
      const wakePath = join(root, `control-wake-${process.pid}`);
      await processPtyControlRequests(getPtyControlTarget, requestPtyTakeover);
      await processPtyControlRequests(getPtyControlTarget, requestPtyTakeover);
      if (!existsSync(wakePath)) {
        return { ok: false, diff: 'Foreground polling removed the holder wake file' };
      }
      const ptyId = holder.meta.ptyId;
      const reply = await requestRemotePtyControlCapabilities(ptyId, { manifestDbPath: manifest });
      if (reply.status !== 'success' || !reply.actions.includes('snapshot')) {
        return { ok: false, diff: `Unexpected capability reply: ${JSON.stringify(reply)}` };
      }
      const input = 'Synthetic input after idle';
      const write = await requestRemotePtyControl(ptyId, 'input-text', { chars: input }, { manifestDbPath: manifest });
      recorder.event('els-holder-idle-cpu:control', { intervals, capabilityStatus: reply.status, writeStatus: write.status });
      return write.status === 'success' && writes.join('') === input
        ? { ok: true }
        : { ok: false, diff: `Expected one PTY input delivery, got ${write.status} and ${writes.length} writes` };
    } finally {
      await holder?.close();
      setPtyAdapterForTesting(null);
      setPtyManifestEnabledForTesting(null);
      resetPtyControlIpcForTesting();
      setPtyManifestDbPathForTesting(null);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
