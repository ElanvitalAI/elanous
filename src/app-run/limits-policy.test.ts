import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAppRequestLimits, parseAppLimitPolicy } from './limits.js';

test('shipped request policy bounds the real limiter and rejects malformed policy', () => {
  const text = readFileSync(new URL('../../graphs/policies/app-request-limits.yaml', import.meta.url), 'utf8');
  // source: #64476
  expect(parseAppLimitPolicy(text)).toEqual({ visitorPerMinute: 60, appPerMinute: 600, maxVisitors: 10000 });
  expect(() => parseAppLimitPolicy('')).toThrow();
  expect(() => parseAppLimitPolicy('version: 1\nvisitorPerMinute: 0\nappPerMinute: 600\nmaxVisitors: 10000')).toThrow();
  expect(() => parseAppLimitPolicy('version: 1\nvisitorPerMinute: 60\nappPerMinute: 600')).toThrow();
  expect(() => parseAppLimitPolicy('version: 2\nvisitorPerMinute: 60\nappPerMinute: 600\nmaxVisitors: 10000')).toThrow();
  const limits = createAppRequestLimits(() => 1000);
  for (let i = 0; i < 60; i++) expect(limits.check('app', 'visitor').allowed).toBe(true);
  expect(limits.check('app', 'visitor')).toEqual({ allowed: false, retryAfterSeconds: 59 });
});

test('runtime root policy controls the real limiter and missing policy fails closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-limit-runtime-'));
  const dir = join(root, 'graphs', 'policies');
  const file = join(dir, 'app-request-limits.yaml');
  const moduleUrl = pathToFileURL(join(import.meta.dir, 'limits.ts')).href;
  const script = `import { createAppRequestLimits } from ${JSON.stringify(moduleUrl)}; const limits = createAppRequestLimits(() => 1000); console.log(JSON.stringify([limits.check('app', 'visitor'), limits.check('app', 'visitor')]));`;
  const run = () => spawnSync(process.execPath, ['-e', script], { env: { ...process.env, ELANOUS_RUNTIME_ROOT: root }, encoding: 'utf8' });
  try {
    mkdirSync(dir, { recursive: true });
    // source: #64476 — deliberately distinct from the shipped policy to prove the resource root is used.
    writeFileSync(file, 'version: 1\nvisitorPerMinute: 1\nappPerMinute: 2\nmaxVisitors: 3\n');
    const loaded = run();
    expect(loaded.status).toBe(0);
    expect(JSON.parse(loaded.stdout)).toEqual([{ allowed: true }, { allowed: false, retryAfterSeconds: 59 }]);
    rmSync(file);
    expect(run().status).not.toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
