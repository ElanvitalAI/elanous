import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { eraseGuestRequests } from '../../../device-door/erase-guests.js';
import { guestsOff, guestsOn } from '../../../device-door/guest-day.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('PR #64128 repair proof runs on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-64128-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-64128-PROOF',
      seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-64128-PROOF.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 240_000);

test('guest erasure removes run artifacts while preserving owner artifacts', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64128-artifacts-'));
  try {
    mkdirSync(join(root, 'device-door'), { recursive: true });
    writeFileSync(join(root, 'device-door', 'guest-day-intervals.json'), JSON.stringify([
      { since: '2000-01-01T00:00:00.000Z', until: '2100-01-01T00:00:00.000Z' },
    ]));
    const store = new ExecRequestStore(root);
    const guest = store.create('The guest asks for a paper kite.', undefined, 'device');
    guest.status = 'done';
    guest.seats = [{ seat: 'art', title: 'art', status: 'done', graphId: 'art', runId: 'guest-run' }];
    store.save(guest);
    const owner = store.create('The owner asks for a notebook.', undefined, 'phone');
    owner.status = 'done';
    owner.seats = [{ seat: 'art', title: 'art', status: 'done', graphId: 'art', runId: 'owner-run' }];
    store.save(owner);
    for (const folder of ['drawings', 'toasts']) mkdirSync(join(root, folder));
    writeFileSync(join(root, 'drawings', 'guest-run.svg'), 'The guest asks for a paper kite.');
    writeFileSync(join(root, 'toasts', 'guest-run.json'), 'The guest asks for a paper kite.');
    writeFileSync(join(root, 'drawings', 'owner-run.svg'), 'The owner asks for a notebook.');
    writeFileSync(join(root, 'toasts', 'owner-run.json'), 'The owner asks for a notebook.');
    expect(eraseGuestRequests(root)).toBe(1);
    expect(readdirSync(join(root, 'drawings'))).toEqual(['owner-run.svg']);
    expect(readdirSync(join(root, 'toasts'))).toEqual(['owner-run.json']);
    expect(readFileSync(join(root, 'drawings', 'owner-run.svg'), 'utf8')).toBe('The owner asks for a notebook.');
    expect(readFileSync(join(root, 'toasts', 'owner-run.json'), 'utf8')).toBe('The owner asks for a notebook.');
    expect(eraseGuestRequests(root)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('guest request erasure refuses a running wish and preserves owner requests', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64128-erase-'));
  try {
    mkdirSync(join(root, 'device-door'));
    writeFileSync(join(root, 'device-door', 'guest-day-intervals.json'), JSON.stringify([
      { since: '2000-01-01T00:00:00.000Z', until: '2100-01-01T00:00:00.000Z' },
    ]));
    const store = new ExecRequestStore(root);
    const completed = store.create('A guest wants violet paper boats.', undefined, 'device');
    completed.status = 'done'; store.save(completed);
    const running = store.create('A guest wants a lantern made of mint.', undefined, 'device');
    const owner = store.create('The owner wants a blue notebook.', undefined, 'phone');
    owner.status = 'done'; store.save(owner);
    const anotherOwner = store.create('The owner wants an amber pencil.', undefined, 'phone');
    anotherOwner.status = 'done'; store.save(anotherOwner);

    expect(() => eraseGuestRequests(root)).toThrow('진행 중');
    expect(store.get(completed.id)?.text).toBe('A guest wants violet paper boats.');
    expect(store.get(running.id)?.text).toBe('A guest wants a lantern made of mint.');
    expect(store.get(owner.id)?.text).toBe('The owner wants a blue notebook.');
    expect(store.get(anotherOwner.id)?.text).toBe('The owner wants an amber pencil.');

    running.status = 'done'; store.save(running);
    expect(eraseGuestRequests(root)).toBe(2);
    expect(store.get(completed.id)).toBeNull();
    expect(store.get(running.id)).toBeNull();
    expect(store.get(owner.id)?.text).toBe('The owner wants a blue notebook.');
    expect(store.get(anotherOwner.id)?.text).toBe('The owner wants an amber pencil.');
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? files(path) : [path];
    });
    for (const path of files(root)) {
      const bytes = readFileSync(path);
      expect(bytes.includes(Buffer.from('A guest wants violet paper boats.'))).toBe(false);
      expect(bytes.includes(Buffer.from('A guest wants a lantern made of mint.'))).toBe(false);
    }
    expect(eraseGuestRequests(root)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('closed guest evening erasure clears all guest state, keeps same-evening owner requests, and is idempotent', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64128-evening-'));
  try {
    guestsOn(root, 'evening with friends', new Date('2000-01-01T00:00:00.000Z'));
    const store = new ExecRequestStore(root);
    const guestDone = store.create('A guest asks for a silver compass.', undefined, 'device');
    guestDone.status = 'done';
    guestDone.seats = [{ seat: 'art', title: 'art', status: 'done', graphId: 'art', runId: 'guest-evening-run' }];
    store.save(guestDone);
    const guestRunning = store.create('A guest asks for a folded crane.', undefined, 'device');
    const ownerSameEvening = store.create('The owner asks for a cedar ledger.', undefined, 'phone');
    ownerSameEvening.status = 'done';
    ownerSameEvening.seats = [{ seat: 'art', title: 'art', status: 'done', graphId: 'art', runId: 'owner-evening-run' }];
    store.save(ownerSameEvening);

    for (const folder of ['drawings', 'toasts']) mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, 'drawings', 'guest-evening-run.svg'), 'A guest asks for a silver compass.');
    writeFileSync(join(root, 'toasts', 'guest-evening-run.json'), 'A guest asks for a silver compass.');
    writeFileSync(join(root, 'drawings', 'owner-evening-run.svg'), 'The owner asks for a cedar ledger.');
    writeFileSync(join(root, 'toasts', 'owner-evening-run.json'), 'The owner asks for a cedar ledger.');

    guestsOff(root);

    expect(() => eraseGuestRequests(root)).toThrow('진행 중');
    expect(store.get(guestDone.id)?.text).toBe('A guest asks for a silver compass.');
    expect(store.get(guestRunning.id)?.text).toBe('A guest asks for a folded crane.');
    expect(store.get(ownerSameEvening.id)?.text).toBe('The owner asks for a cedar ledger.');

    guestRunning.status = 'done';
    store.save(guestRunning);

    expect(eraseGuestRequests(root)).toBe(2);
    expect(store.get(guestDone.id)).toBeNull();
    expect(store.get(guestRunning.id)).toBeNull();
    expect(store.get(ownerSameEvening.id)?.text).toBe('The owner asks for a cedar ledger.');
    expect(readdirSync(join(root, 'drawings'))).toEqual(['owner-evening-run.svg']);
    expect(readdirSync(join(root, 'toasts'))).toEqual(['owner-evening-run.json']);

    const collectFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? collectFiles(path) : [path];
    });
    for (const path of collectFiles(root)) {
      const bytes = readFileSync(path);
      expect(bytes.includes(Buffer.from('A guest asks for a silver compass.'))).toBe(false);
      expect(bytes.includes(Buffer.from('A guest asks for a folded crane.'))).toBe(false);
    }

    expect(eraseGuestRequests(root)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
