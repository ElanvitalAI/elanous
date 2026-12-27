import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { appendTriggerEvent, triggerEventLedgerPath } from '../loops/trigger-events.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, triggersForEvent } from '../loops/trigger-registry.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { decideAcquire, decideRelease, fileLeaseStore, parseLease, serializeLease } from './lease.js';
import type { HqMovePorts } from './promote.js';
import {
  classifyHqUnhealthyEvent,
  HQ_MAINT_EVENT_GRAPH_PATH,
  HQ_UNHEALTHY_TRIGGER_PATH,
  hqMaintEventReceiptPath,
  loadHqMaintEventPolicy,
  parseHqMaintEventPolicy,
  readLatestHqUnhealthyEvent,
  runHqMaintEventFromTriggerContext,
  runHqMaintEventGraph,
} from './maint-event-trigger.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');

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
    expect(policy.maxBlipConsecutive).toBe(2);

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
    // 3. Unmarked short latency blip (<= maxBlipConsecutive=2) -> 0 promotions (ignore)
    expect(
      classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: PRIMARY, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 2 },
        policy,
      ).route,
    ).toBe('ignore');
    // 3b. Custom policy max_blip_consecutive=1 allows emergency-transfer at count=2 when arbiter_confirm_count=2
    const tighter = parseHqMaintEventPolicy(
      readFileSync(join(REPO_ROOT, 'graphs/policies/hq-maint-event.yaml'), 'utf8')
        .replace('arbiter_confirm_count: 3', 'arbiter_confirm_count: 2')
        .replace('max_blip_consecutive: 2', 'max_blip_consecutive: 1'),
    ).policy!;
    expect(
      classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: PRIMARY, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 2 },
        tighter,
      ).route,
    ).toBe('emergency-transfer');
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
      reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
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
          reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
          rollback: () => ({ ok: true, measurement: '' }),
        },
        handbackMovePorts: {
          preflight: () => ({ ok: true, measurement: '' }),
          finalSync: () => ({ ok: true, measurement: '' }),
          leaseSwitch: () => ({ ok: true, measurement: '' }),
          promoteServices: () => ({ ok: true, measurement: '' }),
          verify: () => ({ ok: true, measurement: '' }),
          reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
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

  test('trigger declarations satisfy readTriggerDecl with ledger-line goal and wired cmd recipe', () => {
    const trig = readTriggerDecl('graphs/triggers/hq-unhealthy.yaml', REPO_ROOT);
    expect(trig.graphId).toBe('hq-unhealthy');
    expect(trig.owner).toBe('GUARDIAN');
    expect(trig.scope).toBe('host');
    expect(trig.supervisor).toBe('guardian');
    expect(trig.goal).toEqual({
      kind: 'ledger-line',
      path: '{stateRoot}/loops/hq-maint-event.jsonl',
      contains: '"window":"{window}"',
    });

    const graphDecl = readTriggerDecl('graphs/hq/maint-event.yaml', REPO_ROOT);
    expect(graphDecl.graphId).toBe('hq-maint-event');
    expect(graphDecl.scope).toBe('host');
    expect(graphDecl.goal).toEqual({
      kind: 'ledger-line',
      path: '{stateRoot}/loops/hq-maint-event.jsonl',
      contains: '"window":"{window}"',
    });

    const g2 = parseGraphTemplateYaml(readFileSync(HQ_UNHEALTHY_TRIGGER_PATH, 'utf8'), HQ_UNHEALTHY_TRIGGER_PATH);
    expect(g2.errors).toEqual([]);
    expect(g2.template?.nodes.find((n) => n.nodeId === 'dispatch')?.recipe).toBe('cmd:hq-maint-event-run');

    const recipes = parseYaml(readFileSync(resolve(REPO_ROOT, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command?: string; dry_run_command?: string }>;
    expect(recipes['hq-maint-event-run']?.command).toContain('hq maint-event');
    expect(recipes['hq-maint-event-run']?.dry_run_command).toContain('--dry-run');
  });

  test('one-line trigger-events injection matches hq-unhealthy and writes checklist goal receipt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-maint-event-live-'));
    temps.push(dir);
    const stateRoot = join(dir, 'state');
    const db = openTriggerRegistry(stateRoot);
    try {
      const trig = readTriggerDecl('graphs/triggers/hq-unhealthy.yaml', REPO_ROOT);
      registerTrigger(db, trig);
      const ledger = triggerEventLedgerPath(stateRoot);
      const row = appendTriggerEvent(
        ledger,
        'hq.unhealthy',
        { host: PRIMARY, marker: 'maint-drill', reason: 'one-line drill' },
        new Date('2026-12-01T13:30:00Z'),
      );
      const expand = (s: string) => s.replaceAll('{stateRoot}', stateRoot);
      expect(triggersForEvent(listTriggers(db), ledger, row, expand)).toEqual(['hq-unhealthy']);

      const latest = readLatestHqUnhealthyEvent(stateRoot);
      expect(latest?.event).toMatchObject({ topic: 'hq.unhealthy', host: PRIMARY, marker: 'maint-drill' });

      const win = '2026-12-01T13:30:00.000Z';
      const out = await runHqMaintEventFromTriggerContext({
        stateRoot,
        fromTrigger: true,
        dryRun: true,
        window: win,
        stage: 'shadow',
        now: () => new Date('2026-12-01T13:30:05Z'),
      });
      expect(out.outcome).toBe('drill-transfer');
      expect(out.ok).toBe(true);
      expect(out.ignored).toBe(false);
      expect(out.checklist?.passed).toBe(true);
      expect(out.checklist?.humanCommands).toBe(0);

      const receiptPath = hqMaintEventReceiptPath(stateRoot);
      const lines = readFileSync(receiptPath, 'utf8').trim().split('\n');
      expect(lines.length).toBe(1);
      expect(lines[0]).toContain(`"window":"${win}"`);
      const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
      expect(parsed.route).toBe('drill-transfer');
      expect(parsed.dryRun).toBe(true);
      expect(parsed.eventId).toBe(row.id);
    } finally {
      db.close();
    }
  });

  test('trigger-events unmarked short blip ignores with 0 promotions and still records window receipt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-maint-event-blip-ctx-'));
    temps.push(dir);
    const stateRoot = join(dir, 'state');
    const ledger = triggerEventLedgerPath(stateRoot);
    appendTriggerEvent(
      ledger,
      'hq.unhealthy',
      { host: PRIMARY, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 2 },
      new Date('2026-12-01T13:35:00Z'),
    );
    const win = '2026-12-01T13:35:00.000Z';
    const out = await runHqMaintEventFromTriggerContext({
      stateRoot,
      fromTrigger: true,
      dryRun: true,
      window: win,
      now: () => new Date('2026-12-01T13:35:02Z'),
    });
    expect(out.outcome).toBe('ignore');
    expect(out.ignored).toBe(true);
    expect(out.promoteResult).toBeNull();
    expect(readFileSync(hqMaintEventReceiptPath(stateRoot), 'utf8')).toContain(`"window":"${win}"`);
  });

  test('omitted maxBlipConsecutive on manually constructed policy defaults to 0', () => {
    const base = loadHqMaintEventPolicy();
    const { maxBlipConsecutive: _omitted, ...withoutBlip } = base;
    const manualPolicy = { ...withoutBlip, arbiterConfirmCount: 1 };
    expect(
      classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: PRIMARY, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 1 },
        manualPolicy,
      ).route,
    ).toBe('emergency-transfer');
    expect(
      classifyHqUnhealthyEvent(
        { topic: 'hq.unhealthy', host: PRIMARY, primaryProbeFailed: true, peerDetected: true, arbiterConfirmedCount: 0 },
        manualPolicy,
      ).route,
    ).toBe('ignore');
  });
});
