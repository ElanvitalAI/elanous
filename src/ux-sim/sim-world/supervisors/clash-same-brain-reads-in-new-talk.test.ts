import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clash-same-brain-reads-in-new-talk.js';

test('with no other free brain the solver reads its answer in a new conversation and the row says who read', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clash-same-brain-'));
  try {
    const out = await simWorldScenarios[0]!.run({ universeRoot, seed: 1, recorder: { event() {} } } as never); // not-policy: one fixture seed
    expect(out).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 600_000); // not-policy: three small Git graphs with their tests on a shared check server
