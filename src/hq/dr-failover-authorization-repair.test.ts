import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');

test.each(['missing token', 'wrong token', 'broken alternate policy'])('%s refuses before probes and writes', (kind) => {
  const home = mkdtempSync(join(tmpdir(), 'dr-auth-'));
  const alternate = join(home, 'broken.yaml');
  writeFileSync(alternate, 'broken: [yaml\n');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'bun-home-')), DOOR_HOME: home, ELANOUS_STATE_DIR: join(home, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  const before = readdirSync(home);
  if (kind === 'missing token') delete env.DR_FAILOVER_CONFIRM;
  else env.DR_FAILOVER_CONFIRM = kind === 'wrong token' ? 'wrong' : 'TRANSFER';
  const result = Bun.spawnSync(['bun', 'src/hq/dr-failover-door.test-fixture.ts', 'start', '--apply', '--door-policy', alternate], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
  const expected = kind === 'broken alternate policy' ? 1 : 3;
  expect(result.exitCode === expected && JSON.stringify(readdirSync(home)) === JSON.stringify(before),
    `${kind} expected rc=${expected} and no writes, observed rc=${result.exitCode} files=${JSON.stringify(readdirSync(home))}`).toBe(true);
});
