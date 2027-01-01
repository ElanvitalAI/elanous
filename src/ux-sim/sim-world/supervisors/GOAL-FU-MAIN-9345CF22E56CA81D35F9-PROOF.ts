import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const id = 'GOAL-FU-MAIN-9345CF22E56CA81D35F9-PROOF';
const testFile = 'src/ux-sim/sim-world/elan-organ/union-real-impl.test.ts';
const scenarioFile = 'src/ux-sim/sim-world/elan-organ/union-real-impl.ts';
const name = 'union real entry preserves remote CODE and publishes once';
const beforeSha = 'abc49f2ee2c671dee953d70b32e6c8db98610073';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Union fixture repair reproduces the main failure and passes the real entry',
  async run(ctx) {
    const scratch = join(ctx.universeRoot, 'union-repair-proof');
    try {
      mkdirSync(join(scratch, 'src'), { recursive: true });
      for (const entry of readdirSync(root)) {
        if (entry !== 'src') symlinkSync(join(root, entry), join(scratch, entry));
      }
      for (const entry of readdirSync(join(root, 'src'))) {
        if (entry !== 'ux-sim') symlinkSync(join(root, 'src', entry), join(scratch, 'src', entry));
      }
      cpSync(join(root, 'src/ux-sim'), join(scratch, 'src/ux-sim'), { recursive: true });
      const old = spawnSync('git', ['show', `${beforeSha}:${scenarioFile}`], { cwd: root, encoding: 'utf8', timeout: 30_000 });
      if (old.status !== 0 || !old.stdout) return { ok: false, reason: 'Cannot read the recorded main fixture', diff: old.stderr || String(old.error) };
      writeFileSync(join(scratch, scenarioFile), old.stdout);
      const env = { ...process.env };
      delete env.CLAUDECODE;
      delete env.AGENT;
      delete env.CI;
      const run = (cwd: string) => spawnSync(process.execPath, ['test', testFile], { cwd, encoding: 'utf8', timeout: 120_000, env });
      const before = run(scratch);
      const red = `${before.stdout ?? ''}\n${before.stderr ?? ''}`;
      if (before.error || before.status !== 1 || !red.includes(`(fail) ${name}`) || !red.includes('Member model mismatch: selected synthetic, answered fixture')) {
        ctx.recorder.event('union.repair.failure', { phase: 'before', status: before.status, error: before.error?.message ?? null, output: red.slice(-16000) });
        return { ok: false, reason: 'Recorded main failure did not reproduce', diff: red.slice(-4000) || String(before.error) };
      }
      const after = run(root);
      const green = `${after.stdout ?? ''}\n${after.stderr ?? ''}`;
      if (after.error || after.status !== 0 || !green.includes(`(pass) ${name}`) || !/\b[1-9]\d* pass\s+0 fail\b/.test(green)) {
        ctx.recorder.event('union.repair.failure', { phase: 'after', status: after.status, error: after.error?.message ?? null, output: green.slice(-16000) });
        return { ok: false, reason: 'Repaired focused test did not pass', diff: green.slice(-4000) || String(after.error) };
      }
      ctx.recorder.event('union.repair', { before: 'red', after: 'green', beforeSha });
      return { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
