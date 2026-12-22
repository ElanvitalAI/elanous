// CDP-IDLE-CLOSE — a Chrome whose owner lives on is closed when nobody uses it, even when it ignores SIGTERM, and the folders that dead
// owners left are removed. The shipped browser tool, client and sweep run over a real stubborn process that stands in for Chrome.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { sweepAbandonedProfiles } from '../../../browser-cdp/abandoned-profiles.js';
import { createCdpClient, type CdpClient } from '../../../browser-cdp/client.js';
import { _resetBrowserRuntimeDepsForTest, dispatchBrowserNavigate, setBrowserRuntimeDeps } from '../../../tool-runtime/browser-runtime.js';
import { registerSceneChild } from '../scene-children.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const IDLE_MS = 600;
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CDP-IDLE-CLOSE',
  title: 'An unused Chrome with a living owner is closed, and abandoned profiles go',
  async run(ctx) {
    const pids: number[] = [];
    let client: CdpClient | null = null;
    setBrowserRuntimeDeps({
      idleCloseMs: IDLE_MS,
      getClient: async () => client ??= await createCdpClient({ headless: true, binary: '/bin/sh' }, {
        spawnBinary: () => {
          const child = spawn('/bin/sh', ['-c', "trap '' TERM; while :; do sleep 0.2; done"], { stdio: 'ignore' });
          registerSceneChild(child.pid, 'stand-in Chrome');
          pids.push(child.pid!);
          return child;
        },
        resolveUrl: async () => 'ws://stand-in',
        createTransport: async () => ({ close() {}, send: async (method) => method === 'Target.getTargets' ? { targetInfos: [{ targetId: 't', type: 'page', url: 'about:blank' }] } : method === 'Runtime.evaluate' ? { result: { value: 'page' } } : {} }),
      }),
      closeClient: async () => { const open = client; client = null; await open?.close(); },
    });
    try {
      const visit = () => dispatchBrowserNavigate({ url: 'about:blank', waitForLoad: false });
      for (let i = 0; i < 4; i++) { await visit(); await Bun.sleep(IDLE_MS / 2); } // in use for longer than the limit: kept
      if (pids.length !== 1 || !alive(pids[0]!)) return simWorldFailure(`a Chrome in use was closed (${pids.length} started)`, 'closed-in-use');
      for (let i = 0; i < 100 && alive(pids[0]!); i++) await Bun.sleep(100);
      if (alive(pids[0]!)) return simWorldFailure('the unused Chrome is still running', 'idle-left');
      await visit();
      if (new Set(pids).size !== 2) return simWorldFailure('the next call did not start a new Chrome', 'not-restarted');

      const dir = join(ctx.universeRoot, `profiles-${ctx.engine}-${ctx.seed}`), day = new Date(Date.now() - 5 * 86_400_000);
      for (const name of ['elanous-cdp-pRs7hJ', 'elanous-cdp-InUse1', 'elanous-cdp-Fresh1', 'my-elanous-cdp-notes']) {
        mkdirSync(join(dir, name, 'Default'), { recursive: true });
        if (name !== 'elanous-cdp-Fresh1') utimesSync(join(dir, name), day, day);
      }
      const table = `/opt/chrome --user-data-dir=${dir}/elanous-cdp-InUse1`;
      if (sweepAbandonedProfiles(dir, { commands: () => { throw new Error('ps failed'); } }).length > 0) return simWorldFailure('removed folders without a process table', 'swept-blind');
      const gone = sweepAbandonedProfiles(dir, { commands: () => table });
      const kept = ['elanous-cdp-InUse1', 'elanous-cdp-Fresh1', 'my-elanous-cdp-notes'].filter((name) => existsSync(join(dir, name)));
      ctx.recorder.event('cdp-idle-close', { started: pids.length, gone, kept });
      if (gone.join() !== 'elanous-cdp-pRs7hJ' || existsSync(join(dir, 'elanous-cdp-pRs7hJ')) || kept.length !== 3) return simWorldFailure(JSON.stringify({ gone, kept }), 'sweep');
      return { ok: true };
    } finally {
      _resetBrowserRuntimeDepsForTest();
      for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    }
  },
}];
