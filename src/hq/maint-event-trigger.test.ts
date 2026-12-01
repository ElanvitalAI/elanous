import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { decideAcquire, decideRelease, fileLeaseStore, parseLease, serializeLease } from './lease.js';
import type { HqMovePorts } from './promote.js';
import {
  classifyHqUnhealthyEvent,
  HQ_MAINT_EVENT_GRAPH_PATH,
  HQ_UNHEALTHY_TRIGGER_PATH,
  loadHqMaintEventPolicy,
  runHqMaintEventGraph,
} from './maint-event-trigger.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const PRIMARY = 'hq-primary';
const STANDBY = 'hq-standby';

describe('HQ-MAINT-EVENT-TRIGGER', () => {
  test('policy, maint-event graph, and hq-unhealthy trigger parse cleanly', () => {
    const policy = loadHqMaintEventPolicy();
    expect(policy.owner).toBe('GUARDIAN');
    expect(policy.scope).toBe('host');
    expect(policy.topic).toBe('hq.unhealthy');
    expect(policy.drillMarker).toBe('maint-drill');
    expect(policy.arbiterConfirmCount).toBe(3);

    const g1 = parseGraphTemplateYaml(readFileSync(HQ_MAINT_EVENT_GRAPH_PATH, 'utf8'), HQ_MAINT_EVENT_GRAPH_PATH);
    expect(g1.errors).toEqual([]);
    expect(g1.template?.graphId).toBe('hq-maint-event');

    const g2 = parseGraphTemplateYaml(readFileSync(HQ_UNHEALTHY_TRIGGER_PATH, 'utf8'), HQ_UNHEALTHY_TRIGGER_PATH);
    expect(g2.errors).toEqual([]);
    expect(g2.template?.graphId).toBe('hq-unhealthy');
  });

  test('event classification: maint-drill -> drill-transfer; 3x dual-detection -> emergency-transfer; unmarked short blip -> ignore', () => {
    const policy = loadHqMaintEventPolicy();
    // 1. maint-drill marker -> automatic TRANSFER
    expect(classifyHqUnhealthyEvent({ topic: 'hq.unhealthy', host: PRIMARY, marker: 'maint-drill' }, policy).route).toBe('drill-transfer');
    // 2. Real failure with 3x arbiter dual detection -> emergency TRANSFER
    expect(
      classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: PRIMARY, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 3 },
        policy,
      ).route,
    ).toBe('emergency-transfer');
    // 3. Unmarked short latency blip (<3 confirmations) -> 0 promotions (ignore)
    expect(
      classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: PRIMARY, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 2 },
        policy,
      ).route,
    ).toBe('ignore');
    // 4. Single-source failure without peer dual detection -> 0 promotions (ignore)
    expect(
      classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: PRIMARY, primaryProbeFailed: true, peerDetected: false, arbiterConfirmedCount: 3 },
        policy,
      ).route,
    ).toBe('ignore');
  });

  test('single injected maint-drill event runs full A3 promote -> maint -> handback -> checklist with 0 human commands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-maint-event-drill-'));
    temps.push(dir);
    let nowSec = 1_796_000_000;
    const ttlSeconds = 1500; // 출처: 내부 문서 `CONDUCTOR` (lease TTL)
    const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => nowSec);
    store.cas(null, serializeLease({ holder: PRIMARY, generation: 1, acquiredAt: nowSec, renewedAt: nowSec, ttlSeconds }));

    const policy = loadHqMaintEventPolicy();
    const mail: Record<string, string[]> = { [PRIMARY]: ['e1', 'e2', 'e3'], [STANDBY]: [] };
    const makeMovePorts = (from: string, to: string): HqMovePorts => ({
      preflight: () => (parseLease(store.read().raw)?.holder === from ? { ok: true, measurement: `holder=${from}` } : { ok: false, measurement: 'mismatch' }),
      finalSync: () => {
        mail[to] = [...mail[from]!];
        return { ok: true, measurement: `synced=${mail[to]!.length}` };
      },
      leaseSwitch: () => {
        const raw1 = store.read().raw;
        const cur = parseLease(raw1);
        if (!cur) return { ok: false, measurement: 'no lease' };
        const rel = decideRelease(cur, from, { holder: cur.holder, generation: cur.generation });
        if (!rel.ok || !store.cas(raw1, serializeLease(rel.next))) return { ok: false, measurement: 'release failed' };
        nowSec += 10;
        const raw2 = store.read().raw;
        const acq = decideAcquire(parseLease(raw2), to, nowSec, ttlSeconds);
        if (!acq.ok || !store.cas(raw2, serializeLease(acq.next))) return { ok: false, measurement: 'acquire failed' };
        return { ok: true, measurement: `lease=${to}` };
      },
      promoteServices: () => ({ ok: true, measurement: `services=${to}` }),
      verify: () => (parseLease(store.read().raw)?.holder === to ? { ok: true, measurement: `verified=${to}` } : { ok: false, measurement: 'verify-fail' }),
      rollback: () => ({ ok: true, measurement: 'noop' }),
    });

    const res = await runHqMaintEventGraph({
      policy,
      event: { topic: 'hq.unhealthy', host: PRIMARY, marker: 'maint-drill', reason: 'scheduled drill' },
      runsRoot: join(dir, 'runs'),
      ports: {
        promoteMovePorts: makeMovePorts(PRIMARY, STANDBY),
        handbackMovePorts: makeMovePorts(STANDBY, PRIMARY),
        standbyFederationUp: (h) => ({ ok: true, measurement: `federation up ${h}` }),
        stopPrimarySeatTabs: (h) => ({ ok: true, stoppedCount: 4, measurement: `stopped 4 seat tabs on ${h}` }),
        runMaintenance: () => ({ ok: true, worktreesBefore: 8, worktreesAfter: 3, refsBefore: 20, refsAfter: 6, measurement: 'cleaned' }),
        readLeaseHolder: () => parseLease(store.read().raw)?.holder ?? null,
        verifyZeroDataLoss: () => mail[PRIMARY]!.length === 3,
      },
    });

    expect(res.ok).toBe(true);
    expect(res.ignored).toBe(false);
    expect(res.path).toEqual(['classify-event', 'promote-full-a3', 'maint-cleanup', 'handback-primary', 'verify-checklist', 'done']);
    expect(res.checklist).toEqual({
      route: 'drill-transfer',
      standbyFederationUp: true,
      primaryTabsStopped: 4,
      worktreesBefore: 8,
      worktreesAfter: 3,
      refsBefore: 20,
      refsAfter: 6,
      finalLeaseHolder: PRIMARY,
      zeroDataLoss: true,
      humanCommands: 0,
      passed: true,
    });
    expect(readFileSync(res.ledgerPath, 'utf8')).toContain('checklist passed=true');
  });

  test('unmarked short latency blip results in 0 promotions (ignored)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-maint-event-blip-'));
    temps.push(dir);
    let promoted = false;
    const res = await runHqMaintEventGraph({
      event: { topic: 'hq.unhealthy', host: PRIMARY, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 1 },
      runsRoot: join(dir, 'runs'),
      ports: {
        promoteMovePorts: {
          preflight: () => { promoted = true; return { ok: true, measurement: '' }; },
          finalSync: () => ({ ok: true, measurement: '' }),
          leaseSwitch: () => ({ ok: true, measurement: '' }),
          promoteServices: () => ({ ok: true, measurement: '' }),
          verify: () => ({ ok: true, measurement: '' }),
          rollback: () => ({ ok: true, measurement: '' }),
        },
        handbackMovePorts: {
          preflight: () => ({ ok: true, measurement: '' }),
          finalSync: () => ({ ok: true, measurement: '' }),
          leaseSwitch: () => ({ ok: true, measurement: '' }),
          promoteServices: () => ({ ok: true, measurement: '' }),
          verify: () => ({ ok: true, measurement: '' }),
          rollback: () => ({ ok: true, measurement: '' }),
        },
        standbyFederationUp: () => ({ ok: true, measurement: '' }),
        stopPrimarySeatTabs: () => ({ ok: true, stoppedCount: 0, measurement: '' }),
        runMaintenance: () => ({ ok: true, worktreesBefore: 0, worktreesAfter: 0, refsBefore: 0, refsAfter: 0, measurement: '' }),
        readLeaseHolder: () => PRIMARY,
        verifyZeroDataLoss: () => true,
      },
    });
    expect(res.ignored).toBe(true);
    expect(res.path).toEqual(['classify-event', 'done']);
    expect(promoted).toBe(false);
  });
});
