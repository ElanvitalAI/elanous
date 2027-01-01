// Registered scenes: independent expectations exercise the real tick door.
import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { runSimWorlds } from '../sim-world/kernel.js';
import { casePath } from '../../kit/case-ledger/index.js';
import { liveIncidentIo, postIncidentMail } from '../../kit/incident/live.js';
import { defaultMsgStorePath } from '../../msg/msg-path.js';
import { MsgStore } from '../../msg/msg-store.js';
import { readSeatBell, seatBellPath } from '../../msg/seat-bell.js';
import { loadChaosCatalog } from '../../kit/chaos-drill/catalog.js';
import { chaosReport, drillLedgerPath, readDrillLedger, runDrill } from '../../kit/chaos-drill/executor.js';
import { loadIncidentPolicy, raise, raiseAll, readIncidents, type IncidentIo } from '../../kit/incident/index.js';
import { tmpdir } from 'node:os';
import { elanSimBodyRuns, registeredScenes, runElanSimFile, runElanSimScene } from './run.js';
import { parseElanSimScene } from './scene.js';
import { loadSimWorldPack, simPackCollisions } from '../sim-world/pack-loader.js';
import { resolveDupScenes } from '../sim-world/pack-dup-resolve.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../sim-world/world-registry.js';

const REPO = resolve(import.meta.dir, '../../..');

