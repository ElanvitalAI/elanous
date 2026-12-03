// RES-OPS-SCRIPTS-ABSORB (0.4.2 P1) kit & actor-ledger unit + failure-path tests.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendResOpsLedger,
  collectResUtil,
  evaluateVmAuto,
  loadResOpsScriptMap,
  readResOpsLedger,
  resOpsLedgerPath,
  runHostMaintDrain,
  runHostMaintRestore,
  runResOpsCli,
  runTrainManagerTick,
  evaluatePoolGate,
} from './index.js';

const roots: string[] = [];
const mkRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'res-ops-kit-'));
  roots.push(dir);
  return dir;
};
const canDenyWrite = typeof process.getuid !== 'function' || process.getuid() !== 0;

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('RES-OPS-SCRIPTS-ABSORB kit', () => {
  test('script -> kit map loads all 4 script families with policy thresholds', () => {
    const doc = loadResOpsScriptMap();
    expect(doc.schema).toBe('res-ops-scripts-map/1');
    expect(doc.scripts.map((s) => s.scriptId)).toEqual(['host-maint', 'vm-auto', 'res-util', 'train-manager', 'pool-gate']);
    expect(doc.policies.vmAuto.queueWaitersMin).toBe(3);
    expect(doc.policies.trainManager.maxLaneConcurrency).toBe(4);
    expect(doc.policies.poolGate.credCacheMin).toBe(30);
  });

  test('host-maint refuses primary HQ drain without failover receipt and atomically drains + restores worker hosts', () => {
    const root = mkRoot();
    const cfgPath = join(root, 'config.json');
    const rosterPath = join(root, 'train-hosts.tsv');
    const initialCfg = `${JSON.stringify({ taskAgent: { parentHostDrained: [] } }, null, 2)}\n`;
    const initialRoster = '# host\trole\tc2\tc3\tc4\tc5\tc6\tadmit\tnote\nsim-host-a\tworker\t0\t0\t0\t0\t0\tyes\tok\nsim-hq\thq\t0\t0\t0\t0\t0\tyes\thq\n';
    writeFileSync(cfgPath, initialCfg, 'utf8');
    writeFileSync(rosterPath, initialRoster, 'utf8');

    const refused = runHostMaintDrain({
      stateRoot: root,
      actor: 'RES',
      host: 'sim-hq',
      configPath: cfgPath,
      rosterPath,
      isPrimaryHqHost: true,
      failoverReceiptPath: join(root, 'MISSING-RECEIPT'),
    });
    expect(refused.ok).toBe(false);
    expect(refused.action).toBe('refused');

    const drained = runHostMaintDrain({
      stateRoot: root,
      actor: 'RES',
      host: 'sim-host-a',
      configPath: cfgPath,
      rosterPath,
    });
    expect(drained.ok).toBe(true);
    expect(drained.previous).toEqual({ host: 'sim-host-a', wasDrained: false, rosterPrev: 'yes' });
    expect(readFileSync(rosterPath, 'utf8')).toContain('sim-host-a\tworker\t0\t0\t0\t0\t0\tno\tok');

    const restored = runHostMaintRestore({
      stateRoot: root,
      actor: 'RES',
      host: 'sim-host-a',
      configPath: cfgPath,
      rosterPath,
      previous: drained.previous!,
    });
    expect(restored.ok).toBe(true);
    expect(readFileSync(cfgPath, 'utf8')).toBe(initialCfg);
    expect(readFileSync(rosterPath, 'utf8')).toBe(initialRoster);

    const ledger = readResOpsLedger(root);
    expect(ledger.readFailures).toEqual([]);
    expect(ledger.entries.map((e) => `${e.actor}:${e.action}`)).toEqual([
      'RES:host-maint.refused',
      'RES:host-maint.drain',
      'RES:host-maint.restore',
    ]);
  });

  test('vm-auto evaluates start/stop/overflow fail-closed and writes actor-attributed ledger rows', () => {
    const root = mkRoot();
    const { policies } = loadResOpsScriptMap();
    const t0 = Date.parse('2026-12-01T00:00:00.000Z');
    const busyProbes = [
      { host: 'sim-host-a', role: 'local' as const, loadPerCpu: 1.5, activeSlots: 6, capSlots: 3, running: true },
      { host: 'sim-cloud-1', role: 'cloud-primary' as const, loadPerCpu: 0, activeSlots: 0, capSlots: 4, running: false },
    ];
    const step1 = evaluateVmAuto({
      stateRoot: root,
      actor: 'RES',
      nowMs: t0,
      inWindow: false,
      probes: busyProbes,
      state: { since: {}, idleSince: {} },
      policy: policies.vmAuto,
    });
    expect(step1.action).toBe('noop');

    const step2 = evaluateVmAuto({
      stateRoot: root,
      actor: 'RES',
      nowMs: t0 + 16 * 60_000,
      inWindow: false,
      probes: busyProbes,
      state: step1.nextState,
      policy: policies.vmAuto,
    });
    expect(step2.action).toBe('start');
    expect(step2.targetVm).toBe('sim-cloud-1');

    // Missing probe on overflow fails closed (overflowReady === false).
    const missingProbe = evaluateVmAuto({
      stateRoot: root,
      actor: 'RES',
      nowMs: t0 + 20 * 60_000,
      inWindow: false,
      probes: [
        { host: 'sim-host-a', role: 'local', loadPerCpu: null, activeSlots: 0, capSlots: 3, running: true },
        { host: 'sim-cloud-1', role: 'cloud-primary', loadPerCpu: 0.02, activeSlots: 0, capSlots: 4, running: true },
      ],
      state: { since: {}, idleSince: { 'sim-cloud-1': t0 - 35 * 60_000 }, overflowSince: t0 - 20 * 60_000, overflowLastMs: t0 },
      policy: policies.vmAuto,
    });
    expect(missingProbe.overflowReady).toBe(false);
    expect(missingProbe.action).toBe('stop');
    expect(missingProbe.targetVm).toBe('sim-cloud-1');
  });

  test('res-util and train-manager record actor-attributed ledger rows and refuse stale heartbeats', () => {
    const root = mkRoot();
    const { policies } = loadResOpsScriptMap();
    const util = collectResUtil({
      stateRoot: root,
      actor: 'RES',
      samples: [
        { host: 'sim-host-a', activeSlots: 3, capSlots: 4, loadPerCpu: 0.6 },
        { host: 'sim-host-b', activeSlots: 4, capSlots: 4, loadPerCpu: 1.1 },
      ],
      policy: policies.resUtil,
    });
    expect(util.fleetUtilPct).toBe(88);
    expect(util.rows.map((r) => r.status)).toEqual(['ok', 'critical']);
    expect(util.tsv).toContain('sim-host-b\t4\t4\t0\t100\t1.10\tcritical');

    const nowMs = Date.parse('2026-12-01T01:00:00.000Z');
    const healthy = runTrainManagerTick({
      stateRoot: root,
      actor: 'TRAIN-MANAGER',
      nowMs,
      lanes: [{ laneId: 'lane-1', pr: 100, active: true, lastHeartbeatMs: nowMs - 60_000 }],
      queuedPrs: [101, 102],
      policy: policies.trainManager,
    });
    expect(healthy.ok).toBe(true);
    expect(healthy.admittedPrs).toEqual([101, 102]);

    const stale = runTrainManagerTick({
      stateRoot: root,
      actor: 'TRAIN-MANAGER',
      nowMs,
      lanes: [{ laneId: 'lane-stale', pr: 100, active: true, lastHeartbeatMs: nowMs - 20 * 60_000 }],
      queuedPrs: [103],
      policy: policies.trainManager,
    });
    expect(stale.ok).toBe(false);
    expect(stale.action).toBe('stale-lock');
    expect(stale.admittedPrs).toEqual([]);
  });

  test('failure paths: rejects anonymous actor, observes corrupt ledger lines, and fails closed on write error', async () => {
    const root = mkRoot();
    expect(() =>
      appendResOpsLedger(root, {
        actor: 'unknown',
        scriptId: 'res-util',
        action: 'res-util.collect',
        target: 'fleet',
        status: 'ok',
        reason: 'anon',
        dryRun: false,
      }),
    ).toThrow();

    // Corrupt ledger line is explicitly observed in readFailures.
    appendResOpsLedger(root, {
      actor: 'RES',
      scriptId: 'res-util',
      action: 'res-util.collect',
      target: 'fleet',
      status: 'ok',
      reason: 'valid',
      dryRun: false,
    });
    const ledgerFile = resOpsLedgerPath(root);
    writeFileSync(ledgerFile, `${readFileSync(ledgerFile, 'utf8')}{broken-json\n`, 'utf8');
    const readRes = readResOpsLedger(root);
    expect(readRes.entries).toHaveLength(1);
    expect(readRes.readFailures).toHaveLength(1);

    // Thin CLI returns 0 for --describe and non-zero on missing --state-dir.
    expect(await runResOpsCli('host-maint', ['--describe'])).toBe(0);
    expect(await runResOpsCli('host-maint', [])).toBe(2);

    if (canDenyWrite) {
      const roRoot = mkRoot();
      mkdirSync(join(roRoot, 'res-ops'), { recursive: true });
      writeFileSync(resOpsLedgerPath(roRoot), '', 'utf8');
      chmodSync(resOpsLedgerPath(roRoot), 0o444);
      try {
        expect(() =>
          appendResOpsLedger(roRoot, {
            actor: 'RES',
            scriptId: 'vm-auto',
            action: 'vm-auto.noop',
            target: 'fleet',
            status: 'ok',
            reason: 'ro-test',
            dryRun: false,
          }),
        ).toThrow();
      } finally {
        chmodSync(resOpsLedgerPath(roRoot), 0o644);
      }
    }
  });
});

