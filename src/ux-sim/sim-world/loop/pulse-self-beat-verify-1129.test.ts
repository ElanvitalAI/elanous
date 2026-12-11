import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './pulse-self-beat-verify-1129.js';

test('self and leader beats survive the real CLI and mailbox', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-beat-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot: root, recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    const observed = events[0] as Record<string, any>;
    expect(observed.window).toMatch(/^SYN-/);
    expect(JSON.parse(observed.self.stdout).id).toBe(JSON.parse(observed.duplicate.stdout).id);
    expect(observed.selfVerified.stdout).toContain(`#${JSON.parse(observed.self.stdout).id}→OP`);
    expect(observed.leaderVerified.stdout).toContain(`#${JSON.parse(observed.leaderOnly.stdout).id}→TC`);
    expect(observed.missing.exitCode).toBe(3);
    expect(observed.other.exitCode).toBe(3);
    expect(observed.wakeOnly.exitCode).toBe(3);
    expect(observed.writeFailed.exitCode).not.toBe(0);
    expect(observed.readFailed.exitCode).not.toBe(0);
    expect(observed.afterWriteFailure.exitCode).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
