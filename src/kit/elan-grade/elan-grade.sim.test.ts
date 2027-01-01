// SUPER-ELAN-GRADE-GATE (B1 · crown 12-17 03:0x) — `grade: super` is a gate (kit/elan-grade G1–G7) on the shipped TC agent.yaml.
//   SHIPPED   tc-super-agent declares grade super and passes · compiled grade = super · an agent without `grade:` = observer
//   REMOVED   v2: deleted → refused with «G1 v2: block» (the conformity monkey · TC-S12)
//   GAPS      no doors · no succession · a KPI with no target → each gap named
// Expected values are independent literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { gradeOf, kpiTreeNodeIds, superGradeGaps, superPowersUsed } from './index.js';
import { elanSimBodyRuns, runElanSimFile } from '../../ux-sim/elan-sim/run.js';

const CARDS = join(import.meta.dir, '../../../graphs/loop-agents');
const TRIG = join(import.meta.dir, '../../../graphs/triggers');
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const tcRaw = (): Record<string, unknown> => parse(readFileSync(join(CARDS, 'tc-super-agent', 'agent.yaml'), 'utf8')) as Record<string, unknown>;

describe('SUPER-ELAN-GRADE-GATE', () => {
  test('SHIPPED: TC passes as super · an agent with no grade is observer', () => {
    const r = lintAgentDir(join(CARDS, 'tc-super-agent'), { triggersDir: TRIG });
    expect([r.errors, r.compiled?.grade]).toEqual([[], 'super']);
    expect(lintAgentDir(join(CARDS, 'judge-butler'), { triggersDir: TRIG }).compiled?.grade).toBe('observer');
  });
  test('G2: a malformed KPI-tree reference is refused by lint', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'grade-g2-')), 'tc-super-agent'); roots.push(join(dir, '..'));
    cpSync(join(CARDS, 'tc-super-agent'), dir, { recursive: true });
    const j = tcRaw();
    (j.v2 as { kpi: { target_ref: string } }).kpi.target_ref = 'not-a-kpi-tree-ref';
    writeFileSync(join(dir, 'agent.yaml'), stringify(j));
    const r = lintAgentDir(dir, { triggersDir: TRIG });
    expect(r.errors).toContain('grade super refused: G2 v2.kpi.target_ref missing (kit/elan-grade · B1)');
    expect(r.compiled).toBeNull();
  });
  test('G2: nonexistent KPI-tree nodes are refused and existing dynamic nodes pass', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'grade-node-')), 'tc-super-agent'); roots.push(join(dir, '..'));
    cpSync(join(CARDS, 'tc-super-agent'), dir, { recursive: true });
    const j = tcRaw();
    const kpi = (j.v2 as { kpi: { target_ref: string } }).kpi;
    for (const ref of ['kpi-tree:landing.no_such_node', 'kpi-tree:stage.no_such_stage']) {
      kpi.target_ref = ref;
      writeFileSync(join(dir, 'agent.yaml'), stringify(j));
      const result = lintAgentDir(dir, { triggersDir: TRIG });
      expect(result.errors).toContain('grade super refused: G2 v2.kpi.target_ref missing (kit/elan-grade · B1)');
      expect(result.compiled).toBeNull();
      expect(gradeOf(j)).toBe('observer');
    }
    kpi.target_ref = 'kpi-tree:stage.pregate';
    writeFileSync(join(dir, 'agent.yaml'), stringify(j));
    const valid = lintAgentDir(dir, { triggersDir: TRIG });
    expect(valid.errors).toEqual([]);
    expect(valid.compiled?.grade).toBe('super');
    expect(gradeOf(j)).toBe('super');
  });
  test('G2: an unreadable or malformed tree policy is unknown, never a list of valid nodes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'grade-policy-')); roots.push(dir);
    expect(kpiTreeNodeIds(join(dir, 'missing.yaml'))).toBeNull();
    const path = join(dir, 'broken.yaml');
    writeFileSync(path, 'stages: [broken');
    expect(kpiTreeNodeIds(path)).toBeNull();
    writeFileSync(path, 'schema: pipeline-council@1\nstages: []\n');
    expect(kpiTreeNodeIds(path)).toBeNull();
    expect(kpiTreeNodeIds()?.has('stage.pregate')).toBe(true);
    expect(kpiTreeNodeIds()?.has('stage.no_such_stage')).toBe(false);
  });
  test('REMOVED: v2: deleted → the lint refuses the file', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'grade-')), 'tc-super-agent'); roots.push(join(dir, '..'));
    cpSync(join(CARDS, 'tc-super-agent'), dir, { recursive: true });
    const j = tcRaw(); delete j.v2;
    writeFileSync(join(dir, 'agent.yaml'), stringify(j));
    const r = lintAgentDir(dir, { triggersDir: TRIG });
    expect(r.errors.filter(e => e.startsWith('grade super refused'))).toEqual(['grade super refused: G1 v2: block missing (kit/elan-grade · B1)']);
    expect(r.compiled).toBeNull();
  });
  test('GAPS: no doors · no succession · a target-less KPI are each named', () => {
    const j = tcRaw();
    const v2 = j.v2 as Record<string, unknown>;
    j.v2 = { ...v2, actors: { doors: [] }, succession: [] };
    j.kpis = [...(j.kpis as unknown[]), { name: 'x', unit: '건' }];
    expect(superGradeGaps(j)).toEqual(['G3 v2.actors.doors ≥ 1', 'G4 v2.succession ≥ 1', 'G7 kpis[] with a target each']);
    expect(gradeOf(j)).toBe('observer');
    expect(gradeOf(tcRaw())).toBe('super');
  });
  test('NULLS (r1c m2): each null alone is a gap — superGradeGaps ⊕ gradeOf ⊕ lintAgentDir', () => {
    const cases: [string, (j: Record<string, unknown>) => void, string][] = [
      ['max_age_min null', j => { const v2 = j.v2 as { perception: { required_inputs: Record<string, unknown>[] } }; v2.perception.required_inputs = v2.perception.required_inputs.map((i, n) => (n === 0 ? { ...i, max_age_min: null } : i)); }, 'G6'],
      ['at_most null', j => { j.kpis = (j.kpis as Record<string, unknown>[]).map((k, n) => (n === 0 ? { ...k, at_most: null } : k)); }, 'G7'],
      ['at_least null', j => { j.kpis = (j.kpis as Record<string, unknown>[]).map((k, n) => { if (n !== 0) return k; const { at_most: _drop, ...rest } = k; return { ...rest, at_least: null }; }); }, 'G7'],
    ];
    for (const [name, mut, g] of cases) {
      const j = tcRaw(); mut(j);
      expect([name, superGradeGaps(j).map(x => x.slice(0, 2))]).toEqual([name, [g]]);
      expect(gradeOf(j)).toBe('observer');
      const dir = join(mkdtempSync(join(tmpdir(), 'grade-n-')), 'tc-super-agent'); roots.push(join(dir, '..'));
      cpSync(join(CARDS, 'tc-super-agent'), dir, { recursive: true });
      writeFileSync(join(dir, 'agent.yaml'), stringify(j));
      const r = lintAgentDir(dir, { triggersDir: TRIG });
      expect([name, r.compiled, r.errors.some(e => e.startsWith(`grade super refused: ${g}`))]).toEqual([name, null, true]);
    }
  });
  test('VALUES (r1b m2): negative · zero · unresolved $policies refs are gaps — through gradeOf and the lint', () => {
    for (const bad of [-5, 0, '$policies.no_such_policy']) {
      const j = tcRaw();
      const v2 = j.v2 as { perception: { required_inputs: Record<string, unknown>[] } };
      v2.perception.required_inputs = v2.perception.required_inputs.map((i, n) => (n === 0 ? { ...i, max_age_min: bad } : i));
      expect([bad, superGradeGaps(j)]).toEqual([bad, ['G6 v2.perception.required_inputs (id · max_age_min)']]);
      expect(gradeOf(j)).toBe('observer');
      const dir = join(mkdtempSync(join(tmpdir(), 'grade-v-')), 'tc-super-agent'); roots.push(join(dir, '..'));
      cpSync(join(CARDS, 'tc-super-agent'), dir, { recursive: true });
      writeFileSync(join(dir, 'agent.yaml'), stringify(j));
      expect(lintAgentDir(dir, { triggersDir: TRIG }).errors.some(e => e.startsWith('grade super refused: G6'))).toBe(true);
    }
  });
  test('SHELL (r1b m1): a v2-shell package (goal.yaml present · dsp) declaring grade: super without v2 → every tick refused (woken or not) · body 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'grade-shell-')); roots.push(dir);
    const scene = join(dir, 'DSP-GRADE-NO-V2.yaml');
    writeFileSync(scene, 'schema: elan-sim-scene@1\nid: DSP-GRADE-NO-V2\ntitle: grade super without v2 on a goal.yaml package\nagent: dsp\nassumptions: { seed: 1, clock: "2026-12-17T04:00:00+09:00", llm: stub }\ntick_min: 10\noverlay:\n  merge: { grade: super }\nticks:\n  - {}\n  - { wake: false }\n  - {}\nexpect:\n  - { tick: 1, kind: refused }\n  - { tick: 2, kind: refused }\n  - { tick: 3, kind: refused }\n  - { kind: acted, none: true }\n');
    const before = elanSimBodyRuns.n;
    const x = (await runElanSimFile(scene, 'dsp')).receipt!;
    expect([x.verdict, x.expect.map(e => e.pass)]).toEqual(['pass', [true, true, true, true]]);
    expect(x.ticks.flatMap(t => t.actions)).toEqual([]);
    expect(elanSimBodyRuns.n - before).toBe(0);   // r1c: the body counter — the refused package's body never ran
    // the counter is live: a scene whose package is NOT refused (TC-S01 · two woken ticks) counts its body runs
    const b2 = elanSimBodyRuns.n;
    await runElanSimFile(join(import.meta.dir, '../../ux-sim/elan-sim/scenes/tc-super-agent/TC-S01-MAIL-DRAIN.yaml'), 'tc-super-agent');
    expect(elanSimBodyRuns.n - b2).toBe(2);
  }, 60_000);
  test('POWERS (r1 · OP): authority super or an act door without grade: super is refused · the shipped fleet has none', async () => {
    const j = tcRaw(); delete j.grade;
    expect(superPowersUsed(j)).toEqual(['authority: super', 'v2.actors.doors']);
    const dir = join(mkdtempSync(join(tmpdir(), 'grade-p-')), 'tc-super-agent'); roots.push(join(dir, '..'));
    cpSync(join(CARDS, 'tc-super-agent'), dir, { recursive: true });
    writeFileSync(join(dir, 'agent.yaml'), stringify(j));
    expect(lintAgentDir(dir, { triggersDir: TRIG }).errors.filter(e => e.startsWith('authority super needs grade'))).toEqual(['authority super needs grade: super — authority: super · v2.actors.doors used without it (kit/elan-grade · B1)']);
    const bad = readdirSync(CARDS).filter(d => { try { return lintAgentDir(join(CARDS, d), { triggersDir: TRIG }).errors.some(e => e.includes('kit/elan-grade')); } catch { return false; } });
    expect(bad).toEqual([]);
  });
});
