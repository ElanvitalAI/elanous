import { expect, test } from 'bun:test';
import { failures } from '../../kit/failure-inbox/index.js';
import { GONE, GREEN, RED, secondServerWorld as world } from '../../ux-sim/sim-world/supervisors/waiting-red-is-asked.js';

test('WAITING-RED-IS-ASKED: red on a second server makes one repair, green ends the row as unsteady, and one that is not there stays', async () => {
  const w = world();
  try {
    w.seen(0, [RED, GREEN, GONE]);
    const asked = await w.tick(1);
    expect([asked.waiting, failures(w.root).length]).toEqual([3, 0]);
    expect(w.job().params).toMatchObject({ avoid_hosts: 'server-a', only: 'known src/red.test.ts src/green.test.ts', head: w.git('rev-parse', 'HEAD') });
    expect((await w.tick(2)).days['2026-12-29']!.asked).toBe(3);   // one check at a time
    w.run('server-b');
    const told = await w.tick(3);
    expect(told.days['2026-12-29']).toMatchObject({ green: 1, red: 1, unable: 0 });
    await w.tick(4);
    expect(failures(w.root).map(f => f.ref)).toEqual([RED]);
    const row = (id: string) => w.rows().find(r => r.testId === id)!;
    expect([row(RED).waits, row(GREEN).closed !== undefined, row(GREEN).greens?.length, row(GONE).waits, row(GONE).closed]).toEqual([undefined, true, 1, 'server-a', undefined]);
  } finally { w.end(); }
}, 60_000);

test('a test that three servers could not run is named and asked no more; a check that reached no server is no try', async () => {
  const w = world();
  try {
    w.seen(0, [RED]);
    await w.tick(1); w.lost();
    for (const [n, host] of ['server-b', 'server-c', 'server-d'].entries()) {
      w.land(10 + n); const book = await w.tick(2 + n);
      expect(book.unable).toEqual([]);
      w.lost(host);
    }
    w.land(20);
    const book = await w.tick(9);
    expect([book.unable, book.open, book.days['2026-12-29']!.unable]).toEqual([[RED], undefined, 1]);
    expect(w.job().params.avoid_hosts?.split(',')).toEqual(['server-a', 'server-b', 'server-c']);
    expect(failures(w.root)).toEqual([]);
  } finally { w.end(); }
}, 60_000);
