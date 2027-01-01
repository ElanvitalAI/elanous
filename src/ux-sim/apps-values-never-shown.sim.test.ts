import { expect, test } from 'bun:test';
import { simCli } from './in-process-cli.js';

test('shipped scene keeps run logs, source snapshots and commit builds protected', () => {
  const env = { ...process.env };
  delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
  return simCli(['sim', 'run', 'nexus/APPS-VALUES-NEVER-SHOWN', '--cell', 'APPS-VALUES-NEVER-SHOWN'], {
    mode: 'spawn', allowPaths: [['sim', 'run']], env, timeoutMs: 120_000,
  }).then(run => {
  const result = { ...run, status: run.exitCode, error: undefined };
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const output = result.stdout + result.stderr;
  for (const seed of [1, 2, 3]) {
    expect(output).toContain(`PASS APPS-VALUES-NEVER-SHOWN seed ${seed}`);
  }
  expect(output).not.toContain('unprotected');
  expect(result.stdout).toContain('GREEN nexus:nexus/APPS-VALUES-NEVER-SHOWN');
  });
}, 150_000);
