// SIM-WORLD supervisors · LOOP-LIST-BY-SUPERVISOR (0.4.2 P1).
// Drives the real SUP supervisor-tree renderer (`renderSupervisorLoopsScreen` + SQLite trigger registry + `accountability`)
// across 5 seeds × both engines:
//   1) 6 top supervisors (post-demotion 8 + KPI-OWNERS) owning 33 live graphs → first screen shows 6 collapsed supervisor
//      rows (KPI + status · NOT 33 flat rows) and unowned = 0; expanding reveals all 33 unique watchable child graphs.
//   2) Unowned live loop injected → red «주인 없음» row appears at index 0 (very top of list).
//   3) Read failure injected (corrupt SQLite DB) → first screen renders red «목록 읽기 실패» (never silent empty).
//   4) Empty registry injected → first screen renders empty state («감독 목록이 비어 있습니다»).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTriggerRegistry, registerTrigger, type TriggerDecl } from '../../../loops/trigger-registry.js';
import { renderSupervisorLoopsScreen } from '../../../loops/trigger-cli.js';
import { UNOWNED_GROUP_KEY } from '../../../els/supervisor-list.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const TOP_SIX = ['guardian', 'hand-steward', 'judge-butler', 'release-rocket', 'run-doctor', 'train-manager'] as const;

function writeFixtureRepo(root: string, seed: number): { allGraphs: string[] } {
  const agentsDir = join(root, 'graphs', 'loop-agents');
  const triggersDir = join(root, 'graphs', 'triggers');
  mkdirSync(agentsDir, { recursive: true });
  mkdirSync(triggersDir, { recursive: true });

  const bySup = new Map<string, string[]>(TOP_SIX.map(s => [s, []]));
  const allGraphs: string[] = [];
  for (let i = 0; i < 33; i++) {
    const sup = TOP_SIX[i % TOP_SIX.length]!;
    const gid = `sim-s${seed}-g${String(i + 1).padStart(2, '0')}`;
    bySup.get(sup)!.push(gid);
    allGraphs.push(gid);
    writeFileSync(
      join(triggersDir, `${gid}.yaml`),
      [
        `graph_id: ${gid}`,
        'version: 1',
        'supervisors:',
        `  - { ref: "loop:${sup}@1", role: primary }`,
        'loop:',
        '  owner: OP',
        '  trigger: { cron: "*/15 * * * *" }',
        `  goal: { kind: file-mtime, path: "${gid}.beat" }`,
        '  failure: { goal_deadline_min: 15, max_attempts: 1, backoff_sec: [30] }',
        '',
      ].join('\n'),
    );
  }

  for (const sup of TOP_SIX) {
    const dir = join(agentsDir, sup);
    mkdirSync(dir, { recursive: true });
    const graphs = bySup.get(sup)!;
    writeFileSync(
      join(dir, 'agent.yaml'),
      [
        'apiVersion: elanous/loop-agent@3',
        'identity:',
        `  id: ${sup}`,
        `  address: ${sup.toUpperCase()}`,
        'kpis:',
        `  - { name: ${sup.replace(/-/g, '_')}_kpi, at_least: 1 }`,
        'supervises:',
        ...graphs.map(g => `  - { graph: ${g}, kpis: [] }`),
        '',
      ].join('\n'),
    );
  }
  return { allGraphs };
}

const makeDecl = (graphId: string, supervisor?: string): TriggerDecl => ({
  graphId,
  file: `graphs/triggers/${graphId}.yaml`,
  owner: 'OP',
  ...(supervisor ? { supervisor } : {}),
  cron: '*/15 * * * *',
  goal: { kind: 'file-mtime', path: `${graphId}.beat` },
  goalDeadlineMin: 15,
  maxAttempts: 1,
  backoffSec: [30],
  cutoverAfter: 0,
  staleAfterMin: 60,
});

