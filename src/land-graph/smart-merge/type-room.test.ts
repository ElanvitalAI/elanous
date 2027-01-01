import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { ROOM_KB, WAIT_MS, checkOnceMore, withTypeRoom, type RoomDeps } from './type-room.js';

function world(o: Partial<RoomDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'type-room-')), lock = join(root, 'lock'); let slept = 0;
  const d: RoomDeps = { lock, now: () => slept, sleep: ms => { slept += ms; }, freeKb: () => ROOM_KB, ...o };
  return { d, lock, slept: () => slept, end: () => rmSync(root, { recursive: true, force: true }) };
}
const free = (lock: string): boolean => { const mine = tryAdvisoryFileLock(lock); mine?.(); return mine !== null; };
test('a check goes alone and gives its place back, also when it throws', () => {
  const w = world();
  try {
    expect(withTypeRoom(() => free(w.lock), w.d)).toBe(false); expect(free(w.lock)).toBe(true);
    expect(() => withTypeRoom(() => { throw Error('red'); }, w.d)).toThrow('red'); expect(free(w.lock)).toBe(true); expect(w.slept()).toBe(0);
  } finally { w.end(); }
});
test('it waits for the check before it, and for the memory other work holds', () => {
  let looks = 0; const w = world({ freeKb: () => ++looks > 3 ? ROOM_KB : 1 }); // not-policy: the fourth look finds room
  try {
    const other = tryAdvisoryFileLock(w.lock)!, sleep = w.d.sleep; let naps = 0;
    w.d.sleep = ms => { sleep(ms); naps++; other(); };
    expect(withTypeRoom(() => 'ran', w.d)).toBe('ran'); expect(naps).toBe(4); // not-policy: one for the lock, three for the memory
  } finally { w.end(); }
});
test('the wait has an end, and the place of another stays its own', () => {
  const w = world({ freeKb: () => 1 }), other = tryAdvisoryFileLock(w.lock)!;
  try { expect(withTypeRoom(() => 'ran', w.d)).toBe('ran'); expect(w.slept()).toBe(WAIT_MS); expect(free(w.lock)).toBe(false); } finally { other(); w.end(); }
});
test('a server that does not say its memory is not waited for', () => {
  const w = world({ freeKb: () => null });
  try { expect(withTypeRoom(() => 'ran', w.d)).toBe('ran'); expect(w.slept()).toBe(0); } finally { w.end(); }
});
test('a check the kernel ended is tried once more, not twice; one that ended by itself is not', () => {
  const w = world(), ran: string[] = [];
  const check = (...ends: (NodeJS.Signals | null)[]) => checkOnceMore(() => { ran.push('x'); return { signal: ends.shift() ?? null }; }, w.d).signal;
  try {
    expect(check('SIGKILL')).toBeNull(); expect(ran.splice(0)).toHaveLength(2);
    expect(check('SIGKILL', 'SIGKILL')).toBe('SIGKILL'); expect(ran.splice(0)).toHaveLength(2);
    expect(check('SIGTERM')).toBe('SIGTERM'); expect(ran).toHaveLength(1);
  } finally { w.end(); }
});
