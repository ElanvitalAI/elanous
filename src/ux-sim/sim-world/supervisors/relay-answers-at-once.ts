import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { clearRelayUrl, writeRelayUrl } from '../../../llm/brain-relay/serve-facts.js';
import { liveSpotKey } from '../../../llm/brain-relay/spot-key.js';
import { swapRelayWithToken, type InstallPorts } from '../../../llm/brain-relay/swap.js';
import { resRoot } from '../../../res-graphs/burst.js';
import { STATIC_LEASE_LEDGER_DIR, STATIC_LEASE_RECORD_FORMAT, writeStaticLeaseRecord, type StaticLeaseRecord } from '../../../secret/static-lease.js';
import type { SimWorldScenario } from '../types.js';

const KEY = 'esk_scene', PEER = '100.64.0.9';
const policy = { spotKey: { backends: ['agy'], ttlHours: 24, ttlMs: 86_400_000 } } as unknown as RelayPolicy;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'relay-answers-at-once', title: 'A question reads the lease ledger only after it changed, and a busy relay loses neither its place nor its address',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'state'), seat = join(ctx.universeRoot, 'seat'), dir = join(config, 'brain-relay'), url = join(dir, 'url');
    const before = { config: getElanousConfigDir(), seat: process.env.ELANOUS_SEAT_STATE };
    const lease = (n: number, extra: Partial<StaticLeaseRecord> = {}): StaticLeaseRecord => ({ format: STATIC_LEASE_RECORD_FORMAT, leaseId: `sl_${n}00000`, kind: 'static', id: 'brain-relay', envName: 'X', cacheName: 'x',
      target: `spot-${n}`, targetType: 'host', issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), ttlMs: 3_660_000, fingerprint8: '00000000', ...extra });
    const mine = lease(1, { spotKey: { sha256: createHash('sha256').update(KEY).digest('hex'), backends: ['agy'] } });
    mkdirSync(join(resRoot(seat), 'spot-workers'), { recursive: true }); mkdirSync(join(config, STATIC_LEASE_LEDGER_DIR), { recursive: true }); mkdirSync(dir, { recursive: true });
    writeFileSync(join(resRoot(seat), 'spot-workers', 'fleet.json'), JSON.stringify({ schema: 1, workers: [{ host: 'spot-1', market: 'spot', state: 'ready', tailnetIp: PEER }] }));
    for (let n = 1; n <= 200; n++) writeStaticLeaseRecord(config, n === 1 ? mine : lease(n));
    setElanousConfigDir(config); process.env.ELANOUS_SEAT_STATE = seat;
    try {
      // 12-25: 1,697 lease files were read for every question of every spot. A row changed in place shows whether they are read again.
      assert.deepEqual(liveSpotKey(KEY, PEER, policy), { backends: ['agy'] });
      writeFileSync(join(config, STATIC_LEASE_LEDGER_DIR, `${mine.leaseId}.json`), '{}');
      assert.deepEqual(liveSpotKey(KEY, PEER, policy), { backends: ['agy'] });
      // Edge 1: a key taken back is shut on the next question; so is a wrong key and another machine's address.
      assert.equal(liveSpotKey(KEY, '100.64.0.10', policy), null);
      assert.equal(liveSpotKey('esk_other', PEER, policy), null);
      writeStaticLeaseRecord(config, { ...mine, revokedAt: new Date().toISOString() });
      assert.equal(liveSpotKey(KEY, PEER, policy), null);
    } finally {
      setElanousConfigDir(before.config);
      if (before.seat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = before.seat;
    }
    // 12-25 15:22: a busy relay did not answer within half a second, so a swap started beside it, failed at its port and removed its address.
    const start = { version: 'v', buildId: 'old', pid: process.pid, startedAt: new Date().toISOString() };
    writeRelayUrl('http://127.0.0.1:1', url, process.pid, start);
    let clock = 0, started = 0, asked = 0;
    const swap = (answersAt: number, more: InstallPorts = {}): { ok: boolean; detail: string } => swapRelayWithToken({ stateDir: config, home: ctx.universeRoot }, {
      platform: 'darwin', now: () => clock, sleep: ms => { clock += ms; }, breach: () => {}, launchctl: () => ({ status: 0, stderr: '' }),
      startNew: () => { started++; return { ok: false }; }, probe: () => ++asked >= answersAt ? { ...start, busy: true, running: 3 } : null,
      isRelay: () => true, ...more,
    }, 'scene-token');
    const silent = swap(Infinity);
    assert.match(silent.detail, /lives and does not answer; it keeps serving/);
    assert.equal(started, 0);
    asked = 0;
    // Edge 2: it answers on the third question: the swap sees the old relay and leaves it serving, as for any relay that is there.
    assert.match(swap(3).detail, /Legacy relay remains serving/);
    assert.equal(started, 0);
    // Edge 3: after a restart of the computer the number in the address file may belong to another program (here: this test): a relay starts.
    asked = 0;
    assert.doesNotMatch(swap(Infinity, { isRelay: undefined }).detail, /keeps serving/);
    assert.equal(started, 1);
    // Edge 4: a relay that hangs has not written its minute row for ten minutes: the new one is made ready, then the old one is ended.
    const old = new Date(Date.now() - 11 * 60_000), order: string[] = [];
    writeFileSync(join(dir, 'capacity.json'), '[]'); utimesSync(join(dir, 'capacity.json'), old, old); utimesSync(url, old, old);
    clock = Date.now(); asked = 0;
    const next = { pid: process.pid + 1, gen: 1, buildId: 'new', startedAt: start.startedAt, mainListening: false, busy: false };
    const hung = swap(Infinity, { expectedBuildId: 'new', startNew: () => { order.push('start'); return { ok: true, handoverUrl: 'http://127.0.0.1:2' }; }, probeHandover: () => next,
      stopGen: gen => { order.push(`stop g${gen}`); }, postHandover: (_u, path) => { order.push(path.split('/').at(-1)!); return { ok: order.filter(o => o === 'take').length > 2 }; } });
    assert.equal(hung.ok, true, hung.detail);
    assert.deepEqual(order, ['start', 'stop g0', 'take', 'take', 'take']);
    // It wrote its row a minute ago: only busy.
    writeFileSync(join(dir, 'capacity.json'), '[]'); clock = Date.now() + 60_000; rmSync(join(dir, 'current-gen'), { force: true });
    assert.match(swap(Infinity).detail, /does not answer; it keeps serving/);
    // Edge 5: a generation that ends takes only its own address away.
    clearRelayUrl(url, process.pid + 1);
    assert.match(readFileSync(url, 'utf8'), /127\.0\.0\.1/);
    clearRelayUrl(url, process.pid);
    assert.equal(existsSync(url), false);
    ctx.recorder.event('relay-answers-at-once', { silent: silent.detail });
    return { ok: true };
  },
}];
