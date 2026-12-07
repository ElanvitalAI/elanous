import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { appendLedger, type LandDeps } from '../../../land-graph/land-graph.js';
import { fileMemory, loadCards, STEWARD_ID, STEWARD_SEAT, STEWARD_SUPERVISOR, stewardHome } from '../../../land-steward/memory.js';
import { writeLandStewardTickFile } from '../../../loop-agent/v3/kind-runners.js';
import { landGraphAgentTick } from '../../../loop-agent/v3/land-graph-kind.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KPI-COUNT-DEFINITIONS-S2',
  title: 'Count steward land KPIs from first-parent Git history',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const repo = join(stateRoot, 'landing-history.git');
    execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', repo]);
    const git = (args: string[], date?: string) => execFileSync('git', ['--git-dir', repo, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Sim Fixture', GIT_COMMITTER_NAME: 'Sim Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
        GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
      },
    }).trim();
    const tree = git(['hash-object', '-w', '-t', 'tree', '/dev/null']);
    // Local wall time matches the product's midnight boundary in every host timezone.
    const local = (time: string) => new Date(time).toISOString();
    let parent: string | undefined;
    for (const [time, subject] of [
      ['2026-12-07T23:00:00', 'Outside the hour (#100)'],
      ['2026-12-07T23:50:00', 'Before midnight (#101)'],
      ['2026-12-08T00:00:00', 'At midnight (#102)'],
      ['2026-12-08T00:01:00', 'Manual landing without a ledger row (#103)'],
      ['2026-12-08T00:02:00', 'Repeated subject PR (#103)'],
      ['2026-12-08T00:03:00', 'After midnight (#104)'],
      ['2026-12-08T00:04:00', 'Maintenance without a PR'],
    ] as const) {
      parent = git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', subject], local(time));
    }
    git(['update-ref', 'refs/remotes/origin/main', parent!]);
    for (const [pr, time] of [[101, '2026-12-07T23:50:00'], [102, '2026-12-08T00:00:00']] as const) {
      appendLedger(stateRoot, { pr, at: local(time), head: String(pr), event: 'landed', mode: 'live' });
    }
    const now = () => new Date('2026-12-08T00:05:00');
    const deps: LandDeps = {
      stateRoot, now, mode: 'live', dry: true, slots: 1,
      listPrs: async () => [], prNow: async () => null, receipt: () => null, olderReceiptHead: () => null,
      focused: () => 'unreadable', security: () => [], land: async () => { throw new Error('Unexpected land'); },
      post: () => {}, record: () => {},
    };
    const previous = process.env.ELANOUS_FED_GIT_DIR;
    process.env.ELANOUS_FED_GIT_DIR = repo;
    const tick = async () => {
      const report = await landGraphAgentTick(deps, {
        memory: fileMemory(stateRoot), channel: () => {}, policy: null, router: null,
      }, loadCards(), { id: STEWARD_ID, address: STEWARD_SEAT, l0Fallback: STEWARD_SUPERVISOR });
      return writeLandStewardTickFile(stewardHome(stateRoot), report, now().toISOString());
    };
    const status = () => {
      const result = spawnElanousSync(['land', 'steward', 'status'], { encoding: 'utf8', stateDir: stateRoot });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(`Steward status failed: ${result.stderr}`);
      return String(result.stdout);
    };
    try {
      const report = await tick();
      const known = status();
      git(['update-ref', '-d', 'refs/remotes/origin/main']);
      const failed = await tick();
      const unknown = status();
      ctx.recorder.event('steward.status', { known, unknown });
      if (report.kpi?.landsLastHour !== 4 || report.kpi.landsToday !== 3
        || !known.includes('lands/h 4 (git first-parent) (today 3)')) {
        return { ok: false, diff: known, reason: 'Expected four distinct hourly lands and three since local midnight' };
      }
      if (failed.kpi?.landsLastHour !== null || failed.kpi.landsToday !== null
        || !unknown.includes('lands/h ? (ledger 2)')) {
        return { ok: false, diff: unknown, reason: 'Expected unknown Git count with two ledger lands' };
      }
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_FED_GIT_DIR;
      else process.env.ELANOUS_FED_GIT_DIR = previous;
    }
  },
}];
