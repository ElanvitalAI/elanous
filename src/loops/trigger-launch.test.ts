import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchWithState, simWorldScenarios } from '../ux-sim/sim-world/supervisors/goal-case-repair-67fc1a3d-3648-1-proof.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function root() { const dir = mkdtempSync(join(tmpdir(), 'trigger-status-')); roots.push(dir); return dir; }

test('reasonless non-done graph status and last node survive on the launch', async () => {
  const row = await launchWithState(root(), { status: 'budget-exceeded', path: ['start', 'status'] });
  expect(row?.status).toBe('failed');
  expect(row?.error).toBe('budget-exceeded: ended at status');
});

test('SimKit scene itself passes through the launch state-to-error path', async () => {
  const outcome = await simWorldScenarios[0]!.run({ universeRoot: root() } as never);
  expect(outcome).toEqual({ ok: true });
});

test('explicit reason, status, and last node survive on the launch', async () => {
  const row = await launchWithState(root(), { status: 'paused', reason: 'approval required', path: ['start', 'review'] });
  expect(row?.status).toBe('failed');
  expect(row?.error).toBe('paused: approval required; ended at review');
});
