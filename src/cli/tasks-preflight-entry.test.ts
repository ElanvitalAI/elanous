import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';
import { simWorldScenarios } from '../ux-sim/sim-world/ops/fu-main-2037c73d2bf175a00c13.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('the real CLI exposes tasks preflight', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tasks-preflight-entry-'));
  try {
    const result = await simCli(['tasks', 'preflight', '--help'], {
      mode: 'spawn', allowPaths: [['tasks', 'preflight']], stateRoot: root,
      env: { HOME: root }, timeoutMs: 50_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: elanous tasks preflight [options]');
    expect(result.stdout).toContain('--evidence <path>');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('the recovery scenario runs its real focused registration test', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'tasks-recovery-scenario-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('focused-test');
    expect((events[0]!.data as { status: number }).status).toBe(0);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 90_000);
