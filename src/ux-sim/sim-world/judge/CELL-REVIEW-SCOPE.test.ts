import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertNotTestWritingOps, EXTRA_OPS_ROOTS_ENV, isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { simWorldScenarios } from './CELL-REVIEW-SCOPE.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const protectedParent of [true, false]) test(`cell scope reaches the command and judge with ${protectedParent ? 'protected mission' : 'ordinary'} TMPDIR`, async () => {
  const parent = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'cell-scope-parent-'));
  const universeRoot = join(parent, 'universe'); mkdirSync(universeRoot);
  const changes = { TMPDIR: universeRoot, ELANOUS_CONFIG_DIR: join(parent, 'config'),
    [EXTRA_OPS_ROOTS_ENV]: [process.env[EXTRA_OPS_ROOTS_ENV], ...(protectedParent ? [parent] : [])].filter(Boolean).join(':') };
  const previous = Object.fromEntries(Object.keys(changes).map(key => [key, process.env[key]]));
  let fixtureRoot: string | undefined;
  let results = 0;
  try {
    Object.assign(process.env, changes);
    if (protectedParent) {
      expect(isInsideOpsRoot(universeRoot)).toBe(true);
      expect(() => assertNotTestWritingOps(join(universeRoot, 'release/features.sqlite'), 'write fixture board')).toThrow('refused');
    }
    const recorder = { event(kind: string, data?: Record<string, unknown>) {
      if (kind === 'cell-scope.fixture-root') fixtureRoot = String(data?.root);
      if (kind === 'cell-scope.result') results++;
    } };
    const outcome = await simWorldScenarios[0]!.run({ world: 'judge', scenarioId: 'CELL-REVIEW-SCOPE', seed: 1, engine: 'graph',
      universeRoot, recorder } as SimWorldScenarioContext);
    expect(outcome).toEqual({ ok: true });
    expect(results).toBeGreaterThan(0);
    expect(fixtureRoot).toBeDefined();
    expect(isInsideOpsRoot(fixtureRoot!)).toBe(false);
    if (!protectedParent) expect(fixtureRoot!.startsWith(universeRoot + '/')).toBe(true);
    expect(existsSync(fixtureRoot!)).toBe(false);
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000); // 출처: CELL-REVIEW-COMMAND.test.ts uses this deadline for a complete shipped-CLI scenario.
