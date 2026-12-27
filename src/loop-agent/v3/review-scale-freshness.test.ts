import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTestStateRoot } from '../../nexus/paths.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../kit/op-phase/live.js';
import { decideSet } from '../../kit/op-phase/index.js';
import { lintAgentDir } from './agent-yaml.js';
import { listedRow } from './listed.js';

test('phase-overlaid KPI target is used for stale listed rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'listed-phase-'));
  const now = Date.parse('2026-12-14T18:36:00Z');
  try {
    setTestStateRoot(root);
    const tickAt = now - 61 * 60_000;
    const phase = decideSet({ phase: 'ACCEL', green: 20, budgets: {}, by: 'OP', why: 'phase fixture' }, livePhasePolicy(), standingTargets(), liveCaps(livePhasePolicy()), new Date(tickAt));
    expect(phase.row).toBeDefined();
    appendRow(root, phase.row!);
    const home = join(root, 'loop-agents/judge-butler'); mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: new Date(tickAt).toISOString(), kpi: { greensLastHour: 12, frozenHands: 0, liveWaitCells: 0 } }));
    const c = lintAgentDir('graphs/loop-agents/judge-butler', { triggersDir: 'graphs/triggers' }).compiled!;
    const row = listedRow(c, root, 'OP', now);
    expect(row.kpi).toContain('greens_per_hour ? /h (목표 ≥ 20) 모름 (stale 61m)');
    expect(row.kpiOk).toBe(null);
  } finally {
    setTestStateRoot(null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('stale review scale KPI is unknown with age, not a violation', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-scale-'));
  try {
    const home = join(root, 'loop-agents/review-loop'); mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ at: '2026-12-06T18:36:00Z', successRatio: 0 }));
    const c = lintAgentDir('graphs/loop-agents/review-loop', { triggersDir: 'graphs/triggers' }).compiled!;
    const row = listedRow(c, root, 'OP', Date.parse('2026-12-14T18:36:00Z'));
    const k = row.kpis.find(k => k.name === 'review_capsule_success_ratio')!;
    expect(k.value).toBeNull(); expect(k.ok).toBeNull(); expect(k.line).toContain('11520m');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
