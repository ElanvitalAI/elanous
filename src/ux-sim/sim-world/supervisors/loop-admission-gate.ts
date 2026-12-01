// SIM-WORLD supervisors · LOOP-AGENT-ADMISSION-GATE (0.4.2 P0).
// Drives the real admission gate + `installPlugin` (`plugin add`) across 5 criteria, 14 historical agents (6 retained / 8 demoted),
// 3 failure paths (policy read fail · empty policy · write fail), and large-input edge across seeds 1-5 and both engines.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compilePluginYaml } from '../../../plugins/core/plugin-yaml.js';
import {
  collectRepoAdmissionIndex, evaluateLoopAgentAdmission, indexUnitFromAgentDoc, loadAdmissionPolicy,
  reevaluateHistoricalCohort, type HistoricalCandidateInput,
} from '../../../plugins/install/loop-agent-admission.js';
import { installPlugin, listInstalledPlugins } from '../../../plugins/install/plugin-install.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function buildCandidateYaml(id: string, opts: {
  readonly kpis?: boolean;
  readonly actions?: readonly string[];
  readonly learn?: boolean;
  readonly supervises?: boolean;
  readonly subject?: string;
} = {}): string {
  const kpis = opts.kpis ?? true;
  const actions = opts.actions ?? ['adjust-route', 'rebalance-lane'];
  const learn = opts.learn ?? true;
  const supervises = opts.supervises ?? true;
  const subject = opts.subject ?? `sim-domain-${id}`;
  return [
    'apiVersion: elanous/loop-agent@3',
    'manifest:',
    `  name: ${id}`,
    '  version: 1.0.0',
    `  description: "sim supervisor for ${subject}"`,
    '  provides:',
    `    agent: ${id}`,
    `    kpis: ${kpis ? `[${id.replace(/-/g, '_')}_kpi]` : '[]'}`,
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
    'goal: "keep domain KPI healthy"',
    'policies:',
    '  knowhow_promote_min: 1',
    `kpis:${kpis ? `\n  - { name: ${id.replace(/-/g, '_')}_kpi, at_least: 0.9 }` : ' []'}`,
    ...(supervises ? ['supervises:', `  - { graph: ${id}-family, kpis: [${id.replace(/-/g, '_')}_kpi] }`] : []),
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
      `  - { id: ${a}, channel: self, target: self${kpis ? `, serves: [${id.replace(/-/g, '_')}_kpi]` : ''}${learn && idx === 1 ? `, fallback: ${actions[0]}` : ''} }`,
    ),
    ...(learn ? ['memory:', '  knowhow: knowhow.md'] : []),
    '',
  ].join('\n');
}

