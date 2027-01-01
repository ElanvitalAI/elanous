import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

function runCritique(scriptPath: string, cwd: string, args: readonly string[]) {
  return spawnSync('zsh', [scriptPath, ...args], {
    cwd,
    env: { ...process.env, ELANOUS_REPO: process.cwd() },
    encoding: 'utf8',
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-2D227344-19086-1-REST-W5',
  title: 'critique-run.sh preserves command rc without mixing green-critic rc',
  async run(ctx) {
    const workDir = join(ctx.universeRoot, 'critique-run');
    mkdirSync(workDir, { recursive: true });
    const scriptPath = resolve(process.cwd(), 'scripts/webclone/loop/critique-run.sh');

    // C1: command exits 0 while green-critic flags suspicion (rc=1) -> wrapper must still exit 0.
    const suspiciousGreen = runCritique(scriptPath, workDir, [
      'sh',
      '-c',
      "printf '%s\\n' '✅ index.html   0칸 통과'; exit 0",
    ]);
    assert.equal(suspiciousGreen.status, 0, 'command rc 0 must be preserved when critic flags suspicion');
    assert.match(suspiciousGreen.stdout, /명령 rc=0 · 비평 rc=1/);
    assert.match(suspiciousGreen.stdout, /의심 1건/);

    // U1: command exits 3 while green-critic is clean (rc=0) -> wrapper must still exit 3.
    const cleanFailure = runCritique(scriptPath, workDir, [
      'sh',
      '-c',
      "printf '%s\\n' '✅ index.html   6칸 통과'; exit 3",
    ]);
    assert.equal(cleanFailure.status, 3, 'command rc 3 must be preserved when critic finds no suspicion');
    assert.match(cleanFailure.stdout, /명령 rc=3 · 비평 rc=0/);
    assert.match(cleanFailure.stdout, /의심 0건/);

    // E1: clean pass stays pinned (rc=0, critic rc=0) and missing command prints usage with rc=2.
    const cleanPass = runCritique(scriptPath, workDir, [
      'sh',
      '-c',
      "printf '%s\\n' '✅ index.html   6칸 통과'; exit 0",
    ]);
    assert.equal(cleanPass.status, 0, 'clean command rc 0 must stay 0');
    assert.match(cleanPass.stdout, /명령 rc=0 · 비평 rc=0/);

    const noArgs = runCritique(scriptPath, workDir, []);
    assert.equal(noArgs.status, 2, 'missing command argument must exit 2');

    ctx.recorder.event('critique-run-rc-preserved', {
      suspiciousGreenRc: suspiciousGreen.status,
      cleanFailureRc: cleanFailure.status,
      cleanPassRc: cleanPass.status,
      noArgsRc: noArgs.status,
    });
    return { ok: true };
  },
}];