async function runTreeScene(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | null> {
  const work = mkdtempSync(join(tmpdir(), `sim-sup-list-s${seed}-`));
  try {
    const repo = join(work, 'repo');
    const { allGraphs } = writeFixtureRepo(repo, seed);

    // 1) 33 live graphs under 6 top supervisors → collapsed tree of 6 rows, KPI + status visible, unowned = 0
    const state33 = join(work, 'state-33');
    const db33 = openTriggerRegistry(state33);
    try {
      allGraphs.forEach((g, idx) => registerTrigger(db33, makeDecl(g, TOP_SIX[idx % TOP_SIX.length])));
    } finally {
      db33.close();
    }
    const first = await renderSupervisorLoopsScreen({
      root: repo,
      stateRoot: state33,
      expanded: new Set(),
      selected: 0,
      width: 120,
      height: 30,
      colour: true,
    });
    if (first.rows.length !== 6 || first.summary.supervisors !== 6 || first.summary.totalLoops !== 33 || first.summary.unowned !== 0) {
      return fail('collapsed-33', { seed, engine, rows: first.rows.length, summary: first.summary });
    }
    if (!first.rows.every(r => r.kind === 'supervisor' && r.label.includes('KPI') && r.label.includes('▸'))) {
      return fail('supervisor-kpi-collapsed', { seed, engine, labels: first.rows.map(r => r.label) });
    }

    const expanded = await renderSupervisorLoopsScreen({
      root: repo,
      stateRoot: state33,
      expanded: new Set(TOP_SIX),
      selected: 0,
      width: 120,
      height: 60,
      colour: true,
    });
    const watches = expanded.rows.flatMap(r => (r.watch ? [r.watch] : []));
    if (watches.length !== 33 || new Set(watches).size !== 33) {
      return fail('expanded-33', { seed, engine, watchCount: watches.length });
    }

    // 2) Inject an unowned loop → red «주인 없음» at index 0
    const dbUnowned = openTriggerRegistry(state33);
    try {
      registerTrigger(dbUnowned, makeDecl(`sim-s${seed}-orphan`));
    } finally {
      dbUnowned.close();
    }
    const withUnowned = await renderSupervisorLoopsScreen({
      root: repo,
      stateRoot: state33,
      expanded: new Set(),
      selected: 0,
      width: 120,
      height: 30,
      colour: true,
    });
    const unownedLine = withUnowned.text.split('\n')[3] ?? '';
    if (withUnowned.rows[0]?.key !== UNOWNED_GROUP_KEY || withUnowned.summary.unowned !== 1 || !unownedLine.includes('\u001b[31m') || !unownedLine.includes('주인 없음')) {
      return fail('unowned-top-red', { seed, engine, row0: withUnowned.rows[0], unownedLine });
    }

    // 3) Read failure injected (corrupt SQLite DB) → red failure on first screen
    const stateCorrupt = join(work, 'state-corrupt');
    mkdirSync(stateCorrupt, { recursive: true });
    writeFileSync(join(stateCorrupt, 'graph-trigger-registry.db'), 'corrupt-bytes');
    const readFail = await renderSupervisorLoopsScreen({
      root: repo,
      stateRoot: stateCorrupt,
      expanded: new Set(),
      selected: 0,
      width: 120,
      height: 30,
      colour: true,
    });
    if (!readFail.summary.readError || !readFail.text.includes('\u001b[31m') || !readFail.text.includes('목록 읽기 실패')) {
      return fail('read-failure', { seed, engine, summary: readFail.summary, text: readFail.text });
    }

    // 4) Empty registry injected → empty result on first screen
    const stateEmpty = join(work, 'state-empty');
    const dbEmpty = openTriggerRegistry(stateEmpty);
    dbEmpty.close();
    const emptyOut = await renderSupervisorLoopsScreen({
      root: repo,
      stateRoot: stateEmpty,
      expanded: new Set(),
      selected: 0,
      width: 120,
      height: 30,
      colour: false,
    });
    if (!emptyOut.summary.empty || emptyOut.rows.length !== 0 || !emptyOut.text.includes('감독 목록이 비어 있습니다')) {
      return fail('empty-list', { seed, engine, summary: emptyOut.summary, text: emptyOut.text });
    }

    ctx.recorder.event('supervisors:loop-list-by-supervisor', {
      seed,
      engine,
      collapsedSupervisors: first.rows.length,
      expandedWatches: watches.length,
      unownedTopRed: true,
      readFailObserved: readFail.summary.readError,
      emptyObserved: emptyOut.summary.empty,
    });
    return null;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-LOOP-LIST-TREE',
    title: 'LOOP-LIST-BY-SUPERVISOR: 33 live graphs collapse into 6 top supervisors (KPI + status · unowned 0) · unowned rises to top in red («주인 없음») · read failure and empty list clearly observed',
    async run(ctx) {
      for (const seed of [0, 1, 2, 3, 4].map(i => ctx.seed + i)) {
        const res = await runTreeScene(ctx, seed, ctx.engine);
        if (res) return res;
      }
      ctx.recorder.event('supervisors:loop-list-by-supervisor:scene', { scenario: ctx.scenarioId, engine: ctx.engine, seeds: 5 });
      return { ok: true };
    },
  },
];
