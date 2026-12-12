import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { createWindowsHost } from '../../../../apps/desktop/src/first-run-win.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45594-PROOF',
  title: 'Windows first-run log generations and existing outcomes',
  async run(ctx) {
    const policy = firstRunPolicy();
    const ready = 'elanous-ready 0.4.10';
    const stale = 'elanous-ready stale';
    const cases = [
      { id: 'short-replacement', mode: 'user' as const, initial: `${'old output\r\n'.repeat(30)}${stale}\r\n`, next: `${ready}\r\n`, action: 'replace', expected: { ok: true, restartPending: false }, expectedLine: ready },
      { id: 'long-replacement', mode: 'user' as const, initial: `old\r\n${stale}\r\n`, next: `${'new output\r\n'.repeat(100)}${ready}\r\n`, action: 'replace', expected: { ok: true, restartPending: false }, expectedLine: ready },
      { id: 'append-success', mode: 'user' as const, initial: 'old output\r\n', next: `${ready}\r\n`, action: 'append', expected: { ok: true, restartPending: false }, expectedLine: ready },
      { id: 'stale-not-success', mode: 'user' as const, initial: `${stale}\r\n`, next: 'installation stopped\r\n', action: 'append', expected: { ok: false, restartPending: false, detail: 'installation stopped' }, expectedLine: 'installation stopped' },
      { id: 'attach-completed', mode: 'attach' as const, initial: `Elanous lab setup\r\n${ready}\r\n`, next: '', action: 'attach', expected: { ok: true, restartPending: false }, expectedLine: ready },
    ];
    const mismatches: string[] = [];
    for (const scene of cases) {
      const localAppData = join(ctx.universeRoot, scene.id);
      const kitDir = join(localAppData, 'Elanous', 'setup-kit');
      const log = join(kitDir, policy.windowsKit.logFile);
      mkdirSync(kitDir, { recursive: true });
      writeFileSync(log, scene.initial);
      const lines: string[] = [];
      const host = createWindowsHost({ policy, localAppData, sleep: async () => {}, resumeRunning: async () => false,
        launchKit: async () => {
          if (scene.action === 'replace') writeFileSync(log, scene.next);
          else if (scene.action === 'append') appendFileSync(log, scene.next);
          return { code: 0, declined: false };
        },
      });
      const result = await host.runKit({ mode: scene.mode, onLine: line => lines.push(line), onProgress: () => {} });
      const matched = JSON.stringify(result) === JSON.stringify(scene.expected) && lines.includes(scene.expectedLine) && !lines.includes(stale);
      ctx.recorder.event('desktop.windows-kit-generation', { case: scene.id, result, lines, matched });
      if (!matched) mismatches.push(`${scene.id}: ${JSON.stringify({ result, lines })}`);
    }
    return mismatches.length ? { ok: false, reason: 'Windows kit log generation contract differs', diff: mismatches.join('\n') } : { ok: true };
  },
}];
