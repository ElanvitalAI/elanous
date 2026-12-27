import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from '../sim-world/supervisors/incident-ledger-amnesia.js';
import { simWorldScenarios as reviewSimWorldScenarios } from '../sim-world/supervisors/review-no-hardcoded-reviewers.js';
import { runSimWorlds } from '../sim-world/kernel.js';
import { casePath } from '../../kit/case-ledger/index.js';
import { loadChaosCatalog } from '../../kit/chaos-drill/catalog.js';
import { chaosReport, drillLedgerPath, readDrillLedger, runDrill } from '../../kit/chaos-drill/executor.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../kit/incident/index.js';
import { runElanSimFile } from './run.js';

const REPO = resolve(import.meta.dir, '../../..');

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
