import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cwd = fileURLToPath(new URL('../../../../', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-60459-PROOF',
  title: 'Vault regression check reports an unavailable database without pretending it passed',
  async run(ctx) {
    for (const [url, expectedStatus, expected] of [
      ['', 0, 'not measured here: MEMBER_DB_TEST_URL is empty'],
      ['postgres://postgres@127.0.0.1:1/postgres', 1, 'ERR_POSTGRES_CONNECTION_REFUSED'],
      ['postgres://postgres@db.example.invalid/postgres', 1, 'must be a PostgreSQL on 127.0.0.1'],
    ] as const) {
      const r = spawnSync(process.execPath, ['test', 'proprietary/members/pg/vault-files.test.ts'], {
        cwd, env: { ...process.env, MEMBER_DB_TEST_URL: url, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 60000,
      });
      const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
      ctx.recorder.event('vault-test', { url: url ? new URL(url).hostname : 'empty', status: r.status });
      if (r.error || r.status !== expectedStatus || !text.includes(expected)) return simWorldFailure(`vault check did not report the expected database state: ${text.slice(-1500)}`, 'vault gate');
    }
    return { ok: true };
  },
}];
