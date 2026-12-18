import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './app-build-sandbox-tmpdir-canonical.js';

test('symlinked build scratch: one real HOME/TMPDIR/profile path, real sandbox 0 EPERM on macOS', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 120_000);
