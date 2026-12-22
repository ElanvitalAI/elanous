// L2 scenes: synthetic main landings + harvest outcome rows enter the live fed CLI.
import { isDeepStrictEqual } from 'node:util';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { FleetLandingKpi, HarvestBatch } from '../../../fed-state/fleet-landing-kpi.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const NOW = '2026-12-20T12:00:00.000Z';
type Seed = { at: string; noEnvelope?: boolean; executionPath?: HarvestBatch['executionPath'];
  provenance?: { source: 'fleet' | 'hand-mission'; body: string };
  duplicate?: { executionPath: HarvestBatch['executionPath']; body: string } };
const fleet = { source: 'fleet', body: 'subagent' } as const;
const hand = { source: 'hand-mission', body: 'child-harness' } as const;
// Literal oracle: [fleet count, hand count, unattributed count, body counts].
type Counts = [number, number, number, Record<string, number>];
async function scene(ctx: SimWorldScenarioContext, seeds: Seed[], expected: [Counts, Counts]) {
  const repo = join(ctx.universeRoot, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (args: string[], at = NOW) => {
    const result = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
    });
    if (result.status !== 0) throw Error(result.stderr);
    return result.stdout.trim();
  };
  git(['init', '-b', 'main']);
  const batches: Record<string, HarvestBatch> = {};
  const dir = join(ctx.universeRoot, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  for (const [i, seed] of seeds.entries()) {
    const pr = i + 1;
    git(['-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', `Synthetic landing (#${pr})`], seed.at);
    if (!seed.noEnvelope) batches[String(pr)] = { at: seed.at, finishedAt: seed.at,
      executionPath: seed.executionPath ?? (seed.provenance?.source === 'hand-mission' ? 'mission' : 'capsule'), produced: { goal: `pr:${pr}` },
      ...(seed.provenance ? { outcomes: [{ goal: 'goal', class: 'pr', body: seed.provenance.body }] } : {}) };
    if (seed.duplicate) batches[`${pr}-duplicate`] = { at: seed.at, finishedAt: seed.at,
      executionPath: seed.duplicate.executionPath, produced: { goal: `pr:${pr}` },
      outcomes: [{ goal: 'goal', class: 'pr', body: seed.duplicate.body }] };
  }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches }));
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const oldGit = process.env.ELANOUS_FED_GIT_DIR, oldRoot = process.env.ELANOUS_STATE_DIR;
  const log = console.log;
  try {
    process.env.ELANOUS_FED_GIT_DIR = repo;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    const output: string[] = [];
    console.log = (...parts: unknown[]) => output.push(parts.join(' '));
    const deps = { now: () => new Date(NOW), observeIdle: async () => null };
    const code = await runFedKpiCli({ json: true }, deps);
    const k = JSON.parse(output.at(-1)!).fleetLandings as FleetLandingKpi | null;
    if (code !== 0 || !k) return { ok: false, diff: 'Live fed KPI omitted fleetLandings' } as const;
    for (const [i, row] of [k.hourly, k.daily].entries()) {
      const [f, h, u, bodies] = expected[i]!;
      const counts = [row.fleet.landed, row.handMission.landed, row.unattributed.landed,
        Object.fromEntries(Object.entries(row.byBody).map(([body, rate]) => [body, rate.landed]))];
      if (!isDeepStrictEqual(counts, [f, h, u, bodies])) return { ok: false, diff: `counts: ${JSON.stringify(counts)} expected ${JSON.stringify(expected[i])}` } as const;
      const hours = i === 0 ? 1 : 24;
      if (row.hours !== hours || row.end !== NOW || Date.parse(row.start) !== Date.parse(NOW) - hours * 3_600_000
        || row.fleet.perHour !== f / hours || row.handMission.perHour !== h / hours || row.unattributed.perHour !== u / hours
        || Object.entries(bodies).some(([body, count]) => row.byBody[body]?.perHour !== count / hours)) return { ok: false, diff: 'Window/rate mismatch' } as const;
    }
    await runFedKpiCli({}, deps);
    if (!output.at(-1)?.includes('Fleet vs hand-mission landings/h: 1h [') || !output.at(-1)?.includes('; 24h [')) return { ok: false, diff: 'Text comparison row missing' } as const;
    ctx.recorder.event('fed.kpi.fleet-landings', { ...k });
    return { ok: true } as const;
  } finally {
    console.log = log;
    if (oldGit === undefined) delete process.env.ELANOUS_FED_GIT_DIR; else process.env.ELANOUS_FED_GIT_DIR = oldGit;
    if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldRoot;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SUBAGENT-KPI-NATIVE-PATH', title: 'L2: native subagent path counts only with explicit body provenance',
    run: ctx => scene(ctx, [
      { at: '2026-12-20T10:00:00Z', executionPath: 'subagent', provenance: fleet },
      { at: '2026-12-20T11:00:00Z', executionPath: 'subagent', provenance: fleet },
      { at: '2026-12-20T11:01:00Z', executionPath: 'subagent' },
      { at: '2026-12-20T11:02:00Z', provenance: hand },
    ], [[1, 1, 1, { subagent: 1 }], [2, 1, 1, { subagent: 2 }]]) },
  { id: 'SUBAGENT-KPI-DUPLICATE-PROVENANCE', title: 'L2: equivalent fleet receipts coalesce; conflicting receipts stay unattributed',
    run: ctx => scene(ctx, [
      { at: '2026-12-20T11:00:00Z', executionPath: 'subagent', provenance: fleet,
        duplicate: { executionPath: 'capsule', body: 'subagent' } },
      { at: '2026-12-20T11:01:00Z', executionPath: 'subagent', provenance: fleet,
        duplicate: { executionPath: 'mission', body: 'child-harness' } },
      { at: '2026-12-20T11:02:00Z', provenance: hand,
        duplicate: { executionPath: 'subagent', body: 'subagent' } },
    ], [[1, 0, 2, { subagent: 1 }], [1, 0, 2, { subagent: 1 }]]) },
  { id: 'GOAL-SUBAGENT-KPI-FLEET-VS-MISSION-LANDING-PROOF', title: 'Fleet bodies versus hand missions through fed kpi',
    run: ctx => scene(ctx, [
      { at: '2026-12-20T10:00:00Z', provenance: fleet },
      { at: '2026-12-20T11:10:00Z', provenance: fleet },
      { at: '2026-12-20T11:20:00Z', provenance: { source: 'fleet', body: 'child-harness' } },
      { at: '2026-12-20T11:30:00Z', provenance: hand },
    ], [[2, 1, 0, { subagent: 1, 'child-harness': 1 }], [3, 1, 0, { subagent: 2, 'child-harness': 1 }]]) },
  { id: 'SUBAGENT-KPI-MISSING-PROVENANCE', title: 'L2: legacy PR outcome stays unattributed, never hand mission',
    run: ctx => scene(ctx, [
      { at: '2026-12-20T11:00:00Z', provenance: fleet },
      { at: '2026-12-20T11:01:00Z' },
      { at: '2026-12-20T11:02:00Z', noEnvelope: true },
    ], [[1, 0, 2, { subagent: 1 }], [1, 0, 2, { subagent: 1 }]]) },
  { id: 'SUBAGENT-KPI-WINDOW-BOUNDARY', title: 'L2: UTC start included and end excluded for hourly and daily windows',
    run: ctx => scene(ctx, [
      { at: '2026-12-19T11:59:59Z', provenance: hand },
      { at: '2026-12-19T12:00:00Z', provenance: fleet },
      { at: '2026-12-20T10:59:59Z', provenance: hand },
      { at: '2026-12-20T11:00:00Z', provenance: fleet },
      { at: '2026-12-20T11:59:59Z', provenance: hand },
      { at: '2026-12-20T12:00:00Z', provenance: fleet },
    ], [[1, 1, 0, { subagent: 1 }], [2, 2, 0, { subagent: 2 }]]) },
];
