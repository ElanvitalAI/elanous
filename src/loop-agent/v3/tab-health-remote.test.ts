// HAND-IDLE-ROOT — the hand-tab restart door reaches hands on other els hosts (12-03: every minih/mbp/gcp3 restart failed with
// «대상 탭을 els 목록에서 찾지 못했다» because the door read only this host).
import { describe, expect, test } from 'bun:test';
import { remoteHandPane, remoteMigrateArgs, remoteSeatMigrate, type RemoteMigratePorts } from './tab-health-kind.js';

const LISTED = [
  { seat: 'OP', address: 'gcp1:w1/t1/p1', host: 'gcp1', reach: 'local', cwd: '/home/u/seats/OP', state: 'idle' },
  { seat: 'HAND-L1', address: 'minih:w8/t2/p2', host: 'minih', reach: 'up', cwd: '/Users/j/elanous-hq/seats/HAND-L1', state: 'idle' },
  { seat: 'HAND-01', address: 'gcp1:w1/t3/p3', host: 'gcp1', reach: 'local', cwd: '/home/u/seats/HAND-01', state: 'idle' },
  { seat: 'HAND-09', address: 'mbp:w9/t4/p4', host: 'mbp', reach: 'up', cwd: '/Users/j/elanous-hq/seats/HAND-09', state: 'exited' },
];

function ports(screens: Array<string | null>, open: { ok: boolean; address?: string; line: string } = { ok: true, address: 'minih:wx/tx/px', line: 'ok' }) {
  const calls: { open: string[][]; read: string[]; close: string[]; slept: number } = { open: [], read: [], close: [], slept: 0 };
  const p: RemoteMigratePorts = {
    open(args) { calls.open.push([...args]); return open; },
    read(address) { calls.read.push(address); return screens.length > 1 ? screens.shift()! : screens[0] ?? null; },
    close(address) { calls.close.push(address); },
    async sleep() { calls.slept += 1; },
  };
  return { p, calls };
}

describe('remoteHandPane', () => {
  test('a hand on another host is found with its host and folder', () => {
    expect(remoteHandPane(LISTED, 'hand-l1')).toEqual({ address: 'minih:w8/t2/p2', host: 'minih', reach: 'up', cwd: '/Users/j/elanous-hq/seats/HAND-L1', state: 'idle' });
  });
  test('a hand on this host stays with the local doors', () => {
    expect(remoteHandPane(LISTED, 'HAND-01')).toBeNull();
  });
  test('an exited remote pane and an unknown seat are not remote-migrated', () => {
    expect(remoteHandPane(LISTED, 'HAND-09')).toBeNull();
    expect(remoteHandPane(LISTED, 'HAND-99')).toBeNull();
  });
});

describe('remoteSeatMigrate', () => {
  const pane = { address: 'minih:w8/t2/p2', host: 'minih', reach: 'up', cwd: '/Users/j/elanous-hq/seats/HAND-L1' };

  test('runs that host\'s own in-place update-seat in the seat folder', () => {
    expect(remoteMigrateArgs('HAND-L1', pane)).toEqual([
      'new', '--host', 'minih', '--ws', 'HND-OPS', '--cwd', '/Users/j/elanous-hq/seats/HAND-L1', '--title', 'update-seat HAND-L1', '--raw', '--',
      'els', 'update-seat', 'HAND-L1', '--in-place',
    ]);
  });

  test('accepted → ok · the helper pane is closed', async () => {
    const { p, calls } = ports(['[screen]\n', '[screen]\n{"status":"success","reason":"accepted"}\n']);
    const r = await remoteSeatMigrate('HAND-L1', pane, p, { waitMs: 10, pollMs: 1 });
    expect(r.ok).toBe(true);
    expect(r.mode).toBe('remote-migrate');
    expect(r.line).toBe('minih update-seat HAND-L1 success(accepted) — 같은 세션 · 턴 경계 이전');
    expect(calls.close).toEqual(['minih:wx/tx/px']);
  });

  test('waiting for the turn boundary is ok too', async () => {
    const { p } = ports(['{"status":"success","reason":"waiting"}']);
    expect((await remoteSeatMigrate('HAND-L1', pane, p, { waitMs: 10, pollMs: 1 })).ok).toBe(true);
  });

  test('a denied seat (two live TUIs) fails with the reason', async () => {
    const { p, calls } = ports(['{"status":"denied","reason":"ambiguous-seat"}']);
    const r = await remoteSeatMigrate('HAND-L1', pane, p, { waitMs: 10, pollMs: 1 });
    expect(r.ok).toBe(false);
    expect(r.line).toBe('minih update-seat HAND-L1 denied(ambiguous-seat) — 같은 세션 · 턴 경계 이전');
    expect(calls.close).toEqual(['minih:wx/tx/px']);
  });

  test('no result in time → fail, helper still closed', async () => {
    const { p, calls } = ports(['[screen]\n']);
    const r = await remoteSeatMigrate('HAND-L1', pane, p, { waitMs: 4, pollMs: 2 });
    expect(r.ok).toBe(false);
    expect(r.line).toBe('minih update-seat HAND-L1 결과 없음(0초)');
    expect(calls.close).toEqual(['minih:wx/tx/px']);
    // polls at 0 · 2 · 4 ms of a 4 ms wait = 3 reads, each followed by one sleep
    expect(calls.read.length).toBe(3);
    expect(calls.slept).toBe(3);
  });

  test('a hung remote screen read expires without holding another host', async () => {
    const { p, calls } = ports(['unused']);
    p.read = () => new Promise<string | null>(() => {});
    const failing = remoteSeatMigrate('HAND-L1', pane, p, { waitMs: 10, pollMs: 1 });
    const other = ports(['{"status":"success","reason":"accepted"}']);
    expect((await remoteSeatMigrate('HAND-L2', { ...pane, host: 'other' }, other.p, { waitMs: 10, pollMs: 1 })).ok).toBe(true);
    const outcome = await Promise.race([failing, new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 100))]);
    expect(outcome).toMatchObject({ ok: false, line: 'minih update-seat HAND-L1 결과 없음(0초)' });
    expect(calls.close).toEqual(['minih:wx/tx/px']);
  });

  test('the host refuses to open a pane → fail without reading', async () => {
    const { p, calls } = ports(['x'], { ok: false, line: 'rc=1 mbp refused' });
    const r = await remoteSeatMigrate('HAND-L1', pane, p, { waitMs: 10, pollMs: 1 });
    expect(r).toEqual({ ok: false, mode: 'remote-migrate', line: 'minih els new 실패 — rc=1 mbp refused' });
    expect(calls.read).toEqual([]);
    expect(calls.close).toEqual([]);
  });

  test('a pane without host/folder is refused before anything runs', async () => {
    const { p, calls } = ports(['x']);
    const r = await remoteSeatMigrate('HAND-L1', { address: 'minih:w8/t2/p2' }, p);
    expect(r.ok).toBe(false);
    expect(calls.open).toEqual([]);
  });
});
