import { expect, spyOn, test } from 'bun:test';
import { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as runner from './runner.js';
import { readHostLedgerStrict, recordHeartbeat } from '../../nexus/host-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../nexus/paths.js';
import { writeHost, type HostWrite } from '../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import * as slots from '../stage-slots/live.js';
import * as placement from './placement.js';
import { resetResourceFactsCache } from '../resource-facts/index.js';
import { liveWriteRows } from '../host-readiness/live.js';
import { submit } from './index.js';
import { capacityLedgerPath, deskRoot, liveDeskStore, liveDispatch, liveDispatchRoom, loadJobKinds } from './live.js';

test('live dispatch narrows host_registry jobs using the world registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-world-registry-'));
  const previousRoot = getTestStateRoot();
  const previousState = process.env.ELANOUS_STATE_DIR;
  const previousLedger = process.env.RESOURCE_FACTS_LEDGER;
  const ledgerPath = resourceLedgerPath(root);
  const now = new Date();
  // This test proves registry narrowing; host load/readiness placement has its own fixtures.
  const place = spyOn(placement, 'gatePlacement').mockImplementation(() => ({ candidates }) => candidates.map(h => h.host));
  const room = spyOn(slots, 'liveLaneHosts').mockReturnValue([]);
  const launch = spyOn(runner, 'spawnDeskRunner').mockImplementation(() =>
    Object.assign(new ChildProcess(), { pid: process.pid }));
  try {
    setTestStateRoot(root);
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = ledgerPath;
    const write = (op: HostWrite['op'], host: string, health?: string) => {
      expect(writeHost({ op, host, health, by: 'GUARDIAN', reason: 'desk regression fixture' }, { ledgerPath, now }).result).toBe('applied');
    };
    write('add', 'world-ready', 'ready');
    write('add', 'world-degraded', 'degraded');
    write('add', 'world-retired', 'ready');
    write('add', 'world-removed', 'ready');
    write('add', 'world-down', 'down');
    write('retire', 'world-retired');
    write('rm', 'world-removed');

    // Current e4 policy requires measured userns capability; keep the registry assertions unchanged.
    now.setTime(now.getTime() + 1);
    liveWriteRows(['world-ready', 'world-degraded'].map(host => ({ host, row: {
      verdict: 'ready' as const, at: now.toISOString(), failed: [], passed: ['userns'],
    } })), ledgerPath, now);
    resetResourceFactsCache();

    const excluded = ['world-down', 'world-removed', 'world-retired'];
    for (const host of excluded) recordHeartbeat(host, 'abc', now.getTime());
    const nexus = readHostLedgerStrict();
    expect(Object.keys(nexus?.hosts ?? {}).sort()).toEqual(excluded);

    mkdirSync(deskRoot(root), { recursive: true });
    const setRoom = (hosts: string[]) => writeFileSync(capacityLedgerPath(root), JSON.stringify({
      v: 1, id: 'room', type: 'room', at: now.toISOString(), by: 'GUARDIAN', why: 'fixture',
      lanes: { 'test-run': hosts.map((host) => ({ host, slots: 1, freeSlots: 1, leaseId: host, grantedAt: now.toISOString(), expiresAt: null })) },
    }) + '\n');
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    for (const cell of ['ready-job', 'degraded-job', 'blocked-job']) {
      submit(store, kinds, { kind: 'e4-evidence', by: 'TC', params: { cell, build: 'abc', version: '0.4.7' } }, now.getTime());
    }

    setRoom(['world-ready', 'world-degraded', ...excluded]);
    const first = liveDispatch(root, now.getTime());
    expect(first.launched.map(({ kind, host }) => `${kind}@${host}`).sort()).toEqual([
      'e4-evidence@world-degraded', 'e4-evidence@world-ready',
    ]);

    setRoom(excluded);
    const second = liveDispatch(root, now.getTime() + 1);
    expect(second.launched).toEqual([]);
    expect(second.queued['e4-evidence']?.count).toBe(1);
    expect(launch).toHaveBeenCalledTimes(2);
    const persisted = JSON.parse(readFileSync(join(deskRoot(root), 'last-dispatch.json'), 'utf8'));
    expect(persisted.stalled['test-run'].why).toBe(
      'registry-miss: lane test-run — room hosts world-down,world-removed,world-retired have no eligible entry in the world host registry',
    );
  } finally {
    launch.mockRestore();
    room.mockRestore();
    place.mockRestore();
    setTestStateRoot(previousRoot ?? null);
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousState;
    if (previousLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = previousLedger;
    rmSync(root, { recursive: true, force: true });
  }
});

test('live dispatch passes its own state root to the placement gate', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-placement-root-'));
  const place = spyOn(placement, 'gatePlacement').mockImplementation(() => () => []);
  try {
    liveDispatchRoom(root, Date.now());
    expect(place.mock.calls[0]?.[2]).toBe(root);
  } finally {
    place.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
