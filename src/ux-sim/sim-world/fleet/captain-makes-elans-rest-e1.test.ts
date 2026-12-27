import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { simWorldScenarios } from './captain-makes-elans-rest-e1.js';
import type { SimWorldScenarioContext } from '../types.js';

test('E1 preserves both unreadable memory paths and the green expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-rest-e1-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const ctx = {
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContainEqual({ kind: 'captain-makes-elans-rest-e1', data: { continuedWithoutMemory: true, saidMemoryUnavailable: true } });
    expect(events.some(event => event.kind === 'unreadable-memory')).toBe(true);
    const row = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/fleet/captain-makes-elans-rest-e1.json'), 'utf8'));
    expect(row.entries['fleet/CAPTAIN-MAKES-ELANS-REST-E1'].expect).toBe('green');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('E1 runs on its simulated host even when the real host is saturated', () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-rest-loaded-'));
  try {
    const scene = pathToFileURL(join(import.meta.dir, 'captain-makes-elans-rest-e1.ts')).href;
    const script = `
      import { mock } from 'bun:test';
      import * as os from 'node:os';
      mock.module('node:os', () => ({ ...os, loadavg: () => [1000000, 1000000, 1000000] }));
      const { simWorldScenarios } = await import(${JSON.stringify(scene)});
      const result = await simWorldScenarios[0].run({ universeRoot: ${JSON.stringify(root)}, recorder: { event() {} } });
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    `;
    const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30_000 });
    expect(child.error?.message ?? null).toBe(null);
    expect({ status: child.status, stdout: child.stdout.trim() }).toEqual({ status: 0, stdout: '{"ok":true}' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 40_000);
