// LOOP-AGENT-ADMISSION-GATE — unit + real installPlugin (`plugin add`) integration tests.
import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { listTriggers, openTriggerRegistry } from '../../loops/trigger-registry.js';
import { compilePluginYaml } from '../core/plugin-yaml.js';
import {
  admissionAuditPath, collectRepoAdmissionIndex, evaluateLoopAgentAdmission, indexUnitFromAgentDoc,
  loadAdmissionPolicy, parseAdmissionPolicy, reevaluateHistoricalCohort, type HistoricalCandidateInput,
} from './loop-agent-admission.js';
import { installPlugin, listInstalledPlugins } from './plugin-install.js';

const REPO = resolve(import.meta.dir, '../../..');
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const tmp = () => { const r = mkdtempSync(join(tmpdir(), 'adm-gate-')); roots.push(r); return r; };

function makePluginPackage(baseDir: string, id: string, agentYaml: string): string {
  const pkgDir = join(baseDir, 'plugins', id);
  const agentDir = join(baseDir, 'graphs', 'loop-agents', id);
  const trigDir = join(baseDir, 'graphs', 'triggers');
  mkdirSync(pkgDir, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(trigDir, { recursive: true });
  writeFileSync(join(agentDir, 'agent.yaml'), agentYaml);
  writeFileSync(join(agentDir, 'soul.md'), `# ${id}\n`);
  const recipesPath = join(trigDir, 'recipes.yaml');
  const existingRecipes = existsSync(recipesPath) ? readFileSync(recipesPath, 'utf8') : '';
  // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW`
  writeFileSync(recipesPath, `${existingRecipes}sim-${id}-tick:\n  command: 'echo "{\\"outcome\\":\\"ok\\"}"'\n` + '  timeout_ms: 5000\n');
  writeFileSync(join(trigDir, `${id}-agent.yaml`), [
    `graph_id: ${id}-agent`,
    'version: 1',
    'loop:',
    `  title: ${id}`,
    '  root: OP',
    '  owner: OP',
    '  trigger: { cron: "*/15 * * * *" }',
    `  goal: { kind: file-mtime, path: "${id}.heartbeat" }`,
    '  failure: { goal_deadline_min: 15, max_attempts: 1, backoff_sec: [30] }',
    'entry_node: tick',
    'terminal_nodes: [done]',
    'nodes:',
    // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW`
    `  - { node_id: tick, kind: agent, recipe: 'cmd:sim-${id}-tick', ` + 'max_visits: 1 }',
    '  - { node_id: done, kind: gate, max_visits: 1 }',
    'edges:',
    '  - { from: tick, on: outcome, map: { ok: done, fail: done, error: done } }',
    '',
  ].join('\n'));
  writeFileSync(join(pkgDir, 'plugin.yaml'), [
    'apiVersion: elanous.dev/plugin/v2',
    `loopAgent: ../../graphs/loop-agents/${id}/agent.yaml`,
    'trust: builtin',
    'capabilities: [proc:elanous]',
    '',
  ].join('\n'));
  writeFileSync(join(pkgDir, 'plugin.json'), compilePluginYaml(pkgDir));
  return pkgDir;
}

function validAgentYaml(id: string, opts: {
  readonly kpis?: boolean;
  readonly actions?: readonly string[];
  readonly learn?: boolean;
  readonly supervises?: boolean;
  readonly subject?: string;
} = {}): string {
  const kpis = opts.kpis ?? true;
  const actions = opts.actions ?? ['reroute-queue', 'rebalance-pool'];
  const learn = opts.learn ?? true;
  const supervises = opts.supervises ?? true;
  const subject = opts.subject ?? `unique-domain-${id}-ledger`;
  return [
    'apiVersion: elanous/loop-agent@3',
    'manifest:',
    `  name: ${id}`,
    '  version: 1.0.0',
    `  description: "autonomous supervisor for ${subject}"`,
    '  provides:',
    `    agent: ${id}`,
    `    kpis: ${kpis ? `[${id.replace(/-/g, '_')}_ratio]` : '[]'}`,
    'identity:',
    `  id: ${id}`,
    `  address: ${id.toUpperCase().replace(/-/g, '_')}`,
    '  rank: supervisor',
    '  soul: soul.md',
    'wake:',
    `  registered_as: ${id}-agent`,
    'card:',
    `  name: ${id}`,
    `  subject: "${subject}"`,
    `  actions: [${actions.join(', ')}]`,
    'goal: "keep domain KPI healthy through multi-action closed loop"',
    'policies:',
    '  knowhow_promote_min: 1',
    `kpis:${kpis ? `\n  - { name: ${id.replace(/-/g, '_')}_ratio, at_least: 0.9 }` : ' []'}`,
    ...(supervises ? ['supervises:', `  - { graph: ${id}-sub-graph, kpis: [${id.replace(/-/g, '_')}_ratio] }`] : []),
    'body:',
    '  entry_node: observe',
    '  terminal_nodes: [done]',
    '  nodes:',
    // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW`
    `    - { node_id: observe, kind: ${id}.observe, ` + 'max_visits: 1 }',
    '    - { node_id: act, kind: loop-agent.act, max_visits: 1 }',
    ...(learn ? [
      '    - { node_id: reflect, kind: reflect, optional: true }',
      '    - { node_id: plan, kind: plan, optional: true }',
      '    - { node_id: learn-knowhow, kind: learn-knowhow, optional: true }',
    ] : []),
    '    - { node_id: done, kind: gate }',
    '  edges:',
    `    - { from: observe, on: outcome, map: ${kpis ? '{ ok: done, breach: act }' : '{ ok: done }'} }`,
    '    - { from: act, on: outcome, map: { ok: done } }',
    'actions:',
    ...actions.map((a, idx) =>
      `  - { id: ${a}, channel: self, target: self${kpis ? `, serves: [${id.replace(/-/g, '_')}_ratio]` : ''}${learn && idx === 1 ? `, fallback: ${actions[0]}` : ''} }`,
    ),
    ...(learn ? ['memory:', '  knowhow: knowhow.md'] : []),
    '',
  ].join('\n');
}

describe('LOOP-AGENT-ADMISSION-GATE policy & 5 criteria', () => {
  test('shipped policy parses with all 5 criteria and rejects empty/corrupt policy', () => {
    const p = loadAdmissionPolicy();
    expect(p.criteria).toEqual({
      requireKpiDrivesAction: true,
      // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW`
      minActions: 2,
      requireLessonInNextAction: true,
      // 출처: 내부 문서 `AGENT-PLUGIN-GRAPH-WORKFLOW`
      maxFourIndexOverlaps: 0,
      requireBeyondKitGraphEvidence: true,
    });
    expect(p.historicalCohort.retainedExpected.length).toBe(6);
    expect(p.historicalCohort.demoteExpected.length).toBe(8);
    expect(() => parseAdmissionPolicy('')).toThrow('empty policy input');
    expect(() => loadAdmissionPolicy('/nonexistent/loop-agent-admission.yaml')).toThrow('unreadable');
  });

  test('each of the 5 criteria independently gates admission and recommends graph/kit on reject', () => {
    const p = loadAdmissionPolicy();
    const ok = evaluateLoopAgentAdmission('sim-admit-ok', validAgentYaml('sim-admit-ok'), p, []);
    expect([ok.allowed, ok.recommendation, ok.failedCriteria]).toEqual([true, 'admit', []]);

    const noKpi = evaluateLoopAgentAdmission('sim-no-kpi', validAgentYaml('sim-no-kpi', { kpis: false }), p, []);
    expect([noKpi.allowed, noKpi.recommendation, noKpi.failedCriteria]).toEqual([false, 'demote-to-graph-or-kit', ['kpi_drives_action']]);

    const oneAct = evaluateLoopAgentAdmission('sim-one-act', validAgentYaml('sim-one-act', { actions: ['notify-only'] }), p, []);
    expect([oneAct.allowed, oneAct.recommendation, oneAct.failedCriteria]).toEqual([false, 'demote-to-graph-or-kit', ['min_actions']]);

    const noLearn = evaluateLoopAgentAdmission('sim-no-learn', validAgentYaml('sim-no-learn', { learn: false }), p, []);
    expect([noLearn.allowed, noLearn.recommendation, noLearn.failedCriteria]).toEqual([false, 'demote-to-graph-or-kit', ['lesson_used_in_next_action']]);

    const noBeyond = evaluateLoopAgentAdmission('sim-no-beyond', validAgentYaml('sim-no-beyond', { supervises: false }), p, []);
    expect([noBeyond.allowed, noBeyond.recommendation, noBeyond.failedCriteria]).toEqual([false, 'demote-to-graph-or-kit', ['beyond_kit_graph_evidence']]);

    // 4-index overlap: clone existing run-doctor job under a new id → rejected on four_index_overlap
    const repoIndex = collectRepoAdmissionIndex(REPO);
    const runDocYaml = readFileSync(join(REPO, 'graphs/loop-agents/run-doctor/agent.yaml'), 'utf8');
    const original = evaluateLoopAgentAdmission('run-doctor', runDocYaml, p, repoIndex);
    expect(original.allowed).toBe(true);
    expect(original.overlaps).toEqual([]);
    const dup = evaluateLoopAgentAdmission('run-doctor-clone', runDocYaml, p, repoIndex);
    expect(dup.allowed).toBe(false);
    expect(dup.failedCriteria).toContain('four_index_overlap');
    expect(dup.overlaps.some(o => o.unitId === 'run-doctor')).toBe(true);
  });

  test('reevaluates all 14 historical agents: 6 core retained admitted · 8 demote-recommended rejected', () => {
    const p = loadAdmissionPolicy();
    const candidates: HistoricalCandidateInput[] = [
      ...p.historicalCohort.retainedExpected.map(id => ({
        id,
        agentYaml: readFileSync(join(REPO, 'graphs/loop-agents', id, 'agent.yaml'), 'utf8'),
      })),
      ...p.historicalCohort.demoteExpected.map(id => {
        const real = join(REPO, 'graphs/loop-agents', id, 'agent.yaml');
        if (existsSync(real)) return { id, agentYaml: readFileSync(real, 'utf8') };
        // Already demoted to trigger graph: single-action detector without supervises/lesson loop.
        return { id, agentYaml: validAgentYaml(id, { actions: ['emit-card'], learn: false, supervises: false, subject: `demoted-${id}-detector` }) };
      }),
    ];
    const reeval = reevaluateHistoricalCohort(candidates, p, []);
    expect(reeval.total).toBe(14);
    expect(reeval.admitted).toEqual([...p.historicalCohort.retainedExpected].sort());
    expect(reeval.demoted).toEqual([...p.historicalCohort.demoteExpected].sort());
    expect(reeval.matchesExpectedCohort).toBe(true);
  });
});

describe('plugin add (`installPlugin`) admission gate integration & failure paths', () => {
  test('admits compliant loop-agent plugin and rejects non-compliant candidate with rollback', async () => {
    const work = tmp();
    const state = tmp();
    const goodPkg = makePluginPackage(work, 'sim-good-sup', validAgentYaml('sim-good-sup'));
    const badPkg = makePluginPackage(work, 'sim-bad-sup', validAgentYaml('sim-bad-sup', { actions: ['single-act'], supervises: false }));

    const installed = await installPlugin(goodPkg, { root: state, yes: true, cwd: work, admissionIndexUnits: [] });
    expect(installed.name).toBe('sim-good-sup');
    expect(listInstalledPlugins(state).map(p => p.name)).toEqual(['sim-good-sup']);
    const auditLines = readFileSync(admissionAuditPath(state), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { agentId: string; allowed: boolean; policySha256: string; candidateSha256: string });
    expect(auditLines[0]).toMatchObject({ agentId: 'sim-good-sup', allowed: true });
    expect(auditLines[0]!.policySha256.length).toBe(64);
    expect(auditLines[0]!.candidateSha256.length).toBe(64);

    let err: unknown = null;
    try { await installPlugin(badPkg, { root: state, yes: true, cwd: work, admissionIndexUnits: [] }); } catch (e) { err = e; }
    expect(String(err)).toContain('demote-to-graph-or-kit');
    expect(listInstalledPlugins(state).map(p => p.name)).toEqual(['sim-good-sup']);
    const db = openTriggerRegistry(state);
    try { expect(listTriggers(db).map(t => t.graphId)).toEqual(['sim-good-sup-agent']); } finally { db.close(); }
  });

  test('failure paths: unreadable policy · empty policy · audit write failure all refuse without installing', async () => {
    const work = tmp();
    const state = tmp();
    const pkg = makePluginPackage(work, 'sim-fault-sup', validAgentYaml('sim-fault-sup'));
    const emptyPol = join(work, 'empty.yaml');
    writeFileSync(emptyPol, '');

    await expect(installPlugin(pkg, { root: state, yes: true, cwd: work, admissionPolicyPath: join(work, 'missing.yaml') }))
      .rejects.toThrow('unreadable');
    await expect(installPlugin(pkg, { root: state, yes: true, cwd: work, admissionPolicyPath: emptyPol }))
      .rejects.toThrow('empty policy input');
    await expect(installPlugin(pkg, {
      root: state, yes: true, cwd: work, admissionIndexUnits: [],
      writeAdmissionAudit: () => { throw new Error('EIO: disk full'); },
    })).rejects.toThrow('audit write failed');

    expect(listInstalledPlugins(state)).toEqual([]);
  });

  test('edge: large input (40 indexed units + 20 candidate agents) evaluates deterministically', () => {
    const p = loadAdmissionPolicy();
    const existing = Array.from({ length: 40 }, (_, i) => indexUnitFromAgentDoc(`existing-${i}`, {
      card: { subject: `domain-${i}-watch`, actions: [`act-${i}-a`, `act-${i}-b`] },
      kpis: [{ name: `kpi_${i}` }],
    }));
    const verdicts = Array.from({ length: 20 }, (_, i) =>
      evaluateLoopAgentAdmission(`batch-cand-${i}`, validAgentYaml(`batch-cand-${i}`, { supervises: i % 2 === 0 }), p, existing),
    );
    expect(verdicts.filter(v => v.allowed).length).toBe(10);
    expect(verdicts.filter(v => !v.allowed).length).toBe(10);
  });
});
