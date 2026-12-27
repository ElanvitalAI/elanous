import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-two-versions.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-two-versions-'));
  try {
    expect(await scene.run({ universeRoot, seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true }); // not-policy: one fixture seed
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000); // not-policy: small Git graphs on a shared check server
