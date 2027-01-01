import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './promise-kept-weave-edge-fallback.js';
import type { SimWorldScenarioContext } from '../types.js';

test('PROMISE-KEPT-WEAVE-EDGE-FALLBACK (seeds 1–3; 수정 제거 시 재현)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'weave-edge-fallback-'));
  try {
    for (const seed of [1, 2, 3]) {
      const ctx = { seed, universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
