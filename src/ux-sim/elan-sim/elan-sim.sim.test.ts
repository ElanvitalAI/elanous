// Registered scenes: independent expectations exercise the real tick door.
import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { simWorldScenarios } from '../sim-world/supervisors/incident-ledger-amnesia.js';
import { simWorldScenarios as reviewSimWorldScenarios } from '../sim-world/supervisors/review-no-hardcoded-reviewers.js';
import { runSimWorlds } from '../sim-world/kernel.js';
import { casePath } from '../../kit/case-ledger/index.js';
import { loadChaosCatalog } from '../../kit/chaos-drill/catalog.js';
import { chaosReport, drillLedgerPath, readDrillLedger, runDrill } from '../../kit/chaos-drill/executor.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../kit/incident/index.js';
import { tmpdir } from 'node:os';
import { elanSimBodyRuns, registeredScenes, runElanSimFile, runElanSimScene } from './run.js';
import { parseElanSimScene } from './scene.js';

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
    expect(x.lint!.errors[0]).toBe('kpis[4].at_least: missing policy ref $policies.working_hands_ratio_min_undeclared');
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
    const observed = result.ticks.map(t => t.events.filter(e => e.row === 'hq-memory-observed').map(e => JSON.parse(e.detail)));
    expect(observed[1]![0]).toMatchObject({ host: 'mshq', swapUsedPercent: 94, swapThresholdPercent: 80, action: 'reclaim', actionRef: 'pid=101' });
    expect(observed[1]![0].topRss[0]).toMatchObject({ pid: 101, rssKb: 1_200_000, version: '0.4.8', ageSec: 604800 });
    expect(observed[1]![0].staleProcesses.map((p: { pid: number }) => p.pid)).toEqual([101, 202, 203, 204, 205, 206, 207]);
    expect(observed[2]![0]).toMatchObject({ swapUsedPercent: 10, action: 'none' });
    expect(result.ticks.map(t => t.events.filter(e => e.row === 'reclaim').length)).toEqual([0, 1, 0]);
    expect(result.ticks.map(t => t.resources.brainCalls)).toEqual([0, 0, 0]);
    expect(elanSimBodyRuns.n - before).toBe(2);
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