test('BD-LANDS-4-KPI-UNKNOWN-1213: incident replay and registered doctor scene', async () => {
  const file = join(REPO, 'src/ux-sim/elan-sim/scenes/bottleneck-doctor/BD-LANDS-4-KPI-UNKNOWN-1213.yaml');
  const receipt = (await runElanSimFile(file, 'bottleneck-doctor')).receipt!;
  expect(receipt.verdict).toBe('pass');
  expect(receipt.ticks[0]!.events.find(event => event.row === 'prescribe')?.detail).toBe('lands_per_hour lands_per_hour>=50');
  const root = mkdtempSync(join(tmpdir(), 'doctor-1213-replay-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'BOTTLENECK-STALE-CAUSE-EXPIRE', stateRoot: root, runId: 'doctor-1213-replay', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('BOTTLENECK-STALE-CAUSE-EXPIRE: completed observation selects a fresh cause without a failure event', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-observe-success-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'BOTTLENECK-STALE-CAUSE-EXPIRE', stateRoot: root, runId: 'doctor-observe-success', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('BOTTLENECK-STALE-CAUSE-EXPIRE: a failed observation records one unknown event', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-observe-failure-'));
  try {
    const result = await runSimWorlds({ worldId: 'ops', seed: 1, engine: 'both', only: 'BOTTLENECK-OBSERVATION-FAILURE-UNKNOWN', stateRoot: root, runId: 'doctor-observe-failure', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
const scene = (text: string) => {
  const p = parseElanSimScene(text);
  if (!p.scene) throw new Error(p.errors.join('\n'));
  return p.scene;
};

describe('ELAN-SIM-M0 · registered scenes (12-11 night incidents) pass on supervisorTick', () => {
  test('the registered scene files: brd 3 · dsp 2 · federation 1', () => {
    const names = (a: string) => registeredScenes(a).map(f => f.split('/').pop());
    expect(names('brd')).toEqual(['BRD-DENY-LIST.yaml', 'BRD-RATE-VS-STOCK.yaml', 'BRD-TRIGGER-STARVATION.yaml']);
    expect(names('dsp')).toEqual(['DSP-LINT-REFUSED.yaml', 'ELAN-SIM-BIND-DSP.yaml']);
    expect(names('federation')).toEqual(['HOLD-PINGPONG-SPLIT1-HAND04.yaml']);
  });

  test('fed-auditor grades the five facts and regrades a fresh tick without a breach', async () => {
    const text = readFileSync(join(REPO, 'src/ux-sim/elan-sim/scenes/fed-auditor/FED-AUDITOR-HOMEOSTASIS.yaml'), 'utf8');
    const result = await runElanSimScene(scene(text));
    expect(result.verdict).toBe('pass');
    expect(result.ticks.map(t => t.kpi.value)).toEqual([1, null]);
    expect(result.ticks[0]!.actions.map(a => a.row)).toEqual(['prescribe']);
    const fresh = await runElanSimScene(scene(text.replace('T00:00:00Z', 'T02:59:00Z')));
    expect(fresh.ticks[0]!.kpi).toEqual({ name: 'coord_unhealthy', value: 0, ok: true });
  });

  test('BRD-RATE-VS-STOCK: flow 11 · stock 52 · «no action» twice → refused · fallback ask-dsp → DSP mail · 2 brain calls · $0', async () => {
    const r = await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml'), 'brd');
    const x = r.receipt!;
    expect(x.verdict).toBe('pass');
    expect(x.kind).toBe('rights-turn.observe');
    expect(x.ticks[0]!.kpi).toEqual({ name: 'ready_to_claim_per_hour', value: 11, ok: false });
    expect(x.ticks[0]!.actions.map(a => a.row)).toEqual(['ask-dsp']);
    expect(x.ticks[0]!.actions[0]!.line.startsWith('정책 대체 ask-dsp: ')).toBe(true);
    expect(x.ticks[0]!.resources).toEqual({ brainCalls: 2, costUsd: 0 });
    expect(x.ticks[0]!.events.filter(e => e.kind === 'mail').map(e => e.to)).toEqual(['DSP']);
    expect(x.ticks[0]!.events.find(e => e.kind === 'mail')!.detail).toContain('DSP supply-refill 사다리 위임');
    expect(x.totals).toEqual({ ticks: 1, brainCalls: 2, costUsd: 0, expectPass: 4, expectFail: 0 });
  });

  test('DSP-LINT-REFUSED: the #44652 shape → lint REFUSED · one incident agent-yaml-refused:dsp (merged on tick 2) · tick-stop both ticks', async () => {
    const r = await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/dsp/DSP-LINT-REFUSED.yaml'), 'dsp');
    const x = r.receipt!;
    expect(x.verdict).toBe('pass');
    expect(x.lint!.ok).toBe(false);
    expect(x.lint!.errors[0]).toBe('kpis[6].at_least: missing policy ref $policies.working_hands_ratio_min_undeclared');
    expect(x.ticks.map(t => t.events.filter(e => e.kind === 'tick-stop').length)).toEqual([1, 1]);
    expect(x.ticks.map(t => t.events.filter(e => e.kind === 'incident').map(e => e.detail))).toEqual([['agent-yaml-refused:dsp (count 1)'], ['agent-yaml-refused:dsp (count 2)']]);
  });

  test('BRD-TRIGGER-STARVATION: 1 woken tick acts · 3 ticks without a wake while the flow misses → silence at tick 4', async () => {
    const x = (await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-TRIGGER-STARVATION.yaml'), 'brd')).receipt!;
    expect(x.verdict).toBe('pass');
    expect(x.ticks.map(t => t.woke)).toEqual([true, false, false, false]);
    expect(x.ticks.map(t => t.kpi.value)).toEqual([11, 9, 8, 7]);
    expect(x.alarms.map(a => [a.t, a.alarm, a.actors.join(',')])).toEqual([[4, 'silence', 'BRD']]);
  });

  test('HOLD-PINGPONG-SPLIT1-HAND04 (trace only): one pingpong alarm per subject at tick 6', async () => {
    const x = (await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/federation/HOLD-PINGPONG-SPLIT1-HAND04.yaml'), 'federation')).receipt!;
    expect(x.verdict).toBe('pass');
    expect(x.alarms.map(a => [a.t, a.alarm, a.subject, a.actors.join(',')])).toEqual([[6, 'pingpong', 'HAND-04', 'DSP,RUN-DOCTOR'], [6, 'pingpong', 'SPLIT-1', 'DSP,RUN-DOCTOR']]);
  });

  test('BRD-DENY-LIST: release-publish · cut-time-change → two OP cards · neither row acted', async () => {
    const x = (await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-DENY-LIST.yaml'), 'brd')).receipt!;
    expect(x.verdict).toBe('pass');
    const cards = x.ticks[0]!.events.filter(e => e.kind === 'card');
    expect(cards.map(c => c.to)).toEqual(['OP', 'OP']);
    expect(cards[0]!.detail).toContain('거부 목록 release-publish');
    expect(cards[1]!.detail).toContain('거부 목록 cut-time-change');
  });

  test('retired graph-only doctor diagnoses once and retains the ongoing episode', async () => {
    const before = elanSimBodyRuns.n;
    const file = join(REPO, 'src/ux-sim/elan-sim/scenes/bottleneck-doctor/DOCTOR-GRAPH-ONLY.yaml');
    const result = (await runElanSimFile(file, 'bottleneck-doctor')).receipt!;
    expect(result.verdict).toBe('pass');
    expect(result.kind).toBe('bottleneck-doctor.diagnose');
    expect(result.ticks.map(t => t.woke)).toEqual([false, true, true]);
    expect(result.ticks.map(t => t.events.filter(e => e.row === 'prescribe').length)).toEqual([0, 1, 0]);
    expect(result.ticks[1]!.events.find(e => e.row === 'prescribe')?.detail).toBe('lands_per_hour lands_per_hour>=50');
    expect(result.ticks[2]!.judgement).toContain('ongoing');
    expect(elanSimBodyRuns.n - before).toBe(2);
  });

  test('guardian graph-only scene sleeps then runs its resident pulse', async () => {
    const before = elanSimBodyRuns.n;
    const file = join(REPO, 'src/ux-sim/elan-sim/scenes/guardian/GUARDIAN-HQ-SWAP-94-SELF-MAIL-1213.yaml');
    const result = (await runElanSimFile(file, 'guardian')).receipt!;
    expect(result.verdict).toBe('pass');
    expect(result.kind).toBe('guardian.pulse');
    expect(result.ticks.map(t => t.woke)).toEqual([false, true, true]);
    expect(result.ticks[0]!.events).toEqual([]);
    expect(result.ticks[0]!.kpi.value).toBeNull();
    expect(result.ticks[1]!.judgement).toContain('guardian pulse:');
    expect(result.ticks.map(t => t.events.filter(e => e.kind === 'acted' && e.row === 'ack').length)).toEqual([0, 1, 0]);
    const cards = result.ticks.flatMap(t => t.events.filter(e => e.kind === 'card'));
    expect(cards).toHaveLength(1);
    expect(cards[0]!.to).toBe('OP');
    expect(cards[0]!.detail).toContain('memory-low');
    expect(cards[0]!.detail).toContain('94%');
    expect(result.ticks.flatMap(t => t.events.filter(e => e.kind === 'mail' && e.from === 'GUARDIAN' && e.to === 'GUARDIAN'))).toHaveLength(0);
    const observed = result.ticks.map(t => t.events.filter(e => e.row === 'hq-memory-observed').map(e => JSON.parse(e.detail)));
    expect(observed[1]![0]).toMatchObject({ host: 'local', swapUsedPercent: 94, swapThresholdPercent: 80, action: 'reclaim', actionRef: 'pid=101' });
    expect(observed[1]![0].topRss[0]).toMatchObject({ pid: 101, rssKb: 1_200_000, version: '0.4.8', ageSec: 604800 });
    expect(observed[1]![0].staleProcesses.map((p: { pid: number }) => p.pid)).toEqual([101, 202, 203, 204, 205, 206, 207]);
    expect(observed[2]![0]).toMatchObject({ swapUsedPercent: 10, action: 'none' });
    expect(result.ticks.map(t => t.events.filter(e => e.row === 'reclaim').length)).toEqual([0, 1, 0]);
    expect(result.ticks.map(t => t.resources.brainCalls)).toEqual([0, 0, 0]);
    expect(elanSimBodyRuns.n - before).toBe(2);
  }, 30000);

  test('INCIDENT-SELF-OWNER-ROUTE: 10 GUARDIAN self-owned incidents write ledger rows + bell with 0 GUARDIAN→GUARDIAN mails', () => {
    const root = mkdtempSync(join(tmpdir(), 'elan-sim-self-owner-'));
    const dbPath = defaultMsgStorePath(root);
    const store = new MsgStore(dbPath);
    try {
      const io = liveIncidentIo(root, (key, to, body, meta) =>
        postIncidentMail(store, { from: 'GUARDIAN', key, to, body, ...(meta ? { meta } : {}) }).id,
      )!;
      expect(io).not.toBeNull();
      const t0 = Date.parse('2026-12-13T12:00:00.000Z');
      const results = Array.from({ length: 10 }, (_, idx) =>
        raise(io, {
          key: `guardian-hq-swap-94-${idx}`,
          owner: 'GUARDIAN',
          by: 'GUARDIAN',
          severity: 'P1',
          detail: 'HQ swap usage is 94 percent',
        }, new Date(t0 + idx * 60_000)),
      );
      expect(results.every(r => r.outcome === 'opened' && r.notices[0]?.kind === 'bell')).toBe(true);
      expect(readIncidents(io).filter(i => i.owner === 'GUARDIAN')).toHaveLength(10);
      expect(store.list('GUARDIAN', 0, 100, { includeAcked: true })).toHaveLength(0);
      expect(readSeatBell(seatBellPath(dbPath, 'GUARDIAN'))).not.toBeNull();

      // owner != detector still routes to owner mail
      const other = raise(io, { key: 'guardian-to-dsp', owner: 'DSP', by: 'GUARDIAN', detail: 'external fault' }, new Date(t0 + 11 * 60_000));
      expect(other.notices[0]?.kind).toBe('mail');
      expect(store.list('DSP', 0, 100, { includeAcked: true })).toHaveLength(1);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('GUARDIAN-HQ-MEMORY-SWAP-ORGAN: the supervisor pack loads its expectation and real Guardian observation path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hq-swap-pack-'));
    try {
      const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GUARDIAN-HQ-MEMORY-SWAP-ORGAN',
        stateRoot: root, runId: 'hq-swap-pack', expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.expected, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'green', 'pass', null], ['graph', 'green', 'pass', null],
      ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 30000);

  test('determinism: the same scene twice = the same receipt bytes (digest)', async () => {
    const f = join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml');
    const a = (await runElanSimFile(f, 'brd')).receipt!;
    const b = (await runElanSimFile(f, 'brd')).receipt!;
    expect(a.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(b.digest).toBe(a.digest);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(a)).not.toContain(tmpdir());   // no temp path in the receipt
  });
});
test('self-owner incident scenes keep distinct registrations and green expectations in both worlds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-owner-registration-'));
  try {
    for (const [worldId, only] of [
      ['enterprise', 'INCIDENT-SELF-OWNER-ROUTE'],
      ['supervisors', 'SUPERVISOR-INCIDENT-SELF-OWNER-ROUTE'],
      ['supervisors', 'REBUILD-PR-57835-PROOF'],
    ] as const) {
      const result = await runSimWorlds({ worldId, seed: 1, engine: 'both', only, stateRoot: root, runId: `owner-${only}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.expected, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'green', 'pass', null], ['graph', 'green', 'pass', null],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('self-owner scene registrations do not collide across packs', () => {
  const collisions = simPackCollisions(DEFAULT_SIM_WORLD_PACK_ROOT).filter(c =>
    c.id === 'INCIDENT-SELF-OWNER-ROUTE' || c.id === 'SUPERVISOR-INCIDENT-SELF-OWNER-ROUTE');
  expect(collisions).toEqual([]);
});

test('self-owner changed registrations pass the duplicate-scene ratchet', () => {
  const changed = new Set([
    resolve(REPO, 'src/ux-sim/worlds/packs/enterprise/incident-self-owner-route.yaml'),
    resolve(REPO, 'src/ux-sim/worlds/packs/supervisors/incident-self-owner-route.yaml'),
  ]);
  expect(resolveDupScenes(DEFAULT_SIM_WORLD_PACK_ROOT, changed).filter(c =>
    c.id === 'INCIDENT-SELF-OWNER-ROUTE' || c.id === 'SUPERVISOR-INCIDENT-SELF-OWNER-ROUTE')).toEqual([]);
});

test('all changed self-owner proof registrations have a single owner', () => {
  const changed = new Set([
    resolve(REPO, 'src/ux-sim/worlds/packs/enterprise/incident-self-owner-route.yaml'),
    resolve(REPO, 'src/ux-sim/worlds/packs/supervisors/incident-self-owner-route.yaml'),
    resolve(REPO, 'src/ux-sim/worlds/packs/supervisors/REBUILD-PR-57835-PROOF.yaml'),
    resolve(REPO, 'src/ux-sim/worlds/expect/supervisors/incident-self-owner-route.json'),
    resolve(REPO, 'src/ux-sim/worlds/expect/supervisors/REBUILD-PR-57835-PROOF.json'),
  ]);
  expect(resolveDupScenes(DEFAULT_SIM_WORLD_PACK_ROOT, changed)).toEqual([]);
});

test('self-owner supervisor repair keeps the enterprise id out of its pack', () => {
  const ids = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.map(scenario => scenario.id);
  expect(ids).toContain('SUPERVISOR-INCIDENT-SELF-OWNER-ROUTE');
  expect(ids).not.toContain('INCIDENT-SELF-OWNER-ROUTE');
  expect(simPackCollisions(DEFAULT_SIM_WORLD_PACK_ROOT).filter(c => c.id === 'INCIDENT-SELF-OWNER-ROUTE')).toEqual([]);
});
test('INCIDENT-SELF-OWNER-ROUTE: 17 self detections route to ledger bells with zero GUARDIAN mail; a different owner still gets mail', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-self-owner-route-'));
  const policy = loadIncidentPolicy().policy!;
  const mails: string[] = [];
  const bells: string[] = [];
  const io: IncidentIo = {
    stateRoot: root,
    policy,
    notify: notice => { if (notice.kind === 'mail') mails.push(notice.to); },
    fanout: event => { bells.push(event.key); },
  };
  try {
    const detections = Array.from({ length: 17 }, (_, i) => ({
      key: `guardian-self-${i}`,
      owner: 'GUARDIAN',
      by: 'GUARDIAN',
      severity: 'P0',
      detail: `guardian self incident ${i}`,
    }));
    const opened = raiseAll(io, detections, new Date('2026-12-13T12:00:00.000Z'));
    const selfRows = readIncidents(io);
    expect(opened).toHaveLength(17);
    expect(opened.every(r => r.incident?.owner === 'GUARDIAN')).toBe(true);
    expect(selfRows).toHaveLength(17);
    expect(selfRows.every(r => r.owner === 'GUARDIAN' && r.meta.detectors.includes('GUARDIAN'))).toBe(true);
    expect(mails.filter(to => to === 'GUARDIAN')).toHaveLength(0);
    expect(bells).toHaveLength(17);
    expect(new Set(bells).size).toBe(17);

    const otherOwner = raise(io, { key: 'guardian-alerts-tc', owner: 'TC', by: 'GUARDIAN', severity: 'P0', detail: 'distinct owner' }, new Date('2026-12-13T12:01:00.000Z'));
    expect(otherOwner.notices.map(n => n.to)).toEqual(['TC']);
    expect(mails).toEqual(['TC']);
    expect(bells).toHaveLength(18);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('INCIDENT-SELF-OWNER-ROUTE: enterprise registration runs through both world engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-self-owner-enterprise-'));
  try {
    const result = await runSimWorlds({ worldId: 'enterprise', seed: 1, engine: 'both', only: 'INCIDENT-SELF-OWNER-ROUTE', stateRoot: root, runId: 'incident-self-owner-enterprise', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('INCIDENT-SELF-OWNER-ROUTE-SUPERVISORS: the renamed supervisor registration runs through both world engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-self-owner-route-pack-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'INCIDENT-SELF-OWNER-ROUTE-SUPERVISORS', stateRoot: root, runId: 'incident-self-owner-route-pack', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
