import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const FILE = 'src/version/cli-reads-its-own-version.test.ts';
const BASE = 'cca2e24f6199f81e4cf5d83ab07105cbee19cc67';
const NAME = 'CLI-READS-ITS-OWN-VERSION > the new CLI under a run of the old version reads its own files';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-ECBCA6F871719A680743-PROOF',
  title: 'Version-root test passes with the repair and fails without it',
  async run(ctx) {
    const beforeFile = join(ROOT, 'src/version', `.fu-main-${randomUUID()}.test.ts`);
    const show = spawnSync('git', ['show', `${BASE}:${FILE}`], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
    if (show.status !== 0 || !show.stdout) return simWorldFailure(`git show failed: ${show.error ?? show.stderr}`, 'Baseline unavailable');
    try {
      writeFileSync(beforeFile, show.stdout, { flag: 'wx' });
      const run = (file: string) => {
        const r = spawnSync('bun', ['test', file], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 });
        return { status: r.status, signal: r.signal, error: r.error?.message, output: (r.stdout ?? '') + (r.stderr ?? '') };
      };
      const repaired = run(FILE);
      const removed = run(beforeFile);
      ctx.recorder.event('fu-main-test-output', { base: BASE, repaired, removed });
      const ok = repaired.status === 0 && /\b3 pass\b/.test(repaired.output) && /\b0 fail\b/.test(repaired.output)
        && removed.status === 1 && /\b1 pass\b/.test(removed.output) && /\b2 fail\b/.test(removed.output)
        && removed.output.includes(`(fail) ${NAME}`);
      return ok ? { ok: true } : simWorldFailure(JSON.stringify({ repaired, removed }), 'Version-root proof did not match the measured test results');
    } finally { rmSync(beforeFile, { force: true }); }
  },
}];
