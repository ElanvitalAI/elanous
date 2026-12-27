import { appendFileSync, renameSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { createWindowsHost } from '../../../../apps/desktop/src/first-run-win.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-SETUP-STRAY-WINDOWS',
  title: 'Desktop setup resumes after a scheduled or manual Windows restart',
  async run(ctx) {
    const restartLine = 'WSL is installed. Windows restarts in 60 seconds; setup continues by itself after you sign in.';
    const deferLine = 'Restart Windows; setup continues after you sign in.';
    const resumedLine = 'Elanous lab setup - log: setup.log';
    const policy = firstRunPolicy();

    for (const answer of ['No', 'Yes'] as const) {
      const localAppData = join(ctx.universeRoot, answer);
      const log = join(localAppData, 'Elanous', 'setup-kit', policy.windowsKit.logFile);
      let running = false;
      const host = createWindowsHost({
        policy, localAppData,
        sleep: async () => {},
        resumeRunning: async () => running,
        launchKit: async () => {
          // Synthetic Windows input at the desktop process boundary. The PowerShell
          // restart contract separately executes and verifies the Yes/No decision.
          const restartScheduled = answer === 'Yes';
          ctx.recorder.event('desktop.restart-scheduled', { restartScheduled });
          appendFileSync(log, `${restartScheduled ? restartLine : deferLine}\n`);
          ctx.recorder.event('desktop.setup-process-exit', { ownedBy: 'Elanous' });
          return { code: 0, declined: false };
        },
      });
      const run = { onLine: () => {}, onProgress: () => {} };
      const pending = await host.runKit({ ...run, mode: 'elevate' });
      if (!pending.restartPending || pending.ok) return { ok: false, diff: 'Desktop did not wait for Windows to restart.' };

      // Sign-in after the confirmed restart, or after the person restarts manually.
      running = true;
      appendFileSync(log, `${resumedLine}\n`);
      const resumed = createWindowsHost({
        policy, localAppData,
        resumeRunning: async () => running,
        sleep: async () => {
          appendFileSync(log, 'elanous-ready\ncheck Elanous OK Nexus 0.4.18 answers at http://localhost:3000\n');
          const check = join(localAppData, 'Elanous', 'setup-kit', 'check.json');
          writeFileSync(`${check}.tmp`, JSON.stringify({ checkedAt: '2026-12-26T00:00:00Z', rows: {
            WSL: ['OK', 'ready'], Ubuntu: ['OK', 'ready'], PowerShell: ['OK', 'ready'],
            Elanous: ['OK', 'Nexus 0.4.18 answers at http://localhost:3000'],
            Tools: ['OK', 'ready'], SignIn: ['OK', 'signed in'],
          }, base: [], it: [], blocked: [], complete: true }));
          renameSync(`${check}.tmp`, check);
          running = false;
        },
      });
      const result = await resumed.runKit({ ...run, mode: 'attach' });
      ctx.recorder.event('desktop.setup-complete', { result });
      assert.deepEqual(result.envCheck?.rows.find(row => row.id === 'Elanous'), {
        id: 'Elanous', status: 'OK', text: 'Nexus 0.4.18 answers at http://localhost:3000',
      });
      if (!result.ok || result.restartPending || running) {
        return { ok: false, diff: `Desktop setup did not finish after sign-in: ${JSON.stringify(result)}` };
      }
    }
    return { ok: true };
  },
}];
