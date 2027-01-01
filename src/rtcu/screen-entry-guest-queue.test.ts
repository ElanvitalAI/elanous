import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createScreenEntryService } from './screen-entry.js';

for (const mode of ['expiry', 'file', 'stop'] as const) test(`waiting guest job rechecks ${mode} before starting`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-queue-'));
  let now = 100, runs = 0;
  let started!: () => void, release!: () => void;
  const firstStarted = new Promise<void>(resolve => { started = resolve; });
  const firstFinish = new Promise<void>(resolve => { release = resolve; });
  const service = createScreenEntryService({ stateRoot: () => root, platform: () => 'darwin', now: () => now, approvalTtlMs: 5, stopHand: () => {},
    askModel: async () => JSON.stringify({ rows: [['Item', 'Total'], ['Apples', '12']] }),
    guest: { worker: { start: async (kind: string) => {
      if (kind === 'prepare') return { ok: true, value: { ok: true, vm: 'vm', name: 'Work PC' } };
      runs++; started(); await firstFinish; return { ok: false, message: 'finished' };
    } } as never },
  });
  const first = { sessionId: 'one', isLocalDesktop: true, isOperator: true };
  const second = { ...first, sessionId: 'two' };
  const params = { app: 'Excel', say: 'on the virtual PC, write Item Total Apples 12 as a table and save C:\\work\\sales.xlsx' };
  try {
    const a = await service.prepare(first, params), b = await service.prepare(second, params);
    if (!a.ok || !b.ok) throw Error('prepare failed');
    const front = service.run(first, { ...params, approvalId: a.approvalId, planHash: a.planHash, rows: a.cells.rows });
    await firstStarted;
    const waiting = service.run(second, { ...params, approvalId: b.approvalId, planHash: b.planHash, rows: b.cells.rows });
    await Promise.resolve();
    expect(runs).toBe(1);
    if (mode === 'expiry') now = 105;
    if (mode === 'file') { mkdirSync(dirname(b.file), { recursive: true }); writeFileSync(b.file, 'changed'); }
    if (mode === 'stop') await service.stop(second);
    release();
    await front;
    expect(await waiting).toMatchObject({ ok: false, reason: mode === 'expiry' ? 'approval_expired' : mode === 'file' ? 'file_exists' : 'stopped' });
    expect(runs).toBe(1);
    if (mode === 'file') expect(readFileSync(b.file, 'utf8')).toBe('changed');
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});
