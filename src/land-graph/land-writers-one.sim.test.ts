// E4 Simulation Suite · LAND-WRITERS-ONE (0.4.5 P1 · OCCAM-OPS-REVIEW §6 #4).
// Verifies 8→1 convergence onto `land-graph` (`graphs/triggers/land-graph.yaml`), trigger `absorbs` of `cron-land-feed-a38f`,
// `ops-script-census` zero-incident coverage via `ops.replaces`, reversible retirement receipts, hourly throughput
// non-regression guard, and fail-closed safety invariants in isolated temp universes.
import { readGraphFile } from '../graph-v2/graph-document.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { censusFindings, collectSightings, registeredPaths } from '../kit/ops-work/census.js';
import { liaisonActorKinds, lintOpsHeader, listOpsWork, loadOpsWorkPolicy } from '../kit/ops-work/index.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../loops/trigger-registry.js';
import { appendLedger } from './land-graph.js';
import {
  auditLandWriters,
  inspectLandThroughput,
  landWritersReceiptPath,
  liveLandWritersPolicy,
  parseLandWritersPolicy,
  retireLegacyLandWriters,
  type ScheduledLandWriterUnit,
} from './land-writers.js';

const REPO = resolve(import.meta.dir, '../..');
const NOW_ISO = '2026-12-02T09:10:00Z';
const NOW_MS = Date.parse(NOW_ISO);
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeUniverse(opts: { landsLastHour?: number; useLedgerOnly?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'land-writers-e4-'));
  dirs.push(root);
  const stateRoot = join(root, 'state');
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });

  if (opts.landsLastHour !== undefined) {
    if (opts.useLedgerOnly) {
      for (let i = 0; i < opts.landsLastHour; i++) {
        appendLedger(stateRoot, {
          at: new Date(NOW_MS - (i + 1) * 60_000).toISOString(),
          pr: 42000 + i,
          head: `${String(i).padStart(12, '0')}${'a'.repeat(28)}`,
          mode: 'live',
          event: 'landed',
          why: 'ready',
        });
      }
    } else {
      writeFileSync(
        join(stateRoot, 'land-graph', 'last-tick.json'),
        JSON.stringify({
          at: NOW_ISO,
          kpi: { landsLastHour: opts.landsLastHour, landsToday: opts.landsLastHour * 2, landableRatio: 0.75 },
        }),
        'utf8',
      );
    }
  }
  return { root, stateRoot };
}

function legacyFixtureUnits(home: string): ScheduledLandWriterUnit[] {
  const ss = `${home}/elanous-hq/seat-state`;
  return [
    { id: 'com.elanous.train-manager', kind: 'launchd', enabled: true, plistPath: `${home}/Library/LaunchAgents/com.elanous.train-manager.plist`, command: `/usr/bin/python3 ${ss}/OP/tools/train-manager.py` },
    { id: 'com.elanous.op.land-pulse-loop', kind: 'launchd', enabled: true, plistPath: `${home}/Library/LaunchAgents/com.elanous.op.land-pulse-loop.plist`, command: `/bin/zsh ${ss}/OP/tools/land-pulse-loop.sh` },
    { id: 'com.elanous.res.land-mail-guard', kind: 'launchd', enabled: true, plistPath: `${home}/Library/LaunchAgents/com.elanous.res.land-mail-guard.plist`, command: `/usr/bin/python3 ${ss}/RES-INFRA/tools/land-mail-guard.py` },
    { id: 'com.elanous.res.gate-queue-a164', kind: 'launchd', enabled: true, plistPath: `${home}/Library/LaunchAgents/com.elanous.res.gate-queue-a164.plist`, command: `/usr/bin/python3 ${ss}/RES/tools/gate-queue.py alerts --send` },
    { id: 'com.elanous.res.auto-regate-on-head', kind: 'launchd', enabled: true, plistPath: `${home}/Library/LaunchAgents/com.elanous.res.auto-regate-on-head.plist`, command: `/usr/bin/python3 ${ss}/RES/tools/auto-regate-on-head.py` },
    { id: 'cron-land-feed-a38f', kind: 'trigger', enabled: true, command: `cron-land-feed-a38f ${ss}/JUD-B/land_feed.py --enqueue --hourly` },
    { id: 'pid-13815', kind: 'process', enabled: true, pid: 13815, command: `/bin/zsh ${ss}/OP/tools/chain17-land-poller-1122.sh` },
  ];
}

