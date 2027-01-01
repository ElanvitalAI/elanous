import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export function runProof(root: string, source = join(import.meta.dir, '../../../worker/pre-push-hook.ts')): string | null {
  const dir = mkdtempSync(join(root, 'repair-63837-'));
  try {
    const hook = join(dir, 'hook'), bin = join(dir, 'bin');
    mkdirSync(hook); mkdirSync(bin);
    copyFileSync(source, join(hook, 'check.ts'));
    const base = 'a'.repeat(40), target = 'b'.repeat(40), head = 'c'.repeat(40);
    writeFileSync(join(hook, 'settings.json'), JSON.stringify({ fileCap: 60, extraFiles: 3, errors: 5, repairs: 5, ratchetGuides: {}, repairRemote: 'origin', gitLocationEnvKeys: [] }));
    writeFileSync(join(hook, 'repair-base'), base); writeFileSync(join(hook, 'repair-head'), target);
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, 'git'), 0o755);
    const run = spawnSync(process.execPath, [join(hook, 'check.ts')], { cwd: dir, encoding: 'utf8', input: `local ${head} refs/heads/proposal\n`, env: { ...process.env, PATH: bin + ':' + process.env.PATH } });
    if (run.status !== 1) return `expected refusal, got ${run.status}: ${run.stderr}`;
    const feedback = JSON.parse(readFileSync(join(hook, 'feedback'), 'utf8')) as { message: string; retry: boolean };
    if (!feedback.retry || !feedback.message.includes(`(${base}). Restore this base to the proposed head's history`) || !feedback.message.includes('keep the repair target in the history too.') || !feedback.message.includes(`pinned base ${base}`) || !feedback.message.includes('merge that base into the repair before retrying')) return `missing combined recovery guidance: ${feedback.message}`;
    return null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63837-PROOF', title: 'A stale repair gets both recovery instructions',
  async run(ctx) {
    const failure = runProof(ctx.universeRoot);
    if (failure) return { ok: false, reason: failure, diff: failure };
    ctx.recorder.event('repair-refusal-guidance', { refused: true });
    return { ok: true };
  },
}];
