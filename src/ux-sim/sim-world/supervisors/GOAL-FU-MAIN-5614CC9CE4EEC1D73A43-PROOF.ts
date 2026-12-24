import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-5614CC9CE4EEC1D73A43-PROOF';
const repo = resolve(import.meta.dir, '../../../..');
const relative = 'scripts/release-loop/login-session.test.ts';
const name = 'the real signing check, started outside the login session, signs in the job, in the release folder, and brings the result back';
const fixed = "['eln', 'security', 'security', 'security', 'codesign']";
const original = "['eln', 'security', 'security', 'codesign']";

function runTest(file: string) {
  const result = spawnSync(process.execPath, ['test', file], {
    cwd: repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' },
  });
  assert.equal(result.error, undefined, `test could not run: ${result.error}`);
  assert.equal(result.signal, null, `test interrupted: ${result.signal}`);
  return { status: result.status, output: (result.stdout ?? '') + (result.stderr ?? '') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Login-session signing test is red without its corrected expectation and green with it',
  async run(ctx) {
    const sourceDir = join(repo, 'scripts/release-loop');
    const source = readFileSync(join(repo, relative), 'utf8');
    assert.equal(source.split(fixed).length, 2, 'expected exactly one corrected signing sequence');
    const scratch = join(ctx.universeRoot, 'login-session-mutation');
    mkdirSync(scratch, { recursive: true });
    for (const entry of readdirSync(sourceDir)) {
      if (entry !== 'login-session.test.ts') symlinkSync(join(sourceDir, entry), join(scratch, entry));
    }
    const mutant = join(scratch, 'login-session.test.ts');
    writeFileSync(mutant, source.replace(fixed, original));
    const before = runTest(mutant);
    assert.equal(before.status, 1, before.output);
    assert.match(before.output, /\b9 pass\b/);
    assert.match(before.output, /\b1 fail\b/);
    assert.ok(before.output.includes(`(fail) ${name}`), before.output);
    const after = runTest(join(repo, relative));
    assert.equal(after.status, 0, after.output);
    assert.match(after.output, /\b10 pass\b/);
    assert.match(after.output, /\b0 fail\b/);
    ctx.recorder.event('login-session.recovery', { before: '9 pass / 1 fail', after: '10 pass / 0 fail', name });
    return { ok: true };
  },
}];
