import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWaitLinesReasonGate } from '../../../../scripts/ratchets/wait-lines-reason.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-1B5C2EE0CA25152B785B1E78-PROOF',
  title: 'Reasoned waits preserve unrelated changes',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const dir = mkdtempSync(join(ctx.universeRoot, 'wait-proof-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const file = join(dir, 'src', 'worker.ts');
    const unrelated = join(dir, 'src', 'unrelated.ts');
    try {
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'Sim');
      git('config', 'user.email', 'sim@example.invalid');
      git('config', 'commit.gpgsign', 'false');
      mkdirSync(join(dir, 'src'));
      writeFileSync(file, 'export const worker = 1;\n');
      writeFileSync(unrelated, 'export const feature = "before";\n');
      git('add', 'src');
      git('commit', '-qm', 'fixture baseline');
      writeFileSync(unrelated, 'export const feature = "unrelated change";\n');
      writeFileSync(file, 'export const worker = 1;\nawait Bun.sleep(10);\n');
      const logs: string[] = [];
      const red = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: message => logs.push(message) });
      writeFileSync(file, 'export const worker = 1;\n// Allow the worker to settle before retrying.\nawait Bun.sleep(10);\n');
      const green = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: () => {} });
      const checks = {
        rejectsUnreasoned: red === 1 && logs.some(message => message.includes('src/worker.ts:2')),
        acceptsReasoned: green === 0,
        unrelatedIntact: readFileSync(unrelated, 'utf8') === 'export const feature = "unrelated change";\n',
      };
      ctx.recorder.event('wait-proof.checked', checks);
      return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
