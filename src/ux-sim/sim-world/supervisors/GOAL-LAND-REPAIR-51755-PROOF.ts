// Lifecycle setsid/double-fork/sync-busy/reaper/Windows/inherited-fd: N/A; no process ownership.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { finish, submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetOpsValuesMemo, setOpsValue, showRows } from '../../../kit/ops-values/live.js';
import { movedGateHostSet, readShareAndPool } from '../../../kit/resource-facts/check-pool.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { hostAllowed, hostsFor, pickHost } from '../../../kit/resource-facts/route.js';
import { stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MAIN = 'a'.repeat(40);
const HEAD = (n: number) => String(n).padStart(40, 'b');

function gateHostEvent(host: string, priority: number, fixed: boolean, at: string, health: 'healthy' | 'unhealthy' = 'healthy') {
  const cap = (probe: string) => ({ ok: health === 'healthy', at, last_pass: at, probe, detail: health === 'healthy' ? 'passed' : 'failed' });
  return {
    event: 'world-actor' as const,
    at,
    by: 'loop:guardian',
    actor: {
      id: `host:${host}`,
      kind: 'host' as const,
      mode: 'owner' as const,
      registered: true,
      host,
      owner: 'RES',
      meta: {
        health,
        roles: ['gate'],
        tags: ['role:gate', fixed ? 'billing:fixed' : 'billing:spot', 'capability:gate-mirror'],
        priority,
        paid: !fixed,
        paidApproved: true,
        preemptible: !fixed,
        ncpu: 16,
        load1: 0.5,
        loadAt: at,
        memAvailGb: 64,
        diskFreeMb: 100_000,
        readiness: {
          verdict: health === 'healthy' ? 'ready' : 'not-ready',
          at,
          passed: health === 'healthy' ? ['base', 'gate_role', 'impl_role', 'unheld', 'disk', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'data_disk'] : [],
          failed: health === 'healthy' ? [] : ['base'],
        },
        capability: {
          base: cap('probeHostBase'),
          gate_runtime: cap('probeGateRuntime'),
          gate_mirror: cap('probeGateMirror'),
          pty_spawn: cap('probePtySpawn'),
          data_disk: cap('probeHostBase'),
        },
        guardian: { capacity: { cores: 16, memGb: 64, memTotalGb: 64 } },
        ...(!fixed ? { spotProfile: { tailnetIp: null, ramGiB: 64 } } : {}),
      },
    },
  };
}

function handHostEvent(host: string, at: string) {
  const base = gateHostEvent(host, 50, false, at);
  return {
    ...base,
    actor: {
      ...base.actor,
      meta: {
        ...base.actor.meta,
        roles: ['hand'],
        tags: ['role:hand', 'billing:spot', 'capability:gate-mirror'],
      },
    },
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const root = mkdtempSync(join(tmpdir(), 'land-repair-51755-'));
  const ledger = join(root, 'resource-ledger.jsonl');
  const t0 = Date.now();
  const at = new Date(t0).toISOString();

  const initialGateHosts = ['fixed-g1', 'fixed-g2', 'cloud-g1', 'cloud-g2', 'cloud-g3'];
  const events = [
    gateHostEvent('fixed-g1', 10, true, at),
    gateHostEvent('fixed-g2', 20, true, at),
    gateHostEvent('cloud-g1', 30, false, at),
    gateHostEvent('cloud-g2', 40, false, at),
    gateHostEvent('cloud-g3', 50, false, at),
    handHostEvent('hand-1', at),
  ];
  writeFileSync(ledger, events.map(e => JSON.stringify(e)).join('\n') + '\n');
  const snapPath = stageSlotsSnapshotPath(root);
  mkdirSync(dirname(snapPath), { recursive: true });
  writeFileSync(snapPath, JSON.stringify({
    at,
    stages: {
      test: { cap: 8, hostOrder: initialGateHosts },
      'cheap-check': { cap: 8, hostOrder: ['hand-1'] },
    },
  }));

  // Moved servers are all kept for the landing checks only while enough of those wait and nothing else does (#54540).
  mkdirSync(join(root, 'gate-desk'), { recursive: true });
  writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({
    lanes: [{ lane: 'cheap-check', queued: 40, running: 0 }, { lane: 'pregate', queued: 0, running: 0 }],
  }));

  const prevState = process.env.ELANOUS_STATE_DIR;
  const prevLedger = process.env.RESOURCE_FACTS_LEDGER;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  resetOpsValuesMemo();
  resetResourceFactsCache();

  try {
    let now = t0;
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    const probe = (host: string) => ({ host, reachable: true, load1: 0.5, ncpu: 16, diskFreeMb: 100_000 });
    const launch = (_job: Job) => process.pid;
    const facts = () => resourceFacts({ ledgerPath: ledger, now: new Date(now), fresh: true });
    const seedProbeReceipt = (spotHost: string) => {
      const key = 'receipt-probe-' + createHash('sha256').update(spotHost).digest('hex');
      const receiptPath = join(root, `${key}.json`);
      const incarnation = JSON.stringify([undefined, undefined]);
      writeFileSync(receiptPath, JSON.stringify({ key, attempt: 1, rc: 0, head: MAIN, main: MAIN, verdict: 'GREEN', failures: [] }));
      store.write({
        schema: 1, key, kind: 'receipt-probe', by: 'GUARDIAN', status: 'done', host: spotHost,
        params: { pr: '1', head: MAIN, main: MAIN, incarnation }, attempt: 1,
        submittedAt: at, queuedAt: at, startedAt: at, updatedAt: at, endedAt: at,
        result: { rc: 0, receiptPath },
      });
    };
    for (const spotHost of ['cloud-g1', 'cloud-g2', 'cloud-g3', 'cloud-g4']) seedProbeReceipt(spotHost);

    const assertRouteParity = (label: string, expectedMoved: readonly string[], expectedUnmoved: readonly string[]) => {
      const f = facts();
      const pickOpts = { facts: f, probe, stateRoot: root, nowMs: now, recordDispatch: false, leaseFull: new Set<string>(), inflight: {}, capacities: {} };
      const pickPre = pickHost('pregate', pickOpts);
      const pickCheap = pickHost('cheap-check', { ...pickOpts, exclude: ['hand-1'] });
      const listPre = hostsFor('pregate', { facts: f, probe, nowMs: now });
      const listCheap = hostsFor('cheap-check', { facts: f, probe, nowMs: now });
      for (const h of expectedMoved) {
        if (listPre.includes(h)) return fail(`${label}-hostsFor-pregate-still-has`, { h, listPre });
        if (!listCheap.includes(h)) return fail(`${label}-hostsFor-cheap-missing`, { h, listCheap });
        if (hostAllowed(h, 'pregate', f, now)?.ok !== false) return fail(`${label}-hostAllowed-pregate-still-ok`, { h, res: hostAllowed(h, 'pregate', f, now) });
        if (hostAllowed(h, 'cheap-check', f, now)?.ok !== true) return fail(`${label}-hostAllowed-cheap-refused`, { h, res: hostAllowed(h, 'cheap-check', f, now) });
        if (pickPre.candidates.includes(h)) return fail(`${label}-pickHost-pregate-candidate`, { h, candidates: pickPre.candidates });
        if (!pickCheap.candidates.includes(h)) return fail(`${label}-pickHost-cheap-missing-candidate`, { h, candidates: pickCheap.candidates });
      }
      for (const h of expectedUnmoved) {
        if (!listPre.includes(h)) return fail(`${label}-hostsFor-pregate-missing`, { h, listPre });
        if (listCheap.includes(h)) return fail(`${label}-hostsFor-cheap-still-has`, { h, listCheap });
        if (hostAllowed(h, 'pregate', f, now)?.ok !== true) return fail(`${label}-hostAllowed-pregate-refused`, { h, res: hostAllowed(h, 'pregate', f, now) });
        if (hostAllowed(h, 'cheap-check', f, now)?.ok !== false) return fail(`${label}-hostAllowed-cheap-still-ok`, { h, res: hostAllowed(h, 'cheap-check', f, now) });
        if (!pickPre.candidates.includes(h)) return fail(`${label}-pickHost-pregate-missing-candidate`, { h, candidates: pickPre.candidates });
        if (pickCheap.candidates.includes(h)) return fail(`${label}-pickHost-cheap-candidate`, { h, candidates: pickCheap.candidates });
      }
      return null;
    };

    // F1: Permanent 60% replaced by expiring 60% with the exact same host list must sync pool row `until` and return hosts after expiry.
    const setPerm60 = await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 60, by: 'OP', why: 'perm 60' }, { stateRoot: root, now: new Date(now) });
    assert.equal(setPerm60.ok, true, setPerm60.error);
    const untilMs = now + 60_000;
    now += 1_000;
    const setExp60 = await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 60, by: 'OP', why: 'expiring 60', untilMs }, { stateRoot: root, now: new Date(now) });
    assert.equal(setExp60.ok, true, setExp60.error);
    const poolRowExp = showRows({ stateRoot: root, now: new Date(now) }).rows.find(r => r.key === 'land-train.yaml#check_pool_hosts');
    if (!poolRowExp?.ledger || poolRowExp.ledger.until !== new Date(untilMs).toISOString()) {
      return fail('F1-pool-until-not-synced', { poolRowExp, expectedUntil: new Date(untilMs).toISOString() });
    }
    const parityExp60 = assertRouteParity('F1-active-60', ['fixed-g1', 'fixed-g2', 'cloud-g1'], ['cloud-g2', 'cloud-g3']);
    if (parityExp60) return parityExp60;

    // Advance clock past expiry: share returns to 0 and all 5 gate hosts return to pregate.
    now = untilMs + 10_000;
    const parityExpired = assertRouteParity('F1-expired', [], initialGateHosts);
    if (parityExpired) return parityExpired;

    // F2: Membership & health changes after setting share=60% converge both the pool and the ledger to ceil(N*share/100).
    const set60 = await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 60, by: 'OP', why: 'share 60 for membership test' }, { stateRoot: root, now: new Date(now) });
    assert.equal(set60.ok, true, set60.error);
    const parityInit60 = assertRouteParity('F2-init-60', ['fixed-g1', 'fixed-g2', 'cloud-g1'], ['cloud-g2', 'cloud-g3']);
    if (parityInit60) return parityInit60;

    // Mark cloud-g1 unhealthy -> 4 healthy gate hosts -> ceil(4*0.6)=3 -> fixed-g1, fixed-g2, cloud-g2.
    now += 10_000;
    appendFileSync(ledger, JSON.stringify(gateHostEvent('cloud-g1', 30, false, new Date(now).toISOString(), 'unhealthy')) + '\n');
    const parityUnhealthy = assertRouteParity('F2-unhealthy-cloud-g1', ['fixed-g1', 'fixed-g2', 'cloud-g2'], ['cloud-g3']);
    if (parityUnhealthy) return parityUnhealthy;
    const poolRowAfterUnhealthy = showRows({ stateRoot: root, now: new Date(now) }).rows.find(r => r.key === 'land-train.yaml#check_pool_hosts');
    if (String(poolRowAfterUnhealthy?.effective) !== 'fixed-g1,fixed-g2,cloud-g2') {
      return fail('F2-ledger-did-not-converge-on-unhealthy', { poolRowAfterUnhealthy });
    }

    // Restore cloud-g1 and add cloud-g4 -> 6 healthy gate hosts -> ceil(6*0.6)=4 -> fixed-g1, fixed-g2, cloud-g1, cloud-g2.
    now += 10_000;
    const atRestore = new Date(now).toISOString();
    appendFileSync(ledger, [
      JSON.stringify(gateHostEvent('cloud-g1', 30, false, atRestore, 'healthy')),
      JSON.stringify(gateHostEvent('cloud-g4', 60, false, atRestore, 'healthy')),
    ].join('\n') + '\n');
    const parityAdded = assertRouteParity('F2-added-cloud-g4', ['fixed-g1', 'fixed-g2', 'cloud-g1', 'cloud-g2'], ['cloud-g3', 'cloud-g4']);
    if (parityAdded) return parityAdded;
    const poolRowAfterAdd = showRows({ stateRoot: root, now: new Date(now) }).rows.find(r => r.key === 'land-train.yaml#check_pool_hosts');
    if (String(poolRowAfterAdd?.effective) !== 'fixed-g1,fixed-g2,cloud-g1,cloud-g2') {
      return fail('F2-ledger-did-not-converge-on-add', { poolRowAfterAdd });
    }

    // Real dispatch through gate-desk uses the converged pool.
    const cc = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '301', head: HEAD(301), main: MAIN } }, now).job;
    const d = liveDispatch(root, now, { launch });
    const ccAfter = store.read(cc.key);
    if (!ccAfter || ccAfter.status !== 'running') {
      return fail('F2-dispatch-did-not-start', { d, ccAfter });
    }
    finish(store, ccAfter.key, ccAfter.attempt, { rc: 0 }, now);

    // E1: Empty host list or unreadable state must never overwrite the ledger row to 'none' or treat failure as success.
    const emptySet = movedGateHostSet([], { stateRoot: root, nowMs: now });
    if (emptySet.size !== 0) return fail('E1-empty-hosts-not-empty', { emptySet: [...emptySet] });
    const poolRowAfterEmpty = showRows({ stateRoot: root, now: new Date(now) }).rows.find(r => r.key === 'land-train.yaml#check_pool_hosts');
    if (String(poolRowAfterEmpty?.effective) !== 'fixed-g1,fixed-g2,cloud-g1,cloud-g2') {
      return fail('E1-empty-hosts-clobbered-ledger', { poolRowAfterEmpty });
    }
    const corruptRoot = join(root, 'corrupt-state');
    mkdirSync(join(corruptRoot, 'nexus'), { recursive: true });
    writeFileSync(join(corruptRoot, 'nexus', 'world.db'), 'not-a-sqlite-db');
    const badRead = readShareAndPool(corruptRoot, now);
    if (badRead.hasLedgerShare || badRead.explicitPool !== null) {
      return fail('E1-corrupt-db-should-not-report-ledger', { badRead });
    }

    ctx.recorder.event('land.repair-51755-proof', {
      expUntil: poolRowExp.ledger.until,
      unhealthyPool: poolRowAfterUnhealthy?.effective,
      addedPool: poolRowAfterAdd?.effective,
    });
    return { ok: true };
  } finally {
    if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState;
    if (prevLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prevLedger;
    resetOpsValuesMemo();
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51755-PROOF',
  title: 'Check-pool syncs expiry, converges pool and ledger on host changes, and enforces route parity across all entry points',
  run,
}];
