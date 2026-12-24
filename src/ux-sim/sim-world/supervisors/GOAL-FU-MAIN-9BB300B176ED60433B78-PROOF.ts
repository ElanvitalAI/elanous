// Run the actual REPL test on the recorded main, current checkout, and a repair-removed copy.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const baseline = 'e7e40609bbb925d8d279cab6bd22896cb955f8f4';
const file = 'src/repl/seat-turn-context-entry.test.ts';
const name = 'real JSONL REPL sends the current owned signal in its model request';
const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-9BB300B176ED60433B78-PROOF',
  title: 'REPL owned signal: main failure, repair and removed repair',
  async run({ recorder }) {
    const scratch = mkdtempSync(join(tmpdir(), 'repl-proof-'));
    try {
      const original = spawnSync('git', ['show', `${baseline}:${file}`], { cwd: root, encoding: 'utf8', timeout: 30000 });
      if (original.status !== 0) return { ok: false, reason: 'Cannot read recorded main test', diff: original.stderr || String(original.error) };
      const current = readFileSync(join(root, file), 'utf8');
      const marker = "owner: 'OP', coordinator: 'OP', detail:";
      if (!current.includes(marker)) return { ok: false, reason: 'Repair marker missing', diff: `Expected test to include ${marker}; marker was absent` };
      const repl = join(scratch, 'repl'); mkdirSync(repl);
      symlinkSync(join(root, 'src/kit'), join(scratch, 'kit'), 'dir');
      symlinkSync(join(root, 'src/repl/seat-turn-context-entry.driver.ts'), join(repl, 'seat-turn-context-entry.driver.ts'));
      const copied = join(repl, 'seat-turn-context-entry.test.ts');
      const bin = join(scratch, 'bin'); mkdirSync(bin);
      writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      const run = (target: string) => {
        const result = spawnSync('bun', ['test', target], { cwd: root, encoding: 'utf8', timeout: 90000, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` } });
        return { status: result.status, output: (result.stdout ?? '') + (result.stderr ?? ''), error: result.error?.message ?? null };
      };
      writeFileSync(copied, original.stdout);
      const before = run(copied);
      const after = run(join(root, file));
      writeFileSync(copied, current.replace(marker, "owner: 'OP', detail:"));
      const removed = run(copied);
      recorder.event('repl.recovery-proof', { baseline, before, after, removed });
      const red = (r: typeof before) => r.status !== null && r.status !== 0 && !r.error && r.output.includes(`(fail) ${name}`) && /0 pass\s+1 fail/.test(r.output);
      const green = after.status === 0 && !after.error && /1 pass\s+0 fail/.test(after.output) && /Ran 1 test across 1 file/.test(after.output);
      return red(before) && green && red(removed) ? { ok: true } : { ok: false, reason: 'REPL recovery evidence did not match', diff: JSON.stringify({ before, after, removed }) };
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  },
}];
