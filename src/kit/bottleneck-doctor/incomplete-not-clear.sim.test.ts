// BOTTLENECK-DOCTOR-INCOMPLETE-NOT-CLEAR — 12-11 03:46·04:20 KST the doctor's last-tick read «degraded: tick-incomplete · outcome: clear
// · cause: null» at lands 10/h (target 50) with review holds 16. Two roots: (1) the throughput-controller row stopped at 14:54Z, so
// lands/greens read null and a tick with no red said «clear»; (2) the in-flight observe stamp (≈2 of every 5 min) carried the previous
// «clear». Scenes: tonight's recorded ticks replayed through the real observe() → decide() → cycle() · the in-flight stamp · probes.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decide, draft, missingRequired, probeTrouble, type Facts } from './index.js';
import { cycle, doctorHome } from './cycle.js';
import { livePorts, loadDoctor, observe } from './live.js';
import { stampTick } from './node.js';
import { stageSlotsSnapshotPath } from '../stage-slots/live.js';

const config = loadDoctor();
const { policy } = config;

test('previous diagnosis expires at the configured fact age', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-expiry-'));
  try {
    mkdirSync(doctorHome(root), { recursive: true });
    const path = join(doctorHome(root), 'last-tick.json');
    const start = Date.parse('2026-12-13T00:16:00Z');
    writeFileSync(path, JSON.stringify({ at: new Date(start).toISOString(), outcome: 'ongoing', cause: 'land-ratchet' }));
    stampTick(root, start + 90 * 60_000, 90);
    expect(JSON.parse(readFileSync(path, 'utf8')).previous.cause).toBe('land-ratchet');
    stampTick(root, start + 90 * 60_000 + 1, 90);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ cause: null, outcome: 'unmeasured', previous: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('policy: required KPIs and the slow-probe line live in cos-capacity.yaml', () => {
  expect(policy.measure?.required).toEqual(['lands_per_hour', 'greens_per_hour']);
  expect(Number.isFinite(policy.measure?.slow_probe_ms)).toBe(true);
});

test('E1 · real replay 12-11 02:30~04:30 KST — no tick says «clear» without its KPIs; replay recorded landings as main history', async () => {
  const night = JSON.parse(readFileSync(join(import.meta.dir, 'night-1211.fixture.json'), 'utf8')) as {
    train: Record<string, unknown>[]; ticks: { at: string; said: string; cause: string | null; metrics: Facts['metrics'] }[];
  };
  const root = mkdtempSync(join(tmpdir(), 'doctor-1211-'));
  try {
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), night.train.map(r => JSON.stringify(r)).join('\n') + '\n');
    const snapshot = stageSlotsSnapshotPath(root);
    mkdirSync(dirname(snapshot), { recursive: true });
    const rows = [];
    for (const tick of night.ticks) {
      const at = Date.parse(tick.at);
      const queue = Number(tick.metrics.land_queue_depth ?? 0);
      writeFileSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), Array.from({ length: queue }, (_, i) => `${44000 + i}|p1 head=${'a'.repeat(12)}\n`).join(''));
      writeFileSync(snapshot, JSON.stringify({ at: tick.at, stages: { land: { queueDepth: queue } } }));
      // Replay the recorded PRs as squash subjects, independent of the stale throughput row.
      const gitLog = () => ({ status: 0, stdout: night.train.filter(r => r.event === 'train.landed')
        .map((r, i) => `${r.at}\0${String(i + 1).padStart(40, '0')}\0land (#${r.pr})\0\0`).join('') });
      const observed = await observe(root, at, config, { gitLog, idle: async () => null, jobKindZeroSuccess: async () => [], env: {} });
      const own = ['lands_per_hour', 'system_lands_per_hour', 'landed_per_hour', 'train_stall_min', 'land_queue_depth', 'cars_per_landing_train', 'green_receipts_per_hour', 'land_per_green_ratio'];
      // the other sources (situation · review · hosts · judge) are the doctor's own recorded readings for that tick
      const facts: Facts = { ...observed, metrics: { ...tick.metrics, ...Object.fromEntries(own.map(key => [key, observed.metrics[key] ?? null])) } };
      const d = decide(facts, policy, config.risk, config.targets, config.owners);
      const candidate = d.candidates[0];
      const report = cycle(root, facts, candidate, draft(candidate, at, policy), policy, livePorts(root, at));
      rows.push({ at: tick.at, said: tick.said, outcome: report.outcome, cause: report.cause, owner: candidate?.owner, lands: facts.metrics.lands_per_hour,
        systemLands: facts.metrics.system_lands_per_hour, missing: (report as { missing?: string[] }).missing ?? [] });
    }
    // the old doctor said «clear · cause null» on 7 of tonight's ticks (lands/greens null)
    expect(rows.filter(r => r.said === 'clear').length).toBe(7);
    // now: lands are read on every tick (main history) and no tick says «clear»
    expect(rows.every(r => typeof r.lands === 'number')).toBe(true);
    expect(rows.some(r => r.outcome === 'clear')).toBe(false);
    // The formerly clear ticks now name the measured land bottleneck.
    const formerlyClear = rows.filter(r => r.said === 'clear');
    expect(formerlyClear.every(r => r.cause === 'lands_per_hour' && r.owner === 'TRAIN-MANAGER')).toBe(true);
    // Greens stayed unread all night.
    expect(rows.every(r => r.missing.includes('greens_per_hour'))).toBe(true);
    // the observation rows carry the probe rows
    const obs = readFileSync(join(doctorHome(root), 'observations.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { probes?: Record<string, unknown> });
    expect(obs.every(o => o.probes && 'land_stage' in o.probes && 'throughput' in o.probes)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('E2 · a quiet pipeline with every KPI read and no red is still «clear» (unchanged)', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-clear-'));
  try {
    const at = Date.parse('2026-12-11T00:00:00Z');
    const facts: Facts = { at, throughputAt: null, overloadedHosts: [], risk: { at: new Date(at).toISOString(), schema: 'risk-phase@1', phase: 't', sources: {} },
      metrics: { lands_per_hour: 52, greens_per_hour: 12, 'target:lands_per_hour': 50, 'target:greens_per_hour': 10 } };
    expect(missingRequired(facts, policy)).toEqual([]);
    expect(cycle(root, facts, undefined, null, policy, livePorts(root, at)).outcome).toBe('clear');
    // the same quiet tick with greens unread → «unmeasured» with the name
    const blind = { ...facts, metrics: { ...facts.metrics, greens_per_hour: null } };
    expect(cycle(root, { ...blind, at: at + 60_000 }, undefined, null, policy, livePorts(root, at + 60_000))).toMatchObject({ outcome: 'unmeasured', missing: ['greens_per_hour'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('E3 · the in-flight stamp is «unmeasured» — the previous «clear» stays only under `previous`', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-stamp-'));
  try {
    mkdirSync(doctorHome(root), { recursive: true });
    const tick = join(doctorHome(root), 'last-tick.json');
    writeFileSync(tick, JSON.stringify({ at: '2026-12-10T18:41:00.000Z', outcome: 'clear', cause: null }));
    stampTick(root, Date.parse('2026-12-10T18:46:07.000Z'));
    expect(JSON.parse(readFileSync(tick, 'utf8'))).toMatchObject({ outcome: 'unmeasured', cause: null, degraded: 'tick-incomplete',
      missing: ['tick-incomplete'], previous: { outcome: 'clear', cause: null }, report_at: '2026-12-10T18:41:00.000Z' });
    // a second stamp (the tick died, the next one starts) keeps the last real report as `previous`
    stampTick(root, Date.parse('2026-12-10T18:51:07.000Z'));
    expect(JSON.parse(readFileSync(tick, 'utf8'))).toMatchObject({ outcome: 'unmeasured', previous: { outcome: 'clear' }, report_at: '2026-12-10T18:41:00.000Z' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('E4 · a source that throws is a named failed probe (fallback null), and a slow one is named — the tick still completes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-probe-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), 'not json\n');
    mkdirSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), { recursive: true }); // unreadable queue file (EISDIR)
    let t = 0;
    const f = await observe(root, Date.parse('2026-12-11T00:00:00Z'), config, {
      gitLog: () => ({ status: 1, stdout: '' }), env: {}, clock: () => (t += 1),
      idle: () => new Promise((_, reject) => setTimeout(() => reject(new Error('federation timeout')), 0)),
    });
    expect(f.probes?.idle).toMatchObject({ ok: false });
    expect(f.probes?.idle?.error).toContain('federation timeout');
    expect(f.metrics.idle_with_work).toBeNull();
    expect(f.metrics.land_queue_depth).toBeNull();
    expect(f.probes?.land_queue).toMatchObject({ ok: false });           // the unreadable queue file is a named failure
    expect(f.metrics.landed_per_hour).toBeNull();                         // a torn ledger measures nothing (not 0)
    expect(f.metrics.lands_per_hour).toBeNull();
    expect(f.probes && 'review_waiting' in f.probes).toBe(true);
    expect(probeTrouble({ ...f, probes: { ...f.probes, land_stage: { ms: policy.measure!.slow_probe_ms + 1, ok: true } } }, policy).slow).toEqual(['land_stage']);
    expect(probeTrouble(f, policy).failed).toEqual(expect.arrayContaining(['idle', 'land_queue']));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('E3b · after a completed «brain-failed» report the stamp keeps it as previous (degraded ≠ in flight)', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-stamp-bf-'));
  try {
    mkdirSync(doctorHome(root), { recursive: true });
    const tick = join(doctorHome(root), 'last-tick.json');
    writeFileSync(tick, JSON.stringify({ at: '2026-12-10T18:41:00.000Z', outcome: 'prescribed', cause: 'lands_per_hour', degraded: 'brain-failed' }));
    stampTick(root, Date.parse('2026-12-10T18:46:07.000Z'));
    expect(JSON.parse(readFileSync(tick, 'utf8'))).toMatchObject({ outcome: 'unmeasured', previous: { outcome: 'prescribed', cause: 'lands_per_hour' },
      report_at: '2026-12-10T18:41:00.000Z' });
    // no last-tick at all → no previous, no report_at (never a fake {outcome: null})
    rmSync(tick);
    stampTick(root, Date.parse('2026-12-10T18:51:07.000Z'));
    expect(JSON.parse(readFileSync(tick, 'utf8'))).toMatchObject({ outcome: 'unmeasured', previous: null, report_at: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
