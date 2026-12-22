import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promoteCarryScene } from './subagent-promote-carry.js';

for (const kind of ['saved', 'nothing-saved', 'again'] as const) test(`promoted goal: ${kind}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'promote-carry-'));
  try { expect(promoteCarryScene(root, kind)).toMatchObject({ ok: true }); } finally { rmSync(root, { recursive: true, force: true }); }
});
