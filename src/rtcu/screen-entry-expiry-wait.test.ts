import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreenEntryService } from './screen-entry.js';

test('approval expiring during scope lookup never dispatches and requires a new yes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'screen-expiry-'));
  let now = 100, wait = false, calls = 0;
  let release!: (value: never) => void;
  const service = createScreenEntryService({
    stateRoot: () => root, platform: () => 'darwin', now: () => now, approvalTtlMs: 5,
    scopeFor: async () => wait ? new Promise<never>(resolve => { release = resolve; }) : ({} as never),
    spawnHelper: () => { calls++; return ({ windowsInput: async () => ({ hwnd: '1', pid: 7, startedAt: '2026-12-22T00:00:00Z', title: 'note.txt' }), dispose: async () => {} }) as never; },
  });
  const ctx = { sessionId: 'one', isLocalDesktop: true, isOperator: true };
  const params = { app: 'editor', say: 'type "hello"' };
  try {
    const prepared = await service.prepare(ctx, params);
    if (!prepared.ok) throw Error(prepared.message);
    calls = 0;
    wait = true;
    const running = service.run(ctx, { ...params, approvalId: prepared.approvalId, planHash: prepared.planHash });
    now = 105;
    release({} as never);
    expect(await running).toEqual({ ok: false, reason: 'approval_expired', message: 'Screen approval expired. Ask again to run it.' });
    expect(await service.run(ctx, { ...params, approvalId: prepared.approvalId, planHash: prepared.planHash })).toMatchObject({ ok: false, reason: 'approval_invalid' });
    expect(calls).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
