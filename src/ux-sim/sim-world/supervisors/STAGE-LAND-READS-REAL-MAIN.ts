// STAGE-LAND-READS-REAL-MAIN: liveOutput reads the same main repo as fed-observe (fedGitDir + mainCommits), and returns null («못 잼») when the repo cannot be read.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landedLastHour } from '../../../fed-observe/kpi-definitions.js';
import type { StageTable } from '../../../kit/stage-capacity/index.js';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import { liveOutput } from '../../../kit/stage-capacity/output.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-LAND-READS-REAL-MAIN',
  title: 'Stage land reads real main commits via fedGitDir/mainCommits and reports unmeasured when unreadable',
  async run({ universeRoot: root, recorder }) {
    const now = Date.parse('2026-12-22T21:20:00Z');
    const at = (min: number) => new Date(now - min * 60_000).toISOString();

    // Train ledger has 0 landed rows in the last hour (hand landings are not in the train ledger).
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(
      join(root, 'land-graph/train.jsonl'),
      JSON.stringify({ at: at(24 * 60), event: 'train.compose' }) + '\n',
    );

    // Create a temporary work repo with 5 first-parent commits on main, then push to a bare repo with origin/main.
    const work = join(root, 'work-repo');
    const bare = join(root, 'installed-hq-repo.git');
    mkdirSync(work, { recursive: true });
    const git = (cwd: string, args: string[], env?: Record<string, string>) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000, env: { ...process.env, ...env } }).trim();

    git(work, ['init', '-b', 'main']);
    git(work, ['config', 'user.name', 'Sim']);
    git(work, ['config', 'user.email', 'sim@example.invalid']);
    for (let i = 1; i <= 5; i++) {
      const ts = at(60 - i * 10); // 50m, 40m, 30m, 20m, 10m before now
      writeFileSync(join(work, 'f.txt'), `commit ${i}\n`);
      git(work, ['add', 'f.txt']);
      git(work, ['commit', '-m', `Landed change ${i} (#${100 + i})`], {
        GIT_AUTHOR_DATE: ts,
        GIT_COMMITTER_DATE: ts,
      });
    }
    git(root, ['clone', '--bare', work, bare]);
    git(bare, ['update-ref', 'refs/remotes/origin/main', 'refs/heads/main']);

    // Non-git directory simulating an installed package with no git repository.
    const nonRepo = join(root, 'installed-pkg-no-git');
    mkdirSync(nonRepo, { recursive: true });

    const prevEnv = process.env.ELANOUS_FED_GIT_DIR;
    const readWithDir = (dir: string) => {
      process.env.ELANOUS_FED_GIT_DIR = dir;
      const tick = stageCapacityTick(root, now, 50, {
        idleWithWork: 0,
        pregateWaiting: 0,
        pregateRoom: 1,
        landsPerHour: 0,
        trainQueue: 0,
        output: liveOutput,
      });
      const written = JSON.parse(readFileSync(join(root, 'stage-capacity', 'latest.json'), 'utf8')) as StageTable;
      return {
        land: written.stages.find(s => s.id === 'land')?.value ?? null,
        fedLanded: landedLastHour(new Date(now)),
        tickLand: tick.stages.find(s => s.id === 'land')?.value ?? null,
      };
    };

    try {
      const readable = readWithDir(bare);
      const unreadable = readWithDir(nonRepo);
      const seen = { readable, unreadable };
      recorder.event('stage.land.real_main', seen);
      const want = {
        readable: { land: 5, fedLanded: 5, tickLand: 5 },
        unreadable: { land: null, fedLanded: null, tickLand: null },
      };
      return JSON.stringify(seen) === JSON.stringify(want)
        ? { ok: true }
        : { ok: false, diff: JSON.stringify({ seen, want }) };
    } finally {
      if (prevEnv === undefined) delete process.env.ELANOUS_FED_GIT_DIR;
      else process.env.ELANOUS_FED_GIT_DIR = prevEnv;
    }
  },
}];