function makePluginDir(root: string, id: string, yamlText: string): string {
  const pkg = join(root, 'plugins', id);
  const agentDir = join(root, 'graphs', 'loop-agents', id);
  const trigDir = join(root, 'graphs', 'triggers');
  mkdirSync(pkg, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(trigDir, { recursive: true });
  writeFileSync(join(agentDir, 'agent.yaml'), yamlText);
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
  writeFileSync(join(pkg, 'plugin.yaml'), [
    'apiVersion: elanous.dev/plugin/v2',
    `loopAgent: ../../graphs/loop-agents/${id}/agent.yaml`,
    'trust: builtin',
    'capabilities: [proc:elanous]',
    '',
  ].join('\n'));
  writeFileSync(join(pkg, 'plugin.json'), compilePluginYaml(pkg));
  return pkg;
}

async function runAdmissionGateScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const work = mkdtempSync(join(tmpdir(), 'sim-adm-gate-'));
  try {
    const policy = loadAdmissionPolicy();
    const state = join(work, 'state');
    const okId = `sim-pass-s${ctx.seed}`;
    const badId = `sim-fail-s${ctx.seed}`;
    const okPkg = makePluginDir(work, okId, buildCandidateYaml(okId));
    const badPkg = makePluginDir(work, badId, buildCandidateYaml(badId, { actions: ['one-only'], learn: false, supervises: false }));

    // 1) Compliant candidate admitted via real installPlugin; non-compliant rejected with graph/kit recommendation.
    const admitted = await installPlugin(okPkg, { root: state, yes: true, cwd: work, admissionIndexUnits: [] });
    let badErr = '';
    try { await installPlugin(badPkg, { root: state, yes: true, cwd: work, admissionIndexUnits: [] }); } catch (e) { badErr = String(e); }

    // 2) Overlap rejection against real 4-index repo snapshot.
    const repoIndex = collectRepoAdmissionIndex(REPO);
    const runDocText = readFileSync(join(REPO, 'graphs/loop-agents/run-doctor/agent.yaml'), 'utf8');
    const overlapVerdict = evaluateLoopAgentAdmission(`dup-doc-s${ctx.seed}`, runDocText, policy, repoIndex);

    // 3) Historical 14-agent cohort re-evaluation (6 retained + 8 demote-recommended).
    const cohort: HistoricalCandidateInput[] = [
      ...policy.historicalCohort.retainedExpected.map(id => ({
        id, agentYaml: readFileSync(join(REPO, 'graphs/loop-agents', id, 'agent.yaml'), 'utf8'),
      })),
      ...policy.historicalCohort.demoteExpected.map(id => {
        const p = join(REPO, 'graphs/loop-agents', id, 'agent.yaml');
        return { id, agentYaml: existsSync(p) ? readFileSync(p, 'utf8') : buildCandidateYaml(id, { actions: ['emit-card'], learn: false, supervises: false, subject: `demoted-${id}` }) };
      }),
    ];
    const reeval = reevaluateHistoricalCohort(cohort, policy, []);

    // 4) Three required failure paths: unreadable policy · empty policy · write fail.
    const faultState = join(work, 'fault-state');
    const emptyPolicyFile = join(work, 'empty-policy.yaml');
    writeFileSync(emptyPolicyFile, '');
    const faultPkg = makePluginDir(work, `sim-fault-s${ctx.seed}`, buildCandidateYaml(`sim-fault-s${ctx.seed}`));
    let readErr = ''; let emptyErr = ''; let writeErr = '';
    try { await installPlugin(faultPkg, { root: faultState, yes: true, cwd: work, admissionPolicyPath: join(work, 'missing.yaml') }); } catch (e) { readErr = String(e); }
    try { await installPlugin(faultPkg, { root: faultState, yes: true, cwd: work, admissionPolicyPath: emptyPolicyFile }); } catch (e) { emptyErr = String(e); }
    try {
      await installPlugin(faultPkg, {
        root: faultState, yes: true, cwd: work, admissionIndexUnits: [],
        writeAdmissionAudit: () => { throw new Error('EIO: simulated write failure'); },
      });
    } catch (e) { writeErr = String(e); }
    const faultInstalled = listInstalledPlugins(faultState).length;

    // 5) Large-input edge (30 existing indexed units + 16 candidates).
    const bigIndex = Array.from({ length: 30 }, (_, i) => indexUnitFromAgentDoc(`big-${i}`, {
      card: { subject: `big-watch-${i}`, actions: [`a-${i}`, `b-${i}`] },
      kpis: [{ name: `big_kpi_${i}` }],
    }));
    const bigVerdicts = Array.from({ length: 16 }, (_, i) =>
      evaluateLoopAgentAdmission(`big-cand-s${ctx.seed}-${i}`, buildCandidateYaml(`big-cand-s${ctx.seed}-${i}`, { kpis: i % 2 === 0 }), policy, bigIndex),
    );
    const bigAllowed = bigVerdicts.filter(v => v.allowed).length;

    ctx.recorder.event('supervisors:loop-agent-admission-gate', {
      seed: ctx.seed,
      admittedOk: admitted.name === okId,
      badRejected: badErr.includes('demote-to-graph-or-kit'),
      overlapRejected: !overlapVerdict.allowed && overlapVerdict.failedCriteria.includes('four_index_overlap'),
      historicalTotal: reeval.total,
      historicalRetained: reeval.admitted.length,
      historicalDemoted: reeval.demoted.length,
      historicalMatched: reeval.matchesExpectedCohort,
      faultReadRejected: readErr.includes('unreadable'),
      faultEmptyRejected: emptyErr.includes('empty policy input'),
      faultWriteRejected: writeErr.includes('audit write failed'),
      faultInstalled,
      bigAllowed,
    });

    if (admitted.name !== okId || listInstalledPlugins(state).map(p => p.name).join(',') !== okId) return fail('admit-or-rollback', listInstalledPlugins(state));
    if (!badErr.includes('demote-to-graph-or-kit')) return fail('bad-not-rejected', badErr);
    if (overlapVerdict.allowed || !overlapVerdict.failedCriteria.includes('four_index_overlap')) return fail('overlap-not-caught', overlapVerdict);
    if (!reeval.matchesExpectedCohort || reeval.total !== 14) return fail('historical-14', reeval);
    if (!readErr.includes('unreadable') || !emptyErr.includes('empty policy input') || !writeErr.includes('audit write failed') || faultInstalled !== 0) {
      return fail('fault-paths', { readErr, emptyErr, writeErr, faultInstalled });
    }
    if (bigAllowed !== 8) return fail('large-input', { bigAllowed });
    return { ok: true };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-LOOP-ADMISSION-GATE',
    title: '5-criterion YAML admission gate on plugin add: compliant admitted · non-compliant & 4-index overlap rejected with graph/kit recommendation · 14 historical (6 retained / 8 demoted) · read/empty/write fail closed · large input',
    run: runAdmissionGateScene,
  },
];
