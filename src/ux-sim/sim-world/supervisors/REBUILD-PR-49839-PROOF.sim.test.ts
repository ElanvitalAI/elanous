import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REBUILD-PR-49839-PROOF.js';

test('guardian reconciles liveness while preserving exclusions', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: tmpdir() } as SimWorldScenarioContext)).toEqual({ ok: true });
});
