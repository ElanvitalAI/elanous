import { fixtureConfigRoot } from './fixture-config-root.js';
// Lifecycle setsid/double-fork/sync-busy/reaper/Windows/inherited-fd: N/A; no process ownership.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { finish, submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, liveRoom, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetOpsValuesMemo, setOpsValue, showRows } from '../../../kit/ops-values/live.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { hostAllowed, hostsFor, pickHost } from '../../../kit/resource-facts/route.js';
import { measureStageSlots, stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MAIN = 'a'.repeat(40);
const HEAD = (n: number) => String(n).padStart(40, 'b');

function gateHostEvent(host: string, priority: number, fixed: boolean, at: string) {
  const cap = (probe: string) => ({ ok: true, at, last_pass: at, probe, detail: 'passed' });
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
        health: 'healthy',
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
          verdict: 'ready',
          at,
          passed: ['base', 'gate_role', 'impl_role', 'unheld', 'disk', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'data_disk'],
          failed: [],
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
  const root = mkdtempSync(join(tmpdir(), 'land-check-pool-'));
  const ledger = join(root, 'resource-ledger.jsonl');
  const t0 = Date.now();
  const at = new Date(t0).toISOString();

  const gateHosts = ['fixed-g1', 'fixed-g2', 'cloud-g1', 'cloud-g2', 'cloud-g3'];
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
      test: { cap: 8, hostOrder: gateHosts },
      'cheap-check': { cap: 8, hostOrder: ['hand-1'] },
    },
  }));

  const prevState = process.env.ELANOUS_STATE_DIR;
  const prevLedger = process.env.RESOURCE_FACTS_LEDGER;
  process.env.ELANOUS_STATE_DIR = root;
  const restoreConfig = fixtureConfigRoot(root);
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
    for (const spotHost of ['cloud-g1', 'cloud-g2', 'cloud-g3']) {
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
    }

    const assertRouteParity = (label: string, expectedMoved: readonly string[], expectedUnmoved: readonly string[]) => {
      const f = facts();
      const pickOpts = { facts: f, probe, stateRoot: root, nowMs: now, recordDispatch: false, leaseFull: new Set<string>(), inflight: {}, capacities: {} };
      const pickPre = pickHost('pregate', pickOpts);
      const pickCheap = pickHost('cheap-check', { ...pickOpts, exclude: ['hand-1'] });
      for (const h of expectedMoved) {
        if (hostAllowed(h, 'pregate', f)?.ok !== false) return fail(`${label}-hostAllowed-pregate-still-ok`, { h, res: hostAllowed(h, 'pregate', f) });
        if (hostAllowed(h, 'cheap-check', f)?.ok !== true) return fail(`${label}-hostAllowed-cheap-refused`, { h, res: hostAllowed(h, 'cheap-check', f) });
        if (pickPre.candidates.includes(h)) return fail(`${label}-pickHost-pregate-candidate`, { h, candidates: pickPre.candidates });
        if (!pickCheap.candidates.includes(h)) return fail(`${label}-pickHost-cheap-missing-candidate`, { h, candidates: pickCheap.candidates });
      }
      for (const h of expectedUnmoved) {
        if (hostAllowed(h, 'pregate', f)?.ok !== true) return fail(`${label}-hostAllowed-pregate-refused`, { h, res: hostAllowed(h, 'pregate', f) });
        if (hostAllowed(h, 'cheap-check', f)?.ok !== false) return fail(`${label}-hostAllowed-cheap-still-ok`, { h, res: hostAllowed(h, 'cheap-check', f) });
        if (!pickPre.candidates.includes(h)) return fail(`${label}-pickHost-pregate-missing-candidate`, { h, candidates: pickPre.candidates });
        if (pickCheap.candidates.includes(h)) return fail(`${label}-pickHost-cheap-candidate`, { h, candidates: pickCheap.candidates });
      }
      if (expectedMoved.length > 0 && (!pickCheap.host || !expectedMoved.includes(pickCheap.host))) {
        return fail(`${label}-pickHost-cheap-did-not-pick-moved`, { pickCheap, expectedMoved });
      }
      if (expectedMoved.length === 0 && pickCheap.host !== null) {
        return fail(`${label}-pickHost-cheap-unexpected-host`, { pickCheap });
      }
      if (expectedUnmoved.length > 0 && (!pickPre.host || !expectedUnmoved.includes(pickPre.host))) {
        return fail(`${label}-pickHost-pregate-did-not-pick-unmoved`, { pickPre, expectedUnmoved });
      }
      if (expectedUnmoved.length === 0 && pickPre.host !== null) {
        return fail(`${label}-pickHost-pregate-unexpected-host`, { pickPre });
      }
      return null;
    };

    const seen = (queued: number, ageMin = 0) => { mkdirSync(join(root, 'gate-desk'), { recursive: true }); writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({ at: new Date(now - ageMin * 60_000).toISOString(), lanes: [{ lane: 'cheap-check', queued, running: 0 }] })); };
    // 1. Baseline at share = 0: all 5 gate hosts serve pregate; cheap-check only sees hand-1.
    const set0 = await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 0, by: 'OP', why: 'baseline 0' }, { stateRoot: root, now: new Date(now) });
    assert.equal(set0.ok, true, set0.error);
    const pregate0 = hostsFor('pregate', { facts: facts(), probe, nowMs: now });
    const cheap0 = hostsFor('cheap-check', { facts: facts(), probe, nowMs: now });
    for (const h of gateHosts) {
      if (!pregate0.includes(h)) {
        const cur = facts();
        const f = cur.hosts.find(x => x.host === h);
        return fail('baseline-pregate-missing', { h, pregate0, warnings: cur.warnings, hosts: cur.hosts.map(x => x.host), f });
      }
      if (cheap0.includes(h)) return fail('baseline-cheap-should-not-have-gate', { h, cheap0 });
    }
    const parity0 = assertRouteParity('share-0', [], gateHosts);
    if (parity0) return parity0;

    // Start one hand check (pregate-light) on fixed-g1 before raising share.
    const pg1 = submit(store, kinds, { kind: 'pregate-light', by: 'hand-line', params: { pr: '101', head: HEAD(101), prefer_host: 'fixed-g1' } }, now).job;
    const d1 = liveDispatch(root, now, { launch });
    const pg1Running = store.read(pg1.key);
    if (!pg1Running || pg1Running.status !== 'running' || !pg1Running.host) {
      return fail('pregate-did-not-start', { d1, pg1Running });
    }
    const busyGateHost = pg1Running.host;

    // 2. Raise share to 60% (3 of 5: fixed-g1, fixed-g2, cloud-g1) while both lines have queued work (C1 + E1 + U1).
    now += 10_000;
    const set60 = await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 60, by: 'OP', why: 'grow share to 60' }, { stateRoot: root, now: new Date(now) });
    assert.equal(set60.ok, true, set60.error);
    const shown40 = showRows({ stateRoot: root, now: new Date(now) });
    const poolRow40 = shown40.rows.find(r => r.key === 'land-train.yaml#check_pool_hosts');
    if (!poolRow40 || !poolRow40.ledger || String(poolRow40.effective) === 'none') {
      return fail('pool-ledger-row-not-updated-at-share-60', { poolRow40 });
    }
    seen(20); // the landing checks need every moved server
    const parity60 = assertRouteParity('share-60', ['fixed-g1', 'fixed-g2', 'cloud-g1'], ['cloud-g2', 'cloud-g3']);
    if (parity60) return parity60;

    // Queue 9 cheap-check jobs (more than hand-1's 4 + fixed-g1's 4 = 8 slots) and another pregate-light job while busyGateHost is still running pg1.
    const ccs = [201, 202, 203, 204, 205, 206, 207, 208, 209].map((pr) =>
      submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(pr), head: HEAD(pr), main: MAIN } }, now).job,
    );
    const pg2 = submit(store, kinds, { kind: 'pregate-light', by: 'hand-line', params: { pr: '102', head: HEAD(102) } }, now).job;

    const d2 = liveDispatch(root, now, { launch });
    // E1: busyGateHost must NOT receive a cheap-check while pg1 is still running on it.
    const cheapOnBusyWhileRunning = ccs.map(j => store.read(j.key)).find(j => j?.host === busyGateHost);
    if (cheapOnBusyWhileRunning) {
      return fail('E1-moved-while-hand-check-running', { busyGateHost, cheapOnBusyWhileRunning, d2 });
    }
    // The idle moved gate servers MUST take cheap-check jobs immediately in the same step.
    const runningCheapHosts = ccs.map(j => store.read(j.key)).filter(j => j?.status === 'running').map(j => j!.host!);
    if (!runningCheapHosts.some(h => gateHosts.includes(h))) {
      return fail('C1-idle-gate-server-not-taken-at-share-60', { runningCheapHosts, d2 });
    }
    // pg2 must run on a remaining pregate gate server (not in the moved pool).
    const pg2After = store.read(pg2.key);
    if (!pg2After || pg2After.status !== 'running' || !pg2After.host) {
      return fail('U1-pregate-starved-at-share-60', { pg2After, d2 });
    }

    // Now finish pg1 on busyGateHost and raise cheap-check stage cap so freed busyGateHost can take a job; on the next dispatch, busyGateHost moves to cheap-check!
    now += 10_000;
    finish(store, pg1Running.key, pg1Running.attempt, { rc: 0 }, now);
    const ccMore = [210, 211, 212, 213].map((pr) =>
      submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(pr), head: HEAD(pr), main: MAIN } }, now).job,
    );
    liveDispatch(root, now, { launch, laneCap: (lane) => lane === 'cheap-check' ? 16 : 8 });
    const ccOnFreed = [...ccs, ...ccMore].map(j => store.read(j.key)).filter(j => j?.status === 'running').map(j => j!.host!);
    if (!ccOnFreed.includes(busyGateHost)) {
      return fail('E1-not-moved-after-hand-check-ended', { busyGateHost, ccOnFreed });
    }

    // 3. Raise share to 100%: ALL 5 gate servers (including both fixed servers) join cheap-check.
    now += 10_000;
    const set100 = await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 100, by: 'OP', why: 'full share' }, { stateRoot: root, now: new Date(now) });
    assert.equal(set100.ok, true, set100.error);
    seen(20);
    const cheap100 = hostsFor('cheap-check', { facts: facts(), probe, nowMs: now });
    const pregate100 = hostsFor('pregate', { facts: facts(), probe, nowMs: now });
    for (const h of gateHosts) {
      if (!cheap100.includes(h)) return fail('share-100-missing-gate-in-cheap-check', { h, cheap100 });
      if (pregate100.includes(h)) return fail('share-100-gate-still-in-pregate', { h, pregate100 });
    }
    const parity100 = assertRouteParity('share-100', gateHosts, []);
    if (parity100) return parity100;

    // DESK-SHARES-CHECK-SERVERS: a moved server that no landing check needs takes the other checks (12-23 20:03: 179 waited, 31 servers idle).
    const open = () => hostsFor('pregate', { facts: facts(), probe, nowMs: now }).filter(h => gateHosts.includes(h)).length;
    for (const j of store.list().filter(x => x.status === 'running' || x.status === 'queued')) { if (j.status === 'running') finish(store, j.key, j.attempt, { rc: 0 }, now); else store.write({ ...j, status: 'cancelled' }); }
    const waits = submit(store, kinds, { kind: 'pregate-light', by: 'hand-line', params: { pr: '301', head: HEAD(301) } }, now).job;
    seen(gateHosts.length); liveDispatch(root, now, { launch });
    if (open() !== 0 || store.read(waits.key)?.status !== 'queued') return fail('landing-checks-lost-their-servers', { open: open(), job: store.read(waits.key) });
    seen(2);
    if (open() !== gateHosts.length - 3) return fail('two-landing-checks-keep-three-servers', { open: open() });
    seen(0, 30);
    if (open() !== gateHosts.length - 1) return fail('an-old-count-still-decides', { open: open() });
    seen(0);
    const lent = liveDispatch(root, now, { launch }), took = store.read(waits.key);
    if (took?.status !== 'running' || !took.host || !gateHosts.includes(took.host)) return fail('idle-moved-servers-left-the-other-checks-waiting', { took, waiting: lent.waiting });
    if (!hostsFor('cheap-check', { facts: facts(), probe, nowMs: now }).includes(took.host)) return fail('a-lent-server-left-the-pool', { host: took.host });

    // FREE-CHECK-PLACES-ARE-LENT: 8 landing checks wait, 4 may run at once, every server has 2 free places. Three servers were kept, 6 places for 4 checks.
    const places = (limit: number, busy: Record<string, 'landing' | 'light'> = {}) => {
      const hosts = (who: 'landing' | 'light') => Object.fromEntries(gateHosts.map(h => [h, busy[h] === who ? { running: 1, free: 1 } : { running: 0, free: 2 }]));
      const running = Object.values(busy).filter(b => b === 'landing').length;
      writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({ at: new Date(now).toISOString(), lanes: [
        { lane: 'cheap-check', queued: 8, running, capRoom: limit - running, hosts: hosts('landing') }, { lane: 'pregate', queued: 50, running: 0, hosts: hosts('light') }] }));
      return hostsFor('pregate', { facts: facts(), probe, nowMs: now }).filter(h => gateHosts.includes(h));
    };
    if (places(4).length !== gateHosts.length - 2) return fail('free-places-beyond-the-landing-limit-are-not-lent', { open: places(4) });
    // The landing checks can use all six: nothing is lent, and a server that runs one is never lent.
    if (places(6).length !== gateHosts.length - 3) return fail('a-place-the-landing-checks-can-use-was-lent', { open: places(6) });
    const landingOn = gateHosts.slice(0, 2), open2 = places(4, { [landingOn[0]!]: 'landing', [landingOn[1]!]: 'landing' });
    if (open2.some(h => landingOn.includes(h)) || open2.length !== gateHosts.length - 2) return fail('a-server-with-a-landing-check-was-lent', { open2, landingOn });
    // Where light checks run no landing check starts: five such servers cover nothing, so none beyond the two is lent.
    const allLight = places(4, Object.fromEntries(gateHosts.map(h => [h, 'light' as const])));
    if (allLight.length !== gateHosts.length - 3) return fail('servers-with-light-checks-counted-for-landing', { allLight });
    // LIGHT-LIMIT-SEES-KEPT-SERVERS: the light checks' limit counts the servers kept at this minute too.
    places(6);
    const light = measureStageSlots({ now, stateRoot: root }).snapshot.stages.test as { lane?: { closed: ReadonlyArray<{ host: string; why: string }> } } | undefined;
    const seenBy = light?.lane?.closed.filter(c => c.why === 'moved to cheap-check pool') ?? null;
    if (!seenBy || seenBy.length) return fail('the-light-limit-left-out-kept-servers', { seenBy });

    // 4. Drop share back to 0%: gate servers return to pregate and leave cheap-check.
    now += 10_000;
    const setBack0 = await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 0, by: 'OP', why: 'back to 0' }, { stateRoot: root, now: new Date(now) });
    assert.equal(setBack0.ok, true, setBack0.error);
    const shown0 = showRows({ stateRoot: root, now: new Date(now) });
    const poolRow0 = shown0.rows.find(r => r.key === 'land-train.yaml#check_pool_hosts');
    if (String(poolRow0?.effective) !== 'none') {
      return fail('pool-ledger-row-not-reset-at-share-0', { poolRow0 });
    }
    const cheapBack0 = hostsFor('cheap-check', { facts: facts(), probe, nowMs: now });
    const pregateBack0 = hostsFor('pregate', { facts: facts(), probe, nowMs: now });
    for (const h of gateHosts) {
      if (!pregateBack0.includes(h)) return fail('share-0-gate-not-returned-to-pregate', { h, pregateBack0 });
      if (cheapBack0.includes(h)) return fail('share-0-gate-still-in-cheap-check', { h, cheapBack0 });
    }
    const parityBack0 = assertRouteParity('share-back-0', [], gateHosts);
    if (parityBack0) return parityBack0;

    ctx.recorder.event('land.check-servers-follow-share', {
      pregate0, cheap0, runningCheapHosts, ccOnFreed, cheap100, pregateBack0,
    });
    return { ok: true };
  } finally {
    restoreConfig();
    if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState;
    if (prevLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prevLedger;
    resetOpsValuesMemo();
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'LAND-CHECK-SERVERS-FOLLOW-SHARE',
  title: 'Hand-line check servers move to the train cheap-check pool as system_share_pct grows and return when it drops',
  run,
}];
