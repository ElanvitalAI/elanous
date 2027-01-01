import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-63267-proof.js';

test('waiting repairs resume after completion or expiry with the present head red', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63267-'));
  const events: Array<{ kind: string; data: any }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as any);
    expect(result).toEqual({ ok: true });
    const observed = events.find(event => event.kind === 'waiting-repairs')!.data;
    expect(observed.held).toBe(true);
    expect(observed.afterDone).toBe(true);
    expect(observed.beforeExpiry).toBe(true);
    expect(observed.afterExpiry).toBe(true);
    expect(observed.doneLaunches).toHaveLength(1);
    expect(observed.expiredLaunches).toHaveLength(1);
    expect(observed.doneLaunches[0]).toContain('test/new.test.ts > current failure');
    expect(observed.expiredLaunches[0]).toContain('test/new.test.ts > current failure');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
