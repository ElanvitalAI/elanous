import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './weave-ops-run-on-canvas.js';

test('both operations canvas scenes and the expectation row survive the merge', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'weave-canvas-'));
  try {
    const entries = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/fleet/weave-ops-run-on-canvas.json'), 'utf8')).entries;
    expect(entries['fleet/WEAVE-OPS-RUN-ON-CANVAS'].expect).toBe('green');
    const events: string[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot, scenarioId: 'WEAVE-OPS-RUN-ON-CANVAS', recorder: { event: (name: string) => events.push(name) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContain('canvas.empty-record');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
