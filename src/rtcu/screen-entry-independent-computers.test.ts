import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreenEntryService } from './screen-entry.js';

test('a Mac job is not refused while an independent Windows job runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'screen-independent-'));
  let started!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const service = createScreenEntryService({
    stateRoot: () => root, platform: () => 'darwin', jobLineMaxWaiting: 2, scopeFor: async () => ({} as never),
    spawnHelper: () => ({ windowsInput: async () => ({ hwnd: '1', pid: 7, startedAt: '2026-12-22T00:00:00Z', title: 'note.txt' }), dispose: async () => {} }) as never,
    askModel: async () => JSON.stringify({ rows: [['Item', 'Total'], ['Apples', '12']] }),
    guest: { worker: { start: async (kind: string) => {
      if (kind === 'prepare') return { ok: true, value: { ok: true, vm: 'vm', name: 'Work PC' } };
      started(); await hold; return { ok: false, message: 'finished' };
    } } as never },
  });
  const win = { sessionId: 'win', isLocalDesktop: true, isOperator: true };
  const mac = { ...win, sessionId: 'mac' };
  const winRequest = { app: 'Excel', say: 'on the virtual PC, write Item Total Apples 12 as a table and save C:\\work\\sales.xlsx' };
  const macRequest = { app: 'editor', say: 'type "hello"' };
  try {
    const w = await service.prepare(win, winRequest), m = await service.prepare(mac, macRequest);
    if (!w.ok || !m.ok) throw Error(`Expected both plans; observed ${JSON.stringify({ w, m })}`);
    const front = service.run(win, { ...winRequest, approvalId: w.approvalId, planHash: w.planHash, rows: w.cells.rows });
    await ready;
    const progress: string[] = [];
    const result = await service.run(mac, { ...macRequest, approvalId: m.approvalId, planHash: m.planHash }, line => progress.push(line));
    expect(progress, `Expected Mac execution to start while Windows was held; observed ${JSON.stringify({ progress, result })}`).toContain('Thinking…');
    release(); await front;
  } finally { release(); rmSync(root, { recursive: true, force: true }); }
});
