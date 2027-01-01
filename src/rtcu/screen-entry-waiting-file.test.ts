import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createScreenEntryService } from './screen-entry.js';

test('a file appearing while the approved guest job waits prevents dispatch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'screen-wait-file-'));
  let start!: () => void, release!: () => void, runs = 0;
  const started = new Promise<void>(resolve => { start = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const service = createScreenEntryService({
    platform: () => 'darwin', stateRoot: () => root, jobLineMaxWaiting: 2,
    askModel: async () => JSON.stringify({ rows: [['Item', 'Total'], ['Apples', '12']] }),
    guest: { worker: { start: async (kind: string) => {
      if (kind === 'prepare') return { ok: true, value: { ok: true, vm: 'vm', name: 'Work PC' } };
      runs++; start(); await hold; return { ok: false, message: 'finished' };
    } } as never },
  });
  const ctx = { sessionId: 'session', isLocalDesktop: true, isOperator: true };
  const first = { app: 'Excel', say: 'on the virtual PC, write Item Total Apples 12 as a table and save C:\\work\\first.xlsx' };
  const second = { app: 'Excel', say: 'on the virtual PC, write Item Total Apples 12 as a table and save C:\\work\\second.xlsx' };
  try {
    const a = await service.prepare(ctx, first);
    if (!a.ok) throw new Error(`Expected the first plan; observed ${JSON.stringify(a)}`);
    const front = service.run(ctx, { ...first, approvalId: a.approvalId, planHash: a.planHash, rows: a.cells.rows });
    await started;
    const b = await service.prepare(ctx, second);
    if (!b.ok) throw new Error(`Expected the second plan; observed ${JSON.stringify(b)}`);
    const waiting = service.run(ctx, { ...second, approvalId: b.approvalId, planHash: b.planHash, rows: b.cells.rows });
    mkdirSync(dirname(b.file), { recursive: true });
    writeFileSync(b.file, 'new content');
    release(); await front;
    const result = await waiting;
    expect(result, `Expected a changed file refusal; observed ${JSON.stringify(result)}`).toMatchObject({ ok: false, reason: 'file_exists' });
    expect(runs, `Expected one dispatch; observed ${runs}`).toBe(1);
    expect(readFileSync(b.file, 'utf8')).toBe('new content');
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});
