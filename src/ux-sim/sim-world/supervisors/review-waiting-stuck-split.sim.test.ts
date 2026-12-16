import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './review-waiting-stuck-split.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

for (const s of simWorldScenarios) {
  test(`REVIEW-WAITING-STUCK-SPLIT scene ${s.id}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'rw-stuck-')); roots.push(universeRoot);
    const out = await s.run({ universeRoot, seed: 0 } as Parameters<typeof s.run>[0]);
    expect(out).toEqual({ ok: true });
  });
}
