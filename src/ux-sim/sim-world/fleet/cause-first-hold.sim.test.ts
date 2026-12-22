import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { causeFirstCases, causeFirstOk, causeFirstScene } from './cause-first-hold.js';

for (const [on, paused, , title] of causeFirstCases) test(title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'cause-first-'));
  try { const r = await causeFirstScene(root, on, paused); expect({ ...r, ok: causeFirstOk(r, on, paused) }).toMatchObject({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
