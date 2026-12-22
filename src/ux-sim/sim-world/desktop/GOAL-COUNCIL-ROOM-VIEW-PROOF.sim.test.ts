import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-COUNCIL-ROOM-VIEW-PROOF.js';

test('council room scene exercises the real ledger and minutes entrypoints and catches every disabling mutation', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'council-room-proof-'));
  const mutations: string[] = [];
  const problems: unknown[] = [];
  const ctx = {
    universeRoot,
    recorder: {
      event(name: string, data: Record<string, unknown>) {
        if (name === 'council-room.real') problems.push(data.problems);
        if (name === 'council-room.mutation') {
          // 출처: #48880 scene contract requires each disabling mutation to produce at least one problem.
          expect(data.caught).toBeGreaterThan(0);
          mutations.push(String(data.name));
        }
      },
    },
  } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(problems).toEqual([[]]);
    expect(mutations).toEqual([
      'disabled room (always empty)',
      'redactor off',
      'speakers re-sorted',
      'invented meeting on empty ledger',
      'pointing off',
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