describe('LAND-WRITERS-ONE (8→1 convergence onto land-graph)', () => {
  test('policy pack validates canonical land-graph + 7 legacy writers and rejects malformed policy inputs', () => {
    const policy = liveLandWritersPolicy(REPO);
    expect(policy.canonicalOwner.id).toBe('land-graph');
    expect(policy.legacyWriters.map((w) => w.id)).toEqual([
      'train-manager',
      'land-pulse-loop',
      'land-mail-guard',
      'gate-queue-a164',
      'auto-regate-on-head',
      'cron-land-feed-a38f',
      'chain17-land-poller',
    ]);
    expect(policy.throughputGuard).toEqual({ minLandsPerHour: 10, maxDropRatio: 0.25 });
    expect(() => parseLandWritersPolicy('schema: 2\n')).toThrow('schema must be 1');
    expect(() =>
      parseLandWritersPolicy('schema: 1\ncanonical_owner: { id: x, graph: g, agent_card: a, recipe: r, pattern: "[" }\nthroughput_guard: { min_lands_per_hour: 1, max_drop_ratio: 0.2 }\nlegacy_writers: [{ id: a, label: a, pattern: a, kinds: [cron] }]'),
    ).toThrow('invalid regex');
  });

  test('land-graph.yaml ops header lints cleanly, absorbs cron-land-feed-a38f, and reports running replaced scripts', () => {
    const actors = liaisonActorKinds()!;
    const opsPolicy = loadOpsWorkPolicy(join(REPO, 'graphs', 'policies', 'ops-work.yaml'));
    const doc = readGraphFile(join(REPO, 'graphs', 'triggers', 'land-graph.yaml')) as Record<string, unknown>;
    expect(lintOpsHeader('graphs/triggers/land-graph.yaml', doc, actors, opsPolicy, '2026-12-02').filter((f) => f.level === 'red')).toEqual([]);

    const { root, stateRoot } = makeUniverse();
    const db = openTriggerRegistry(stateRoot);
    try {
      const legacyFeedDecl = {
        graphId: 'cron-land-feed-a38f',
        file: 'seat-state/OPS/triggers/cron-land-feed-a38f.yaml',
        owner: 'OP',
        cron: '0,30 * * * *',
        goal: { kind: 'file-mtime' as const, path: '{stateRoot}/loops/host-schedule/cron-land-feed-a38f.stamp' },
        goalDeadlineMin: 65,
        maxAttempts: 1,
        backoffSec: [60],
        cutoverAfter: 0,
        staleAfterMin: 60,
      };
      registerTrigger(db, legacyFeedDecl, { now: new Date(NOW_MS - 60_000) });
      registerTrigger(db, readTriggerDecl('graphs/triggers/land-graph.yaml', REPO), { now: new Date(NOW_MS) });
      const rows = new Map(listTriggers(db).map((r) => [r.graphId, r.stage]));
      expect(rows.get('cron-land-feed-a38f')).toBe('retired');
      expect(rows.get('land-graph')).toBe('shadow');
    } finally {
      db.close();
    }

    const censusHome = '/home/op';
    const seatState = `${censusHome}/elanous-hq/seat-state`;
    const sightings = collectSightings(
      {
        crontab: () => `0,30 * * * * python3 ${seatState}/JUD-B/land_feed.py --enqueue --hourly`,
        launchd: () => [
          JSON.stringify({ ProgramArguments: ['/usr/bin/python3', `${seatState}/OP/tools/train-manager.py`] }),
          JSON.stringify({ ProgramArguments: ['/bin/zsh', `${seatState}/OP/tools/land-pulse-loop.sh`] }),
          JSON.stringify({ ProgramArguments: ['/usr/bin/python3', `${seatState}/RES-INFRA/tools/land-mail-guard.py`] }),
          JSON.stringify({ ProgramArguments: ['/usr/bin/python3', `${seatState}/RES/tools/auto-regate-on-head.py`] }),
        ],
        processes: () => '',
      },
      opsPolicy,
      censusHome,
    );
    const known = registeredPaths(listOpsWork(REPO), opsPolicy, { seatState, home: censusHome }, null);
    expect(censusFindings(sightings.sightings, known, opsPolicy).map(({ path, source, proposedOwner, key }) => ({ path, source, proposedOwner, key }))).toEqual([
      { path: '/home/op/elanous-hq/seat-state/OP/tools/land-pulse-loop.sh', source: 'launchd', proposedOwner: 'TRAIN-MANAGER', key: 'unregistered-ops-script:/home/op/elanous-hq/seat-state/OP/tools/land-pulse-loop.sh' },
      { path: '/home/op/elanous-hq/seat-state/OP/tools/train-manager.py', source: 'launchd', proposedOwner: 'TRAIN-MANAGER', key: 'unregistered-ops-script:/home/op/elanous-hq/seat-state/OP/tools/train-manager.py' },
      { path: '/home/op/elanous-hq/seat-state/RES-INFRA/tools/land-mail-guard.py', source: 'launchd', proposedOwner: 'TRAIN-MANAGER', key: 'unregistered-ops-script:/home/op/elanous-hq/seat-state/RES-INFRA/tools/land-mail-guard.py' },
      { path: '/home/op/elanous-hq/seat-state/RES/tools/auto-regate-on-head.py', source: 'launchd', proposedOwner: 'OP', key: 'unregistered-ops-script:/home/op/elanous-hq/seat-state/RES/tools/auto-regate-on-head.py' },
    ]);
  });

  test('E4 8→1 convergence: retires all 7 legacy writers with reversible receipts and verifies throughput non-regression', () => {
    const policy = liveLandWritersPolicy(REPO);
    const { root, stateRoot } = makeUniverse({ landsLastHour: 12 });
    const home = join(root, 'home');
    let units = legacyFixtureUnits(home);

    // Also include a canonical land-graph unit and verify pregate's library reference to gate-queue.py without `alerts` is NOT treated as a writer
    const withPregateLib: ScheduledLandWriterUnit[] = [
      ...units,
      { id: 'land-graph', kind: 'trigger', enabled: true, command: 'land-graph cmd:land-steward-tick' },
      { id: 'pregate-lib-import', kind: 'process', enabled: true, command: 'python3 seat-state/RES/tools/pregate.py 42000 --host msb1' },
    ];
    units = withPregateLib;

    const preAudit = auditLandWriters({
      policy,
      stateRoot,
      repoRoot: REPO,
      scheduledUnits: units,
      canonicalRegistered: true,
      canonicalTriggerActive: true,
      baselineLandsPerHour: 12,
      nowMs: NOW_MS,
    });
    expect(preAudit.activeWriterCount).toBe(8);
    expect(preAudit.activeWriters).toEqual([
      'land-graph',
      'train-manager',
      'land-pulse-loop',
      'land-mail-guard',
      'gate-queue-a164',
      'auto-regate-on-head',
      'cron-land-feed-a38f',
      'chain17-land-poller',
    ]);
    expect(preAudit.singleWriter).toBe(false);
    expect(preAudit.canonicalAbsorbsCronFeed).toBe(true);
    expect(preAudit.canonicalReplacesCount).toBe(10);

    const retiredIds: string[] = [];
    const res = retireLegacyLandWriters({
      policy,
      stateRoot,
      repoRoot: REPO,
      actor: 'TC',
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
      baselineLandsPerHour: 12,
      canonicalRegistered: true,
      canonicalTriggerActive: true,
      readUnits: () => units,
      retireUnit: (m) => {
        retiredIds.push(m.unit.id);
        units = units.map((u) => (u.id === m.unit.id ? { ...u, enabled: false } : u));
        return {
          unitId: m.unit.id,
          familyId: m.familyId,
          kind: m.unit.kind,
          action: `retire:${m.unit.kind}:${m.unit.id}`,
          rc: 0,
          rollbackCmd: `restore ${m.unit.id}`,
        };
      },
    });

    expect(res.ok).toBe(true);
    expect(retiredIds.length).toBe(7);
    expect(res.postAudit.activeWriterCount).toBe(1);
    expect(res.postAudit.activeWriters).toEqual(['land-graph']);
    expect(res.postAudit.singleWriter).toBe(true);
    expect(res.postAudit.ready).toBe(true);
    expect(res.postAudit.throughput.landsPerHour).toBe(12);
    expect(res.postAudit.throughput.nonRegressing).toBe(true);
    expect(existsSync(landWritersReceiptPath(stateRoot))).toBe(true);
    const saved = JSON.parse(readFileSync(landWritersReceiptPath(stateRoot), 'utf8')) as { ok: boolean; postActiveWriters: string[]; retired: unknown[] };
    expect(saved.ok).toBe(true);
    expect(saved.postActiveWriters).toEqual(['land-graph']);
    expect(saved.retired.length).toBe(7);
  });

  test('fail-closed: throughput regression, unregistered canonical trigger, and rc!=0 retirement halt safely', () => {
    const policy = liveLandWritersPolicy(REPO);

    // 1. Canonical not active -> refuse retirement and invoke 0 mutations
    const u1 = makeUniverse({ landsLastHour: 10 });
    let units1 = legacyFixtureUnits('/Users/op');
    let calls = 0;
    const unreg = retireLegacyLandWriters({
      policy,
      stateRoot: u1.stateRoot,
      repoRoot: REPO,
      actor: 'TC',
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
      canonicalRegistered: false,
      canonicalTriggerActive: false,
      readUnits: () => units1,
      retireUnit: (m) => {
        calls++;
        return { unitId: m.unit.id, familyId: m.familyId, kind: m.unit.kind, action: 'noop', rc: 0, rollbackCmd: 'noop' };
      },
    });
    expect(unreg.ok).toBe(false);
    expect(calls).toBe(0);
    expect(unreg.error).toContain('not registered+active');

    // 2. Hourly throughput drop (>25% below baseline 12/h -> 4/h) -> refuse retirement
    const u2 = makeUniverse({ landsLastHour: 4 });
    const regressed = retireLegacyLandWriters({
      policy,
      stateRoot: u2.stateRoot,
      repoRoot: REPO,
      actor: 'TC',
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
      baselineLandsPerHour: 12,
      canonicalRegistered: true,
      canonicalTriggerActive: true,
      readUnits: () => units1,
      retireUnit: (m) => {
        calls++;
        return { unitId: m.unit.id, familyId: m.familyId, kind: m.unit.kind, action: 'noop', rc: 0, rollbackCmd: 'noop' };
      },
    });
    expect(regressed.ok).toBe(false);
    expect(calls).toBe(0);
    expect(regressed.postAudit.throughput.nonRegressing).toBe(false);

    // 3. Partial retirement failure (rc=1 on 2nd unit) -> stops immediately with rollback receipt
    const u3 = makeUniverse({ landsLastHour: 11, useLedgerOnly: true });
    let count = 0;
    const partial = retireLegacyLandWriters({
      policy,
      stateRoot: u3.stateRoot,
      repoRoot: REPO,
      actor: 'TC',
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
      baselineLandsPerHour: 10,
      canonicalRegistered: true,
      canonicalTriggerActive: true,
      readUnits: () => units1,
      retireUnit: (m) => {
        count++;
        if (count === 2) {
          return { unitId: m.unit.id, familyId: m.familyId, kind: m.unit.kind, action: 'bootout', rc: 1, rollbackCmd: `bootstrap ${m.unit.id}`, error: 'bootout refused' };
        }
        units1 = units1.map((x) => (x.id === m.unit.id ? { ...x, enabled: false } : x));
        return { unitId: m.unit.id, familyId: m.familyId, kind: m.unit.kind, action: 'bootout', rc: 0, rollbackCmd: `bootstrap ${m.unit.id}` };
      },
    });
    expect(partial.ok).toBe(false);
    expect(partial.receipt.retired.length).toBe(2);
    expect(partial.receipt.retired[1]?.rollbackCmd).toContain('bootstrap');
    expect(partial.postAudit.singleWriter).toBe(false);

    // Ledger throughput reader works cleanly even without last-tick.json
    expect(inspectLandThroughput(u3.stateRoot, policy, { nowMs: NOW_MS, baselineLandsPerHour: 10 })).toMatchObject({
      landsPerHour: 11,
      nonRegressing: true,
      source: 'ledger',
    });
  });
});
