// kit/tab-health accountability tests — CEO-HAND-NORMALIZATION-ACCOUNTABILITY (대표 12-02 #269787).
// face2(형태·스키마 fail-closed) + face3(결속 파손 주입 → throw) + face1(실제 기계와의 결속 — 이것이 done-when 의 증명).
// 이 시험 하나가 칸의 판정식 역할: 팩이 실제 hand-tab-health.yaml·run-doctor·guardian agent.yaml 과 어긋나면 빨간색.
import { describe, expect, test } from 'bun:test';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  HAND_TAB_ACCOUNTABILITY_FILE, accountabilityPackFrom, readAccountabilityPack,
  verifyAccountabilityBinding, verifyHandTabAccountability, STAGE_NAMES,
} from './accountability';

// src/kit/tab-health → three levels up is the repo root (graphs/ · package.json live there).
const REPO_ROOT = join(import.meta.dir, '../../..');
const REAL_GRAPH = join(REPO_ROOT, 'graphs/triggers/hand-tab-health.yaml');
const REAL_RD = join(REPO_ROOT, 'graphs/loop-agents/run-doctor/agent.yaml');
const REAL_GUARDIAN = join(REPO_ROOT, 'graphs/loop-agents/guardian/agent.yaml');

const scratch = (name: string): string => {
  const d = join(tmpdir(), `hta-${name}-${process.pid}-${Date.now()}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const dirnameOf = (p: string): string => p.slice(0, p.lastIndexOf('/'));
/** A synthetic repo skeleton (graph + run-doctor + guardian agent.yaml) — mutation-ready for ruin tests. */
const synthRepo = (root: string, graph: object, rd: object, guardian: object): string => {
  mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
  mkdirSync(join(root, 'graphs/loop-agents/run-doctor'), { recursive: true });
  mkdirSync(join(root, 'graphs/loop-agents/guardian'), { recursive: true });
  writeFileSync(join(root, 'graphs/triggers/hand-tab-health.yaml'), JSON.stringify(graph, null, 2) + '\n', 'utf8');
  writeFileSync(join(root, 'graphs/loop-agents/run-doctor/agent.yaml'), JSON.stringify(rd, null, 2) + '\n', 'utf8');
  writeFileSync(join(root, 'graphs/loop-agents/guardian/agent.yaml'), JSON.stringify(guardian, null, 2) + '\n', 'utf8');
  return join(root, 'graphs/triggers/hand-tab-health.yaml');
};

// mirror of the REAL hand-tab-health.yaml (the binding target — kept identical to origin/main)
const REAL_GRAPH_DOC = readGraphFile(REAL_GRAPH) as Record<string, unknown>;
const FIXTURE_GRAPH = JSON.parse(JSON.stringify(REAL_GRAPH_DOC)) as Record<string, any>;
const FIXTURE_RD = {
  supervises: [
    { graph: 'run-supervisor-agent', kpis: ['zombie_runs'] },
    { graph: 'hand-tab-health', kpis: ['hand_tab_healthy'] },
  ],
};
const FIXTURE_GUARDIAN = {
  supervises: [
    { graph: 'hand-pool', kpis: ['hand_utilization'] },
    { graph: 'hand-converge', kpis: ['hands_gap'] },
  ],
};
const packDoc = parse(readFileSync(HAND_TAB_ACCOUNTABILITY_FILE, 'utf8')) as Record<string, unknown>;
const CLEAN_PACK = accountabilityPackFrom(packDoc);

/** Build one ruined synthetic repo; returns the three binding target files for verifyAccountabilityBinding. */
const ruined = (mutate: {
  graph?: (g: Record<string, any>) => void;
  rd?: (rd: Record<string, any>) => void;
  guardian?: (gd: Record<string, any>) => void;
}): { graphFile: string; runDoctorFile: string; guardianFile: string } => {
  const root = scratch('ruin');
  const g = JSON.parse(JSON.stringify(FIXTURE_GRAPH)) as Record<string, any>;
  const rd = JSON.parse(JSON.stringify(FIXTURE_RD)) as Record<string, any>;
  const gd = JSON.parse(JSON.stringify(FIXTURE_GUARDIAN)) as Record<string, any>;
  mutate.graph?.(g);
  mutate.rd?.(rd);
  mutate.guardian?.(gd);
  const graphFile = synthRepo(root, g, rd, gd);
  return { graphFile, runDoctorFile: join(root, 'graphs/loop-agents/run-doctor/agent.yaml'), guardianFile: join(root, 'graphs/loop-agents/guardian/agent.yaml') };
};

// ── face1: the pack binds the REAL machine (this is the cell's done-when proof) ──
describe('hand-tab-accountability: the pack binds the real machine', () => {
  test('the pack exists and parses', () => {
    expect(existsSync(HAND_TAB_ACCOUNTABILITY_FILE)).toBe(true);
    const pack = readAccountabilityPack();
    expect(pack.schema).toBe('hand-tab-accountability/1');
    expect(pack.ownerSeat).toBe('RUN-DOCTOR');
    expect(pack.ownerLoop).toBe('loop:run-doctor@1');
    expect(pack.escalationSeat).toBe('OP');
    expect(pack.guardianBoundary).toBe('host-sanitize-only');
    expect(pack.stages.detect.owner).toBe('RUN-DOCTOR');
  });

  test('verifyHandTabAccountability() against the REAL repo files passes (the binding holds)', () => {
    expect(() => verifyHandTabAccountability()).not.toThrow();
  });

  test('every deadline name in the pack exists in the real graph body.policies', () => {
    const g = readGraphFile(REAL_GRAPH) as any;
    const policyKeys = Object.keys(g.body.policies);
    for (const name of CLEAN_PACK.deadlinesBind) expect(policyKeys).toContain(name);
  });

  test('STAGE_NAMES is the ladder detect → act → recover', () => {
    expect(STAGE_NAMES).toEqual(['detect', 'act', 'recover']);
  });
});

// ── face2: shape validation — a malformed pack throws (no silent default) ──
describe('hand-tab-accountability: fail-closed pack shape', () => {
  const ruinPack = (mut: (d: Record<string, any>) => void): Record<string, any> => {
    const d = JSON.parse(JSON.stringify(packDoc)) as Record<string, any>;
    mut(d);
    return d;
  };

  test('a non-map pack throws', () => {
    expect(() => accountabilityPackFrom('nope')).toThrow();
    expect(() => accountabilityPackFrom(null)).toThrow();
  });
  test('wrong schema throws', () => {
    expect(() => accountabilityPackFrom(ruinPack(d => { d.schema = 'other/2'; }))).toThrow(/schema/);
  });
  test('a non-seat owner_seat throws', () => {
    expect(() => accountabilityPackFrom(ruinPack(d => { d.owner_seat = 'run-doctor-lowercase'; }))).toThrow(/owner_seat/);
  });
  test('a non-loop owner_loop throws', () => {
    expect(() => accountabilityPackFrom(ruinPack(d => { d.owner_loop = 'run-doctor'; }))).toThrow(/owner_loop/);
  });
  test('empty guardian_not_owner_of throws', () => {
    expect(() => accountabilityPackFrom(ruinPack(d => { d.guardian_not_owner_of = []; }))).toThrow(/guardian_not_owner_of/);
  });
  test('stage.next jump (detect → recover) throws', () => {
    expect(() => accountabilityPackFrom(ruinPack(d => { d.stages.detect.next = 'recover'; }))).toThrow(/detect.next/);
  });
  test('stage.next = done on detect throws (not the terminal stage)', () => {
    expect(() => accountabilityPackFrom(ruinPack(d => { d.stages.detect.next = 'done'; }))).toThrow(/detect.next/);
  });
  test('empty handover.when_policies throws', () => {
    expect(() => accountabilityPackFrom(ruinPack(d => { d.handover.incident.when_policies = []; }))).toThrow(/when_policies/);
  });
  test('missing handover.incident throws', () => {
    expect(() => accountabilityPackFrom(ruinPack(d => { delete d.handover.incident; }))).toThrow(/handover.incident/);
  });
  test('a non-string deadlines_bind entry throws', () => {
    expect(() => accountabilityPackFrom(ruinPack(d => { d.deadlines_bind = [d.deadlines_bind[0], 42]; }))).toThrow(/deadlines_bind/);
  });
  test('a pack file that does not exist throws', () => {
    expect(() => readAccountabilityPack(join(scratch('missing'), 'nope.yaml'))).toThrow(/no .*nope.yaml/);
  });
});

// ── face3: binding ruin injection — the binding machine throws on every drift ──
describe('hand-tab-accountability: binding drift throws', () => {
  test('a clean synthetic repo verifies (sanity)', () => {
    const f = ruined({});
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).not.toThrow();
  });
  test('graph owner drift (address ≠ RUN-DOCTOR) throws ①', () => {
    const f = ruined({ graph: g => { g.body.address = 'DSP'; } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/body\.address .* ≠ .* owner_seat/);
  });
  test('supervisor primary drift throws (no run-doctor primary)', () => {
    const f = ruined({ graph: g => { g.supervisors = [{ ref: 'loop:guardian@1', role: 'primary' }]; } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/primary/);
  });
  test('escalation seat drift (loop.owner ≠ OP) throws', () => {
    const f = ruined({ graph: g => { g.loop.owner = 'TC'; } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/loop\.owner .* ≠ .* escalation_seat/);
  });
  test('KPI name drift throws', () => {
    const f = ruined({ graph: g => { g.body.kpi.name = 'other_kpi'; } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/kpi/);
  });
  test('tick cron drift throws', () => {
    const f = ruined({ graph: g => { g.loop.trigger.cron = '*/1 * * * *'; } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/cron/);
  });
  test('guardian boundary breach (guardian supervises hand-tab-health) throws ③', () => {
    const f = ruined({ guardian: gd => { gd.supervises.push({ graph: 'hand-tab-health' }); } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/guardian agent.yaml supervises lists hand-tab-health/);
  });
  test('D18 pair break (run-doctor drops the graph) throws', () => {
    const f = ruined({ rd: rd => { rd.supervises = rd.supervises.filter((s: any) => s.graph !== 'hand-tab-health'); } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/D18 pair/);
  });
  test('an unbound deadline (policy name removed from graph) throws', () => {
    const f = ruined({ graph: g => { delete g.body.policies.tab_sustain_min; } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/tab_sustain_min.*not in the graph body.policies/);
  });
  test('missing incident door in rights.actions throws', () => {
    const f = ruined({ graph: g => { g.body.rights.actions = g.body.rights.actions.filter((a: string) => a !== 'incident'); } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/incident action/);
  });
  test('missing provider-switch door throws', () => {
    const f = ruined({ graph: g => { g.body.rights.actions = g.body.rights.actions.filter((a: string) => a !== 'propose-provider-switch'); } });
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, f)).toThrow(/resume-llm.*propose-provider-switch/);
  });
  test('a missing graph file throws (no silent pass)', () => {
    const root = scratch('noGraph');
    expect(() => verifyAccountabilityBinding(CLEAN_PACK, {
      graphFile: join(root, 'graphs/triggers/hand-tab-health.yaml'),
      runDoctorFile: join(root, 'graphs/loop-agents/run-doctor/agent.yaml'),
      guardianFile: join(root, 'graphs/loop-agents/guardian/agent.yaml'),
    })).toThrow(/no .*hand-tab-health.yaml/);
  });
  test('severity drift (incident severity P1 → P3) throws', () => {
    const d = JSON.parse(JSON.stringify(packDoc)) as Record<string, any>;
    d.handover.incident.severity = 'P3';
    const pack = accountabilityPackFrom(d);
    const f = ruined({});
    expect(() => verifyAccountabilityBinding(pack, f)).toThrow(/severity/);
  });
});

// keep the import meaningful for face1 (REAL_RD/REAL_GUARDIAN are the binding targets named in comments)
void REAL_RD;
void REAL_GUARDIAN;
