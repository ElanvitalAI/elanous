import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './cell-door-proof-scaffold.js';
import type { SimWorldScenarioContext } from '../types.js';

test('cell door simulation exercises and records each filesystem refusal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-door-fault-test-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      seed: 17, universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.filter(e => e.kind === 'sup:cell-door-fault').map(e => e.data)).toEqual([
      { fault: 'contract-read', exitCode: 2, diagnostic: 'ENOENT' },
      { fault: 'scene-read', exitCode: 2, diagnostic: 'EISDIR' },
      { fault: 'contract-write', exitCode: 2, diagnostic: 'ENOENT' },
      { fault: 'scaffold-write', exitCode: 2, diagnostic: 'ENOTDIR' },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
