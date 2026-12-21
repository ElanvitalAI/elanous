import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { DOORS } from '../../../kit/chaos-drill/doors.js';
import { drillLedgerPath, readDrillLedger, runDrill } from '../../../kit/chaos-drill/executor.js';
import { readMemory, recordMemory, reinforce } from '../../../kit/immune/memory-ledger.js';
import { liveLoopDeps } from '../../../loop-agent/bodies/loop-exceptions.js';
import { CHAOS_T0 } from '../chaos/monkeys.js';

test('supervisors/IMMUNE-HEALER-RETRY-STORM', async () => {
  const catalog = loadChaosCatalog();
  const id = 'trigger.retry-wait-storm';
  const monkey = catalog.monkeys.find(m => m.id === id)!;
  const root = mkdtempSync(join(tmpdir(), 'doctor-retry-'));
  const state = join(root, 'chaos', 'trigger-retry');
  try {
    const drill = await runDrill(catalog, id, { root, now: CHAOS_T0, universe: 'test' });
    expect(drill).toMatchObject({ verdict: 'PASS', healedBy: 'RUN-DOCTOR', memoryUpdated: true, mttrMin: 2 });
    const ledger = readDrillLedger(drillLedgerPath(root, catalog));
    expect(ledger.filter(r => r.phase === 'detect')[0]).toMatchObject({
      antigen: 'loops.trigger-retry-storm', at: '2026-12-09T00:02:00.000Z', by: 'RUN-DOCTOR',
    });
    expect(ledger.filter(r => r.phase === 'heal').map(r => r.note)).toEqual([
      'signalled · memory miss · receipts 1', 'signalled · memory hit · receipts 1',
    ]);
    expect(ledger.at(-1)).toMatchObject({ phase: 'verdict', mttrMin: 2 });
    const [seed] = readMemory(state);
    expect(readMemory(state)).toHaveLength(2);
    const now = new Date(Date.parse(readMemory(state)[1]!.at) + 60_000);
    const single = await DOORS[monkey.door](root, { ...monkey.inject, windows: 1 }, now);
    try { expect((await single.tick(1, now)).detected).toBeNull(); } finally { single.rollback(); }
    const at = now.toISOString();
    const door = await DOORS[monkey.door](root, monkey.inject, now);
    try {
      const posts: string[] = [];
      const scan = () => liveLoopDeps(state, (_, to) => { posts.push(to); return to === 'OP' ? 41 : false; }).faults(now)?.storms?.[0];
      recordMemory({ ...seed!, at, body: { ...seed!.body, eventId: 'verified', simReplaySha: 'a'.repeat(40) } }, state);
      recordMemory({ ...seed!, at, body: { ...seed!.body, eventId: 'third' } }, state);
      expect(scan()).toMatchObject({ grade: 'auto', outcome: 'repeat-limit' });
      for (const eventId of ['fp1', 'fp2']) recordMemory(reinforce(seed!.key, { eventId, at, result: 'false-positive' }), state);
      expect(scan()).toMatchObject({ grade: 'signal-only', outcome: 'repeat-limit' });
      expect(posts).toEqual([]);
      now.setUTCDate(now.getUTCDate() + 1);
      expect(scan()).toMatchObject({ grade: 'signal-only', outcome: 'escalated' });
      expect(scan()?.outcome).toBe('duplicate');
      expect(posts).toEqual(['TC', 'COS', 'OP']);
      expect(readMemory(state).at(-1)?.body.result).toBe('failure');
    } finally { door.rollback(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
