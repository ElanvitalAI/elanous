import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../scenario.js';

const name = '헬퍼를 안 거친 기동 지점이 스냅샷과 정확히 같다';
const file = 'src/ux-sim/sim-world/fleet/capsule-e2e-chain.ts';
const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-C7687ABE8555-PROOF',
  title: 'The spawn ratchet rejects restoration of the historical bypass',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'entry-ratchet-proof-'));
    try {
      const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--no-hardlinks', root, dir], { encoding: 'utf8' });
      if (clone.status !== 0) return { ok: false, diff: `Clone failed: ${clone.stderr || clone.error?.message}` };
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
      const run = () => spawnSync('bun', ['test', 'test/rules-contract.test.ts', '--test-name-pattern', name], { cwd: dir, encoding: 'utf8' });
      const green = run();
      const historical = spawnSync('git', ['show', 'c7687abe855543c7d9941dda40e9ae50005af166:' + file], { cwd: root, encoding: 'utf8' });
      if (historical.status !== 0 || !historical.stdout.includes('spawnSync(process.execPath')) return { ok: false, diff: `Historical bypass unavailable: ${historical.stderr}` };
      writeFileSync(join(dir, file), historical.stdout);
      const red = run();
      const greenOutput = green.stdout + green.stderr;
      const redOutput = red.stdout + red.stderr;
      ctx.recorder.event('entry-ratchet.proof', { greenStatus: green.status, redStatus: red.status });
      if (green.status !== 0 || !/\b1 pass\b/.test(greenOutput) || !/\b0 fail\b/.test(greenOutput)) return { ok: false, diff: `Fixed ratchet did not pass: ${greenOutput}` };
      if (red.status !== 1 || !redOutput.includes(name) || !redOutput.includes('src/ux-sim/sim-world/fleet/capsule-e2e-chain.ts') || !/\b0 pass\b/.test(redOutput) || !/\b1 fail\b/.test(redOutput))
        return { ok: false, diff: `Historical bypass did not produce the expected failure: ${redOutput}` };
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