describe('CODEX-VERSION-PIN pool-gate absorb (legacy pool-gate.py decision rules)', () => {
  const localSpec = 'registry.local/elanous/seat:0.173.0';
  const railSpec = 'registry.local/elanous/rail:0.173.0';

  test('single-flight busy, cred cache, rail gate, drill window and all-RED fallback decide podPool', () => {
    const root = mkRoot();
    const { policies } = loadResOpsScriptMap();
    const t0 = Date.parse('2026-12-02T00:00:00.000Z');

    // 1) fresh ok at t0 → GREEN, verdict cached with t0.
    const step1 = evaluatePoolGate({
      stateRoot: root,
      actor: 'RES',
      nowMs: t0,
      drillWindow: false,
      currentPodPool: [],
      probes: [{ name: 'local', spec: localSpec, registryOk: true, imageTagPresent: true, credCall: 'ok' }],
      state: {},
      policy: policies.poolGate,
      fallbackSpec: localSpec,
    });
    expect(step1.ok).toBe(true);
    expect(step1.verdicts[0]!.green).toBe(true);
    expect(step1.wantPodPool).toEqual([localSpec]);
    expect(step1.changed).toBe(true);
    expect(step1.fallback).toBe(false);
    expect(step1.nextState['local']).toEqual({ credOk: true, credAtMs: t0 });

    // 2) +10min failed call with a warm (10min < 30min) cache → cache keeps green.
    const step2 = evaluatePoolGate({
      stateRoot: root,
      actor: 'RES',
      nowMs: t0 + 10 * 60_000,
      drillWindow: false,
      currentPodPool: [localSpec],
      probes: [{ name: 'local', spec: localSpec, registryOk: true, imageTagPresent: true, credCall: 'failed' }],
      state: step1.nextState,
      policy: policies.poolGate,
      fallbackSpec: localSpec,
    });
    expect(step2.verdicts[0]!.green).toBe(true);
    expect(step2.verdicts[0]!.note).toContain('자격 캐시');
    expect(step2.nextState['local']).toEqual({ credOk: true, credAtMs: t0 });

    // 3) +40min cache expired + PROBE_BUSY → single-flight: previous verdict AND timestamp survive untouched.
    const step3 = evaluatePoolGate({
      stateRoot: root,
      actor: 'RES',
      nowMs: t0 + 40 * 60_000,
      drillWindow: false,
      currentPodPool: [localSpec],
      probes: [{ name: 'local', spec: localSpec, registryOk: true, imageTagPresent: true, credCall: 'busy' }],
      state: step2.nextState,
      policy: policies.poolGate,
      fallbackSpec: localSpec,
    });
    expect(step3.verdicts[0]!.green).toBe(true);
    expect(step3.verdicts[0]!.note).toContain('PROBE_BUSY — 이전 판정 승계');
    expect(step3.nextState['local']).toEqual({ credOk: true, credAtMs: t0 });
    expect(step3.changed).toBe(false);

    // 4) +50min fresh failed + rail gate closed → all RED → fallback keeps the local member, host untouched.
    const step4 = evaluatePoolGate({
      stateRoot: root,
      actor: 'RES',
      nowMs: t0 + 50 * 60_000,
      drillWindow: false,
      currentPodPool: [localSpec],
      probes: [
        { name: 'local', spec: localSpec, registryOk: true, imageTagPresent: true, credCall: 'failed' },
        { name: 'rail', spec: railSpec, releaseRailGated: true, railPermit: false, registryOk: true, imageTagPresent: true, credCall: 'skipped' },
      ],
      state: step3.nextState,
      policy: policies.poolGate,
      fallbackSpec: localSpec,
    });
    expect(step4.verdicts[0]!.green).toBe(false);
    expect(step4.verdicts[1]!.green).toBe(false);
    expect(step4.verdicts[1]!.note).toBe('발행국 허가 창 밖 — 호스트 접촉 0');
    expect(step4.nextState['rail']).toBeUndefined(); // rail host never contacted: no state entry
    expect(step4.fallback).toBe(true);
    expect(step4.wantPodPool).toEqual([localSpec]);

    // 5) rail permit open but drill window → excluded even when the probe is green.
    const step5 = evaluatePoolGate({
      stateRoot: root,
      actor: 'RES',
      nowMs: t0 + 50 * 60_000,
      drillWindow: true,
      currentPodPool: [localSpec],
      probes: [
        { name: 'local', spec: localSpec, registryOk: true, imageTagPresent: true, credCall: 'ok' },
        { name: 'rail', spec: railSpec, releaseRailGated: true, railPermit: true, registryOk: true, imageTagPresent: true, credCall: 'ok' },
      ],
      state: step4.nextState,
      policy: policies.poolGate,
      fallbackSpec: localSpec,
    });
    expect(step5.verdicts[0]!.green).toBe(true);
    expect(step5.verdicts[1]!.green).toBe(false);
    expect(step5.verdicts[1]!.note).toContain('예행 창 — 제외');
    expect(step5.wantPodPool).toEqual([localSpec]);

    // One explicit actor-attributed ledger row per evaluation.
    const ledger = readResOpsLedger(root);
    expect(ledger.readFailures).toEqual([]);
    expect(ledger.entries.map((e) => `${e.actor}:${e.action}`)).toEqual([
      'RES:pool-gate.evaluate',
      'RES:pool-gate.evaluate',
      'RES:pool-gate.evaluate',
      'RES:pool-gate.evaluate',
      'RES:pool-gate.evaluate',
    ]);
  });

  test('thin CLI describes pool-gate like every absorbed script family', async () => {
    expect(await runResOpsCli('pool-gate', ['--describe'])).toBe(0);
    expect(await runResOpsCli('pool-gate', [])).toBe(2);
  });
});
