import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSpotPolicy, type SpotWorker } from '../../res-graphs/spot-workers.js';
import { dispatchOnce, fileDeskStore, submit, type DeskStore, type Job } from './index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from './live.js';
import { pullSeatsOf, type PullSeat } from './pull-seats.js';

const kinds = loadJobKinds(), at = Date.parse('2026-12-29T04:00:00Z');
const desk = (run: (store: DeskStore, pass: (room: { host: string; free: number; tags: string[] }[], seats: PullSeat[], cap?: number) => Record<string, string>) => void) => {
  const root = mkdtempSync(join(tmpdir(), 'pull-seats-'));
  try {
    const store = fileDeskStore(root);
    run(store, (room, seats, cap) => Object.fromEntries(dispatchOnce(store, kinds, { nowMs: at, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
      room: () => room, registryHosts: () => new Set(room.map(h => h.host)), pullSeats: () => seats, laneCap: () => cap ?? null }).launched.map(l => [l.key, l.host])));
  } finally { rmSync(root, { recursive: true, force: true }); }
};
const ask = (store: DeskStore, pr: number, more: Record<string, string> = {}) =>
  submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: String(pr), head: String(pr % 10).repeat(40), merged: 'true', ...more } }, at + pr).job.key;

test('a check that finds no ordinary room goes to a free pull-road server, one at a time', () => desk((store, pass) => {
  const first = ask(store, 1), second = ask(store, 2), third = ask(store, 3);
  const seats = [{ host: 'pull-a', types: true }];
  expect(pass([{ host: 'vm1', free: 1, tags: [] }], seats)).toEqual({ [first]: 'vm1', [second]: 'pull-a' });
  expect(pass([], seats)).toEqual({});
  expect(store.read(third)?.status).toBe('queued');
}));

test('a server the check must avoid, or one too small for its type check, is not used', () => desk((store, pass) => {
  const key = ask(store, 1, { avoid_hosts: 'pull-a' });
  expect(pass([], [{ host: 'pull-a', types: true }, { host: 'pull-small', types: false }])).toEqual({});
  expect(pass([], [{ host: 'pull-a', types: true }, { host: 'pull-b', types: true }])).toEqual({ [key]: 'pull-b' });
}));

test('a cap holds a pull-road server too: closed or used up starts nothing, and its check counts in the cap', () => desk((store, pass) => {
  const keys = [ask(store, 1), ask(store, 2), ask(store, 3)], seats = [{ host: 'pull-a', types: true }, { host: 'pull-b', types: true }];
  expect(pass([{ host: 'vm1', free: 1, tags: [] }], seats, 0)).toEqual({});
  const slots = kinds.kinds.get('pregate-light')!.slots;
  expect(pass([{ host: 'vm1', free: slots, tags: [] }], seats, 2 * slots)).toEqual({ [keys[0]!]: 'vm1', [keys[1]!]: 'pull-a' });
  expect(pass([], seats, 2 * slots)).toEqual({});
  expect(store.read(keys[2]!)?.status).toBe('queued');
}));

test('a cancelled check the relay could not end keeps new ones away from its server until it is ended', () => {
  const root = mkdtempSync(join(tmpdir(), 'pull-cancel-'));
  try {
    const store = liveDeskStore(root), now = Date.now(), sent: string[] = [], ended: string[] = [];
    let relayUp = false;
    const cheap = (pr: string) => submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr, head: pr.repeat(40), main: 'a'.repeat(40) } }, now).job;
    const old = cheap('1'), next = cheap('2');
    store.write({ ...old, status: 'cancelled', host: 'pull-a', endedAt: new Date(now).toISOString(), remoteRun: { id: 'old-run', transport: 'gateway' } } as Job);
    const start = () => { store.write({ ...store.read(next.key)!, status: 'running', host: 'pull-a', attempt: 1, startedAt: new Date(now).toISOString() });
      return runJobOnce(root, next.key, () => now, { pregateBoundary: { seatState: root,
        runner: { local: () => ({ rc: 0, stdout: 'a'.repeat(40), stderr: '' }), ssh: () => { throw Error('No ssh on the pull road'); } },
        gateway: { enqueue: (_repo, input) => { sent.push(input.id!); }, result: () => { throw Error('Unexpected poll'); }, cancel: id => { if (!relayUp) throw Error('relay unreachable'); ended.push(id); } } } }); };
    expect([start()?.status, sent.length]).toEqual(['queued', 0]);
    relayUp = true;
    start();
    expect([ended, sent.length]).toEqual([['old-run'], 1]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('only a ready pull-road server that was heard lately and is not leaving is offered', () => {
  const policy = loadSpotPolicy(), offer = policy.offers.find(o => o.market === 'spot' && (o.memGb ?? 0) >= 64)!, small = policy.offers.find(o => o.market === 'spot' && o.memGb === 32)!;
  const worker = (host: string, more: Partial<SpotWorker> = {}) => ({ host, offerId: offer.id, market: 'spot', transport: 'gateway', state: 'ready', instanceId: 'i-1',
    roles: ['gate', 'test'], lastHeartbeat: at - 30_000, ...more }) as SpotWorker;
  const rows = [worker('good'), worker('old-road', { transport: 'tailnet' }), worker('silent', { lastHeartbeat: at - 3_600_000 }), worker('never-heard', { lastHeartbeat: undefined }),
    worker('failed', { state: 'failed' }), worker('isolated', { stage: 'high-risk' }), worker('emptied', { parkJobs: [] }), worker('no-checks', { roles: ['test'] })];
  expect(pullSeatsOf(rows, policy, at)).toEqual([{ host: 'good', types: true }]);
  // 32 GB: the memory box of a check there is too small for the types · a server of unknown memory is not offered at all
  expect(pullSeatsOf([worker('small', { offerId: small.id }), worker('unknown', { offerId: 'left-the-policy' })], policy, at)).toEqual([{ host: 'small', types: false }]);
});