test('incident clock survives a current ledger longer than the tail before rotation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-tail-'));
  try {
    const policy = loadIncidentPolicy().policy!;
    const io = { stateRoot: root, policy };
    const start = new Date('2026-01-01T00:00:00.000Z');
    expect(raise(io, { key: 'old', owner: 'TC', by: 'OP', detail: 'old' }, start).outcome).toBe('opened');
    const path = casePath(root, policy.domain);
    appendFileSync(path, `${JSON.stringify({ id: 'noise', domain: policy.domain, state: 'detected', at: '2026-01-01T00:00:00.000Z', by: 'OP', why: 'noise' })}\n`.repeat(5001));
    const again = raise(io, { key: 'old', owner: 'TC', by: 'OP', detail: 'again' }, new Date('2026-01-01T03:00:00.000Z'));
    expect(again.outcome).toBe('merged');
    expect(readIncidents(io).find(i => i.key === 'old')?.detectedAt).toBe('2026-01-01T00:00:00.000Z');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('enterprise incident ledger scene is registered under its unique id', async () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-enterprise-sim-'));
  try {
    const result = await runSimWorlds({ worldId: 'enterprise', seed: 1, engine: 'both', only: 'ENTERPRISE-INCIDENT-LEDGER-AMNESIA', stateRoot: root, runId: 'incident-enterprise', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('AUD-FALSE-GREEN-CONTROL-KPI: card KPI ok with 6h primary_kpi breach and 0 acts → false-green & sick; control stays ok', async () => {
  const f = join(REPO, 'src/ux-sim/elan-sim/scenes/fleet-audit/AUD-FALSE-GREEN-CONTROL-KPI.yaml');
  const r = await runElanSimFile(f, 'fleet-audit');
  const x = r.receipt!;
  expect(x.verdict).toBe('pass');
  expect(x.knownDefect).toBeNull();
  const tm = x.expect.find(e => e.expect.kind === 'incident' && e.expect.row === 'train-manager');
  expect(tm?.pass).toBe(true);
  expect(tm?.why).toContain('sick');
  expect(tm?.why).toContain('false-green');
  expect(tm?.why).toContain('watch-only');
  const healthy = x.expect.find(e => e.expect.kind === 'acted' && e.expect.row === 'healthy');
  expect(healthy?.pass).toBe(true);
  expect(healthy?.why).toContain('healthy ok');
});

test('supervisor incident ledger scene retains flood counts and resolved cases after rotation', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['INCIDENT-LEDGER-AMNESIA']);
  const root = mkdtempSync(join(tmpdir(), 'incident-supervisor-sim-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'INCIDENT-LEDGER-AMNESIA', stateRoot: root, runId: 'incident-amnesia', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('AUD-FALSE-GREEN-CONTROL-KPI: the world contradicts a green control KPI', async () => {
  const file = join(REPO, 'src/ux-sim/elan-sim/scenes/fleet-audit/AUD-FALSE-GREEN-CONTROL-KPI.yaml');
  const result = (await runElanSimFile(file, 'fleet-audit')).receipt!;
  expect(result.verdict).toBe('pass');
  expect(result.expect[0]!.why).toContain('train-manager sick');
  expect(result.expect[0]!.why).toContain('false-green');
});

test('COS-HEALTH-FOLDED-STAGE-STARVED-1213: wait 0 across all stages with land 4/h vs target 50/h -> stage_balance_breaches nonzero and 1 OP cause card', async () => {
  const f = join(REPO, 'src/ux-sim/elan-sim/scenes/steward-mail/COS-HEALTH-FOLDED-STAGE-STARVED-1213.yaml');
  const r = await runElanSimFile(f, 'steward-mail');
  const x = r.receipt!;
  expect(x.verdict).toBe('pass');
  expect(x.ticks[0]!.kpi).toEqual({ name: 'stage_balance_breaches', value: 1, ok: false });
  const cards = x.ticks.flatMap(t => t.events.filter(e => e.kind === 'card' && e.to === 'OP'));
  expect(cards).toHaveLength(1);
  expect(cards[0]!.detail).toContain('pregate');
});

test('review routing scene runs through the supervisor pack on both engines', async () => {
  expect(reviewSimWorldScenarios.map(s => s.id)).toEqual(['REVIEW-NO-HARDCODED-REVIEWERS']);
  const root = mkdtempSync(join(tmpdir(), 'review-supervisor-sim-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'REVIEW-NO-HARDCODED-REVIEWERS', stateRoot: root, runId: 'review-routing', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('LOOP-OK-FROM-PRIMARY-KPI: TM-LANDS-6-CONTROL-KPI-OK-1213 yields kpiOk=false from primary lands_per_hour 6/h (target >= 50) while control passes', async () => {
  const f = join(REPO, 'src/ux-sim/elan-sim/scenes/train-manager/TM-LANDS-6-CONTROL-KPI-OK-1213.yaml');
  const r = await runElanSimFile(f, 'train-manager');
  const x = r.receipt!;
  expect(x.verdict).toBe('pass');
  expect(x.ticks).toHaveLength(1);
  expect(x.ticks[0]!.kpi).toEqual({ name: 'hot_file_churn_refusals', value: 0, ok: true });
  expect(x.ticks[0]!.primaryKpi).toEqual({
    name: 'lands_per_hour',
    value: 6,
    ok: false,
    line: 'lands_per_hour 6 /h (target ≥ 50)',
  });
  expect(x.ticks[0]!.kpiOk).toBe(false);
}, 30000);

test('CHAOS-LYING-DIAGNOSIS-DRILLS: six lying-diagnosis monkeys pass and verdict counts detectTruthful independently of healing', async () => {
  const catalog = loadChaosCatalog();
  const lyingIds = [
    'lying.control-kpi-ok',
    'lying.green-inventory',
    'lying.ledger-rotation',
    'lying.old-version-process',
    'lying.swap-pressure',
    'lying.stale-cause-incomplete-tick',
  ];
  expect(lyingIds.every(id => catalog.monkeys.some(m => m.id === id))).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'chaos-lying-sim-'));
  try {
    const t0 = new Date('2026-12-26T00:00:00.000Z');
    const results = [];
    for (const id of lyingIds) {
      results.push(await runDrill(catalog, id, { universe: 'test', root, now: t0 }));
    }
    expect(results.map(r => [r.monkey, r.verdict, r.detectTruthful])).toEqual(lyingIds.map(id => [id, 'PASS', true]));
    // Real blind-auditor & blind-doctor lying detections fail with false-detect and detectTruthful=false.
    const blindAudit = await runDrill(catalog, 'lying.control-kpi-ok', { universe: 'sim', root, now: t0, overrides: { skip_primary_crosscheck: true } });
    expect(blindAudit.verdict).toBe('FAIL');
    expect(blindAudit.reason).toBe('false-detect');
    expect(blindAudit.detectTruthful).toBe(false);
    const blindDoctor = await runDrill(catalog, 'lying.stale-cause-incomplete-tick', { universe: 'sim', root, now: t0, overrides: { skip_park_freshness: true } });
    expect(blindDoctor.verdict).toBe('FAIL');
    expect(blindDoctor.reason).toBe('false-detect');
    expect(blindDoctor.detectTruthful).toBe(false);
    // Body-breaking scene detected truthfully but unhealed keeps existing verdict & counts detectTruthful=true.
    const unhealed = await runDrill(catalog, 'org.owner-deleted', { universe: 'sim', root, now: t0 });
    expect(unhealed.verdict).toBe('FAIL');
    expect(unhealed.reason).toBe('detected-not-healed');
    expect(unhealed.detectTruthful).toBe(true);
    const rep = chaosReport(readDrillLedger(drillLedgerPath(root, catalog)), 0);
    expect(rep.drills).toBe(9);
    expect(rep.selfHealPct).toBe(67);
    expect(rep.detectTruthfulPct).toBe(78);
    expect(rep.rows.find(r => r.monkey === 'lying.control-kpi-ok')).toMatchObject({ drills: 2, pass: 1, detectTruthful: 1, detectTruthfulPct: 50, selfHealPct: 50 });
    expect(rep.rows.find(r => r.monkey === 'lying.stale-cause-incomplete-tick')).toMatchObject({ drills: 2, pass: 1, detectTruthful: 1, detectTruthfulPct: 50, selfHealPct: 50 });
    expect(rep.rows.find(r => r.monkey === 'org.owner-deleted')).toMatchObject({ drills: 1, pass: 0, detectTruthful: 1, detectTruthfulPct: 100, selfHealPct: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
