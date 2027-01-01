import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ExecRequestStore } from '../exec-requests/store.js';
import { GUEST_DEEDS } from '../exec-requests/on-the-wall.js';
import { canDoFile } from './can-do.js';
import { createElanousSources } from './elanous-sources.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isTakenDown, setTakenDown } from './taken-down.js';

test('visibility records survive reads and can be restored without deleting the request', () => {
  const root = mkdtempSync(join(tmpdir(), 'taken-down-'));
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  try {
    expect(isTakenDown(root, id)).toBe(false);
    setTakenDown(root, id, true);
    expect(isTakenDown(root, id)).toBe(true);
    setTakenDown(root, id, false);
    expect(isTakenDown(root, id)).toBe(false);
    expect(() => setTakenDown(root, '../other', true)).toThrow();
    writeFileSync(join(root, 'taken-down', `${id}.json`), '{}');
    expect(() => isTakenDown(root, id)).toThrow('invalid visibility record');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('guest visibility and approved plain titles coexist in the real source', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-source-'));
  try {
    mkdirSync(dirname(canDoFile(root)), { recursive: true });
    writeFileSync(canDoFile(root), '{"guests":true}');
    const store = new ExecRequestStore(root);
    const guest = store.create('Draw a whale', undefined, 'device');
    guest.status = 'done';
    guest.seats = [{ seat: 'CMO', title: 'Whale', status: 'done', graphId: 'guest-drawing', runId: 'guest-run' }];
    // Use the actual guest graph identifier recognized by the door.
    guest.seats[0]!.graphId = GUEST_DEEDS[0]!;
    store.save(guest);
    const ordinary = store.create('Welcome', undefined, 'watch');
    ordinary.status = 'done';
    ordinary.seats = [{ seat: 'CMO', title: 'Welcome note draft and human approval', status: 'done', graphId: 'short-text', runId: 'approved' }];
    store.save(ordinary);
    const runs = join(root, 'graph-runs', 'short-text');
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, 'approved.json'), JSON.stringify({ nodes: [{ kind: 'hitl', decidedBy: 'host', output: '{"outcome":"approved"}' }] }));
    const sources = createElanousSources({ root, configDir: root, ledger: null, runner: { store, get: (id: string) => store.get(id), submit: () => guest } } as unknown as Parameters<typeof createElanousSources>[0]);
    expect((await sources.work()).find((w) => w.id === ordinary.id)?.text).toBe('Welcome note');
    expect((await sources.work()).some((w) => w.id === guest.id)).toBe(true);
    expect(await sources.down?.(guest.id)).toBe(true);
    expect((await sources.work()).some((w) => w.id === guest.id)).toBe(false);
    expect((await sources.work()).find((w) => w.id === ordinary.id)?.text).toBe('Welcome note');
    expect(store.get(guest.id)?.id).toBe(guest.id);
    setTakenDown(root, guest.id, false);
    expect((await sources.work()).some((w) => w.id === guest.id)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
