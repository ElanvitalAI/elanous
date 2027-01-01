import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecRequestStore } from '../exec-requests/store.js';
import { eraseGuestRequests, guestRequests } from './erase-guests.js';

test('only completed guest-day device requests are erased; a running wish prevents any deletion', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-erase-'));
  try {
    mkdirSync(join(root, 'device-door'));
    writeFileSync(join(root, 'device-door', 'guest-day-intervals.json'), JSON.stringify([{ since: '2020-01-01T00:00:00Z', until: '2030-01-01T00:00:00Z' }]));
    const store = new ExecRequestStore(root);
    const first = store.create('guest first', undefined, 'device'); first.status = 'done'; store.save(first);
    const second = store.create('guest still running', undefined, 'device');
    const owner = store.create('owner stays', undefined, 'phone'); owner.status = 'done'; store.save(owner);
    expect(guestRequests(root).map(r => r.id).sort()).toEqual([first.id, second.id].sort());
    expect(() => eraseGuestRequests(root)).toThrow('진행 중');
    expect(store.get(first.id)?.text).toBe('guest first');
    second.status = 'done'; store.save(second);
    expect(eraseGuestRequests(root)).toBe(2); // not-policy: two guest requests in this fixture
    expect(store.get(first.id)).toBeNull();
    expect(store.get(second.id)).toBeNull();
    expect(store.get(owner.id)?.text).toBe('owner stays');
    expect(eraseGuestRequests(root)).toBe(0); // not-policy: second erase is empty
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('guest artifacts are removed by run while owner artifacts remain', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-artifacts-'));
  try {
    for (const dir of ['device-door', 'drawings', 'toasts', 'guest-book']) mkdirSync(join(root, dir));
    writeFileSync(join(root, 'device-door', 'guest-day-intervals.json'), JSON.stringify([{ since: '2020-01-01T00:00:00Z', until: '2030-01-01T00:00:00Z' }]));
    const store = new ExecRequestStore(root);
    const guest = store.create('guest words', undefined, 'device');
    guest.status = 'done';
    guest.seats = [{ seat: 'one', title: 'one', status: 'done', graphId: 'guest-book', runId: 'guest-run' }];
    store.save(guest);
    const owner = store.create('owner words', undefined, 'phone');
    owner.status = 'done'; store.save(owner);
    writeFileSync(join(root, 'drawings', 'guest-run.svg'), 'guest picture');
    writeFileSync(join(root, 'drawings', 'owner-run.svg'), 'owner picture');
    writeFileSync(join(root, 'toasts', 'guest-run.json'), 'guest toast');
    writeFileSync(join(root, 'toasts', 'owner-run.json'), 'owner toast');
    const book = join(root, 'guest-book', 'guest-book.html');
    writeFileSync(book, '<h1>Book</h1>\n<p data-run="guest-run">guest words<small>today</small></p>\n<p data-run="owner-run">owner words<small>today</small></p>\n');
    expect(eraseGuestRequests(root)).toBe(1);
    expect(existsSync(join(root, 'drawings', 'guest-run.svg'))).toBe(false);
    expect(existsSync(join(root, 'toasts', 'guest-run.json'))).toBe(false);
    expect(readFileSync(book, 'utf8')).not.toContain('guest words');
    expect(readFileSync(book, 'utf8')).toContain('owner words');
    expect(readFileSync(join(root, 'drawings', 'owner-run.svg'), 'utf8')).toBe('owner picture');
    expect(readFileSync(join(root, 'toasts', 'owner-run.json'), 'utf8')).toBe('owner toast');
    expect(store.get(owner.id)?.text).toBe('owner words');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent erasures resume after a staged interrupted book rewrite', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-erase-resume-'));
  try {
    for (const dir of ['device-door', 'guest-book']) mkdirSync(join(root, dir));
    writeFileSync(join(root, 'device-door', 'guest-day-intervals.json'), JSON.stringify([{ since: '2020-01-01T00:00:00Z', until: '2030-01-01T00:00:00Z' }]));
    const store = new ExecRequestStore(root);
    const guest = store.create('guest sentence', undefined, 'device');
    guest.status = 'done';
    guest.seats = [{ seat: 'one', title: 'one', status: 'done', graphId: 'guest-book', runId: 'guest-run' }];
    store.save(guest);
    const book = join(root, 'guest-book', 'guest-book.html');
    writeFileSync(book, '<p data-run="guest-run">guest sentence</p>\n<p data-run="owner-run">owner sentence</p>\n');
    writeFileSync(`${book}.erase-tmp`, 'guest sentence from interrupted write');
    const module = new URL('./erase-guests.ts', import.meta.url).pathname;
    const script = `import { eraseGuestRequests } from ${JSON.stringify(module)}; console.log(eraseGuestRequests(process.argv[1]));`;
    const children = [Bun.spawn([process.execPath, '-e', script, root], { stdout: 'pipe', stderr: 'pipe' }), Bun.spawn([process.execPath, '-e', script, root], { stdout: 'pipe', stderr: 'pipe' })];
    const results = await Promise.all(children.map(async child => ({ code: await child.exited, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() })));
    expect(results.map(result => result.code)).toEqual([0, 0]);
    expect(results.map(result => result.out.trim()).sort()).toEqual(['0', '1']);
    expect(results.map(result => result.err)).toEqual(['', '']);
    expect(readFileSync(book, 'utf8')).toBe('<p data-run="owner-run">owner sentence</p>\n');
    expect(existsSync(`${book}.erase-tmp`)).toBe(false);
    expect(store.get(guest.id)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a live book lock is not stolen even when its timestamp is old', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-erase-lock-'));
  try {
    const lock = join(root, '.guest-book.lock');
    writeFileSync(lock, String(process.pid));
    const old = new Date('2000-01-01T00:00:00Z');
    utimesSync(lock, old, old);
    expect(() => eraseGuestRequests(root)).toThrow('acquireLockSync: timed out');
    expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: src/storage/file-lock.ts — default retry budget is 6 seconds.
}, 10_000);

test('an invalid run identifier fails before any artifact or request is deleted', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-erase-invalid-run-'));
  try {
    mkdirSync(join(root, 'device-door')); mkdirSync(join(root, 'drawings'));
    writeFileSync(join(root, 'device-door', 'guest-day-intervals.json'), JSON.stringify([{ since: '2020-01-01T00:00:00Z', until: '2030-01-01T00:00:00Z' }]));
    const store = new ExecRequestStore(root);
    const guest = store.create('guest', undefined, 'device');
    guest.status = 'done';
    guest.seats = [
      { seat: 'one', title: 'one', status: 'done', graphId: 'drawing', runId: 'good-run' },
      { seat: 'two', title: 'two', status: 'done', graphId: 'drawing', runId: '../bad' },
    ];
    store.save(guest);
    const drawing = join(root, 'drawings', 'good-run.svg');
    writeFileSync(drawing, 'keep until preflight succeeds');
    expect(() => eraseGuestRequests(root)).toThrow('Invalid guest run identifier');
    expect(readFileSync(drawing, 'utf8')).toBe('keep until preflight succeeds');
    expect(store.get(guest.id)?.text).toBe('guest');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('active or malformed guest-day history fails closed before deleting anything', () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-erase-'));
  try {
    const door = join(root, 'device-door');
    mkdirSync(door);
    const store = new ExecRequestStore(root);
    const request = store.create('guest must stay', undefined, 'device');
    request.status = 'done'; store.save(request);
    const history = join(door, 'guest-day-intervals.json');
    writeFileSync(history, JSON.stringify([{ since: '2020-01-01T00:00:00Z', until: 'invalid' }]));
    expect(() => eraseGuestRequests(root)).toThrow('기록');
    expect(store.get(request.id)?.text).toBe('guest must stay');
    writeFileSync(join(door, 'guest-day-before.json'), '{}');
    expect(() => eraseGuestRequests(root)).toThrow('진행 중');
    expect(store.get(request.id)?.text).toBe('guest must stay');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
