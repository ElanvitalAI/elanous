// GOAL-POST-LAND-CORE-60153-PROOF — Company PostgreSQL test fails as unmeasured when MEMBER_DB_TEST_URL is missing
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

function runCompanyGate(cmd: string[], memberDbTestUrl: string | undefined) {
  const env = { ...process.env };
  if (memberDbTestUrl === undefined) delete env.MEMBER_DB_TEST_URL;
  else env.MEMBER_DB_TEST_URL = memberDbTestUrl;
  const res = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd: process.cwd(),
    env,
    encoding: 'utf8',
    timeout: 20_000,
  });
  return {
    status: res.status,
    output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-60153-PROOF',
    title: 'Company PostgreSQL test fails as unmeasured when MEMBER_DB_TEST_URL is missing',
    async run(ctx) {
      // C1: The normal deterministic test entry point must fail when MEMBER_DB_TEST_URL is missing (not pass with skipped tests).
      const det = runCompanyGate(['bun', 'run', 'scripts/test-deterministic.ts', 'proprietary/members/pg/company.test.ts'], undefined);
      assert.notEqual(det.status, 0, `C1: deterministic test entry point must fail without MEMBER_DB_TEST_URL, got status=${det.status}\n${det.output}`);
      assert.equal(det.output.includes('MEMBER_DB_TEST_URL is not set'), true, `C1: expected unmeasured DB error in output\n${det.output}`);
      assert.equal(/\bskip\b/.test(det.output), false, `C1: company tests must not be skipped when unmeasured\n${det.output}`);

      // U1: Direct bun test without MEMBER_DB_TEST_URL reproduces #60153 failure (exits non-zero instead of 18 skip / 0 fail).
      const direct = runCompanyGate(['bun', 'test', 'proprietary/members/pg/company.test.ts'], undefined);
      assert.notEqual(direct.status, 0, `U1: direct bun test must fail without MEMBER_DB_TEST_URL, got status=${direct.status}\n${direct.output}`);
      assert.equal(direct.output.includes('MEMBER_DB_TEST_URL is not set'), true, `U1: expected unmeasured DB error\n${direct.output}`);
      assert.equal(/\bskip\b/.test(direct.output), false, `U1: company tests must not be skipped\n${direct.output}`);

      // E1: With MEMBER_DB_TEST_URL configured (unreachable synthetic PG), tests enter freshMemberDb() and expose DB init failure rather than skipping.
      const configured = runCompanyGate(['bun', 'test', 'proprietary/members/pg/company.test.ts'], 'postgres://postgres@127.0.0.1:1/postgres');
      assert.notEqual(configured.status, 0, `E1: unreachable PostgreSQL must fail DB initialization, got status=${configured.status}\n${configured.output}`);
      assert.equal(configured.output.includes('MEMBER_DB_TEST_URL is not set'), false, `E1: configured URL should not report missing env\n${configured.output}`);
      assert.equal(/\bskip\b/.test(configured.output), false, `E1: configured URL must not skip company tests\n${configured.output}`);

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
      ctx.recorder.event('post-land-core-60153', {
        c1DeterministicStatus: det.status,
        u1DirectStatus: direct.status,
        e1ConfiguredStatus: configured.status,
      });
      return { ok: true };
    },
  },
];
