// Exercise the real member test entry with unavailable and unreachable PostgreSQL.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cwd = fileURLToPath(new URL('../../../../', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMBER-DB-TESTS-NEED-A-DATABASE',
  title: 'Member database tests say why they cannot be measured',
  async run(ctx) {
    const run = (url: string) => {
      const result = spawnSync(process.execPath, ['test', 'proprietary/members/pg/company.test.ts'], {
        cwd, env: { ...process.env, MEMBER_DB_TEST_URL: url, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 60_000,
      });
      return { status: result.status, error: result.error, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
    };
    const none = run('');
    ctx.recorder.event('database-test', { case: 'unavailable', status: none.status });
    if (none.error || none.status !== 0 || !none.output.includes('not measured here: MEMBER_DB_TEST_URL is empty (PostgreSQL)') || !/^\s*18 skip\s*$/m.test(none.output) || !/^\s*0 fail\s*$/m.test(none.output) || !/^\s*1 pass\s*$/m.test(none.output))
      return simWorldFailure(`unavailable database must be skipped with its reason: ${none.output}`, 'unavailable');
    const silent = run('postgres://postgres@127.0.0.1:1/postgres');
    ctx.recorder.event('database-test', { case: 'unreachable', status: silent.status });
    if (silent.error || silent.status !== 1 || !silent.output.includes('ERR_POSTGRES_CONNECTION_REFUSED') || !/^\s*[1-9]\d* fail\s*$/m.test(silent.output))
      return simWorldFailure(`an unreachable configured database must fail: ${silent.output}`, 'unreachable');
    return { ok: true };
  },
}];
