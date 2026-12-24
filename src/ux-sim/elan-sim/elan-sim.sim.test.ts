// Registered scenes: independent expectations exercise the real tick door.
import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { simWorldScenarios } from '../sim-world/supervisors/incident-ledger-amnesia.js';
import { runSimWorlds } from '../sim-world/kernel.js';
import { casePath } from '../../kit/case-ledger/index.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../kit/incident/index.js';
import { tmpdir } from 'node:os';
import { elanSimBodyRuns, registeredScenes, runElanSimFile, runElanSimScene } from './run.js';
import { parseElanSimScene } from './scene.js';

const REPO = resolve(import.meta.dir, '../../..');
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
    expect(result.ticks.map(t => t.resources.brainCalls)).toEqual([0, 0, 0]);
    expect(elanSimBodyRuns.n - before).toBe(2);
  });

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

test('supervisor incident ledger scene retains flood counts and resolved cases after rotation', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['INCIDENT-LEDGER-AMNESIA']);
  const root = mkdtempSync(join(tmpdir(), 'incident-supervisor-sim-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'INCIDENT-LEDGER-AMNESIA', stateRoot: root, runId: 'incident-amnesia', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
