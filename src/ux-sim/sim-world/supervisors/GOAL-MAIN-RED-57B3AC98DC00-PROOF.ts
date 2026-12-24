import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../scenario.js';

const name = '두 thin 후보의 .md 링크 합집합이 진입 파일의 모든 .md 링크 대상을 포함한다';
const link = '| 운영의 북극성 (👑 12-23) | [열기](../conductor/OPERATING-NORTH-STAR.md) |';
const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-57B3AC98DC00-PROOF',
  title: 'The entry-link ratchet rejects removal of the north-star candidate link',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'entry-ratchet-proof-'));
    try {
      const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--no-hardlinks', root, dir], { encoding: 'utf8' });
      if (clone.status !== 0) return { ok: false, diff: `Clone failed: ${clone.stderr || clone.error?.message}` };
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
      const run = () => spawnSync('bun', ['test', 'test/rules-contract.test.ts', '--test-name-pattern', name], { cwd: dir, encoding: 'utf8' });
      const green = run();
      const candidate = join(dir, 'docs/manual/ENTRY-thin-candidate-AGENTS.md');
      const text = readFileSync(candidate, 'utf8');
      if (text.split(link).length !== 2) return { ok: false, diff: 'Expected exactly one north-star candidate link' };
      writeFileSync(candidate, text.replaceAll('../conductor/OPERATING-NORTH-STAR.md', '../conductor/CONDUCTOR.md'));
      const red = run();
      const greenOutput = green.stdout + green.stderr;
      const redOutput = red.stdout + red.stderr;
      ctx.recorder.event('entry-ratchet.proof', { greenStatus: green.status, redStatus: red.status });
      if (green.status !== 0 || !/\b1 pass\b/.test(greenOutput) || !/\b0 fail\b/.test(greenOutput)) return { ok: false, diff: `Fixed ratchet did not pass: ${greenOutput}` };
      if (red.status !== 1 || !redOutput.includes(name) || !redOutput.includes('OPERATING-NORTH-STAR.md') || !/\b0 pass\b/.test(redOutput) || !/\b1 fail\b/.test(redOutput))
        return { ok: false, diff: `Removed link did not produce the expected failure: ${redOutput}` };
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
