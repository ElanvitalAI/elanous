import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertNotTestWritingOps, EXTRA_OPS_ROOTS_ENV, isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { simWorldScenarios } from './CELL-REVIEW-COMMAND.js';
import type { SimWorldScenarioContext } from '../types.js';

const cleanups: Array<() => void> = [];
const savedEnv = { ...process.env };
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

for (const protectedParent of [true, false]) test(`the shipped cell command works with ${protectedParent ? 'a protected mission' : 'an ordinary'} universe and inherited config`, async () => {
  const parent = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'cell-review-parent-'));
  const universeRoot = join(parent, 'universe'); mkdirSync(universeRoot);
  const changes = { TMPDIR: universeRoot, ELANOUS_CONFIG_DIR: join(parent, 'config'),
    [EXTRA_OPS_ROOTS_ENV]: [process.env[EXTRA_OPS_ROOTS_ENV], ...(protectedParent ? [parent] : [])].filter(Boolean).join(':') };
  cleanups.push(() => {
    rmSync(parent, { recursive: true, force: true });
  });
  let fixtureRoot: string | undefined;
  Object.assign(process.env, changes);
  if (protectedParent) {
    expect(isInsideOpsRoot(universeRoot)).toBe(true);
    expect(() => assertNotTestWritingOps(join(universeRoot, 'release/features.sqlite'), 'write fixture board')).toThrow('refused');
  }
  const recorder = { event(kind: string, data?: Record<string, unknown>) {
    if (kind === 'cell-command.fixture-root') fixtureRoot = String(data?.root);
  } };
  const out = await simWorldScenarios[0]!.run({ world: 'judge', scenarioId: 'CELL-REVIEW-COMMAND', seed: 1, engine: 'graph',
    universeRoot, recorder } as SimWorldScenarioContext);
  expect(out).toEqual({ ok: true });
  expect(fixtureRoot).toBeDefined();
  expect(isInsideOpsRoot(fixtureRoot!)).toBe(false);
  if (!protectedParent) expect(fixtureRoot!.startsWith(universeRoot + '/')).toBe(true);
  expect(existsSync(fixtureRoot!)).toBe(false);
}, 120_000);
