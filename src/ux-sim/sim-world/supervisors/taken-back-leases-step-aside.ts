import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  issueStaticLease, lockStaticLeases, moveTakenBackStaticLeases, readAllStaticLeaseRecords, readStaticLeaseRecords, renewStaticLease, revokeStaticLeases,
  STATIC_LEASE_LEDGER_DIR, STATIC_LEASE_REVOKED_LEDGER_DIR, type StaticLeaseDeps,
} from '../../../secret/static-lease.js';
import type { SimWorldScenario } from '../types.js';

const revokedOf = (root: string, leaseId: string) => readAllStaticLeaseRecords(root).find((r) => r.leaseId === leaseId)!;

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'TAKEN-BACK-LEASES-STEP-ASIDE',
  title: 'Old taken-back leases move aside and their keys are refused',
  async run({ universeRoot, recorder, seed }) {
    const host = `sim-lease-host-${seed}`;
    const value = `synthetic-lease-value-${seed}`;
    const oldNow = Date.UTC(2026, 0, 1);
    let now = oldNow;
    writeFileSync(join(universeRoot, 'secret-lease-policy.json'), JSON.stringify({
      items: { openrouter: { allowedHosts: [host] } },
    }), { mode: 0o600 });
    const deps: StaticLeaseDeps = {
      configDir: () => universeRoot,
      now: () => now,
      readSourceValue: async () => value,
      spotHost: () => false,
      tailnetStatus: () => ({ Peer: { fixture: { HostName: host, DNSName: `${host}.synthetic.ts.net` } } }),
      ssh: () => ({ status: 0 }),
      log: (_category, event, fields) => recorder.event(event, fields),
    };

    const issued = await issueStaticLease({ id: 'openrouter', to: host }, deps);
    assert.equal(issued.ok, true, 'the real issue path must create the host record');
    if (!issued.ok) return { ok: false, diff: 'issue refused' };
    const revoked = await revokeStaticLeases({ leaseId: issued.record.leaseId }, deps);
    assert.equal(Array.isArray(revoked), true);
    if (!Array.isArray(revoked)) return { ok: false, diff: 'revoke refused' };
    assert.equal(revoked[0]?.result, 'removed');

    now += 24 * 60 * 60 * 1000 + 1;
    const unlock = lockStaticLeases(deps);
    unlock();

    const source = join(universeRoot, STATIC_LEASE_LEDGER_DIR, `${issued.record.leaseId}.json`);
    const side = join(universeRoot, STATIC_LEASE_REVOKED_LEDGER_DIR, `${issued.record.leaseId}.json`);
    // Independent literal check for the first done-when clause: the record is in the side folder and remains readable.
    assert.equal(existsSync(source), false, 'moved records leave the live folder');
    assert.equal(existsSync(side), true, 'old taken-back records are in static-revoked');
    assert.equal(JSON.parse(readFileSync(side, 'utf8')).leaseId, issued.record.leaseId);

    // Independent literal check for the second clause: the real renewal door refuses the moved key.
    const refused = await renewStaticLease({ id: 'openrouter', to: host }, deps);
    assert.equal(refused.ok, false);
    if (refused.ok) return { ok: false, diff: 'moved key was accepted' };
    assert.equal(refused.reason, 'revoked');
    assert.equal(readAllStaticLeaseRecords(universeRoot).some((r) => r.leaseId === issued.record.leaseId), true, 'no record was deleted');
    assert.equal(readStaticLeaseRecords(universeRoot).some((r) => r.leaseId === issued.record.leaseId), false, 'the ledger that is read often does not read it');

    // E1: a pending take-back is retained in the live folder.
    const pendingHost = `${host}-pending`;
    const pending = await issueStaticLease({ id: 'openrouter', to: pendingHost }, {
      ...deps, policy: () => ({ allowedHosts: [pendingHost] }),
      tailnetStatus: () => ({ Peer: { fixture: { HostName: pendingHost, DNSName: `${pendingHost}.synthetic.ts.net` } } }),
    });
    if (!pending.ok) return { ok: false, diff: 'pending fixture issue refused' };
    const pendingRecord = { ...pending.record, revokePending: true, revokedAt: new Date(oldNow).toISOString() };
    writeFileSync(join(universeRoot, STATIC_LEASE_LEDGER_DIR, `${pending.record.leaseId}.json`), `${JSON.stringify(pendingRecord)}\n`);

    // E2: a live lease on the same machine keeps the older taken-back record in place.
    const liveHost = `${host}-live`;
    const liveDeps = { ...deps, policy: () => ({ allowedHosts: [liveHost] }),
      tailnetStatus: () => ({ Peer: { fixture: { HostName: liveHost, DNSName: `${liveHost}.synthetic.ts.net` } } }) };
    const old = await issueStaticLease({ id: 'openrouter', to: liveHost }, liveDeps);
    if (!old.ok) return { ok: false, diff: 'live fixture issue refused' };
    await revokeStaticLeases({ leaseId: old.record.leaseId }, liveDeps);
    const live = await issueStaticLease({ id: 'openrouter', to: liveHost }, liveDeps);
    if (!live.ok) return { ok: false, diff: 'live replacement issue refused' };
    const unlockAgain = lockStaticLeases(liveDeps);
    unlockAgain();
    assert.equal(existsSync(join(universeRoot, STATIC_LEASE_LEDGER_DIR, `${old.record.leaseId}.json`)), true);
    assert.equal(existsSync(join(universeRoot, STATIC_LEASE_REVOKED_LEDGER_DIR, `${old.record.leaseId}.json`)), false);
    assert.equal(existsSync(join(universeRoot, STATIC_LEASE_LEDGER_DIR, `${pending.record.leaseId}.json`)), true);
    // E3: tidying never stops a lease. Three taken-back records on machines of their own; one name is in the side folder already.
    now += 24 * 60 * 60 * 1000 + 1;
    const sideDir = join(universeRoot, STATIC_LEASE_REVOKED_LEDGER_DIR), away = `${sideDir}.away`, liveDir = join(universeRoot, STATIC_LEASE_LEDGER_DIR);
    const ids = ['sl_taken', 'sl_free1', 'sl_free2'];
    for (const leaseId of ids) writeFileSync(join(liveDir, `${leaseId}.json`), JSON.stringify({ ...revokedOf(universeRoot, issued.record.leaseId), leaseId, target: `${host}-${leaseId}` }));
    writeFileSync(join(sideDir, 'sl_taken.json'), 'an older file of this name');
    const inLedger = () => ids.filter((id) => existsSync(join(liveDir, `${id}.json`)));
    const skips: Record<string, unknown>[] = [];
    const watched: StaticLeaseDeps = { ...deps, log: (_c, event, fields) => { if (event === 'secret.lease.move-skipped') skips.push(fields); } };
    const nextWorks = async () => { const again = await issueStaticLease({ id: 'openrouter', to: host }, watched); return again.ok && Array.isArray(await revokeStaticLeases({ leaseId: again.record.leaseId }, watched)); };
    // The side folder cannot be written: a file stands in its place.
    renameSync(sideDir, away); writeFileSync(sideDir, 'not a folder');
    lockStaticLeases(watched)();
    const blocked = { left: inLedger().length, told: skips.length, works: await nextWorks() };
    rmSync(sideDir); renameSync(away, sideDir);
    // One pass takes no more than its share, and the name that is taken stays and is told.
    const one = moveTakenBackStaticLeases(watched, 1).length;
    lockStaticLeases(watched)();
    const taken = { one, left: inLedger(), old: readFileSync(join(sideDir, 'sl_taken.json'), 'utf8'), told: skips.length > blocked.told, works: await nextWorks() };
    recorder.event('taken-back-leases-never-stop', { blocked, taken });
    assert.deepEqual(blocked, { left: 3, told: 1, works: true }, 'a side folder that cannot be written stops no lease');
    assert.deepEqual({ ...taken, one: one <= 1 }, { one: true, left: ['sl_taken'], old: 'an older file of this name', told: true, works: true }, 'a taken name stops no lease and is not overwritten');
    recorder.event('taken-back-leases-step-aside', { moved: issued.record.leaseId, refused: refused.reason, pending: true, liveLeaseKept: true });
    return { ok: true };
  },
}];
