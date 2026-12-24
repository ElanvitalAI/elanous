import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitLandFacts } from '../../../fed-state/kpi.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import { aggregateLandAttribution } from '../../../kit/land-attribution/index.js';
import { executeDirectLandGitFirst, type CmdResult } from '../../../land-guard/direct-land-git.js';
import type { SimWorldScenario } from '../types.js';

export function replayLandingAttribution(root: string, seed: number) {
  const repo = join(root, 'land-repo');
  mkdirSync(repo, { recursive: true });
  const git = (args: readonly string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Landing Fixture']);
  git(['config', 'user.email', 'landing@example.test']);

  const start = new Date('2026-12-02T07:00:00Z');
  const end = new Date('2026-12-02T08:00:00Z');
  const landedAt = '2026-12-02T07:30:00Z';
  // gitLandFacts reads the committer date as it comes from the landing service.
  const landCommit = (subject: string, body: string) => execFileSync('git', [
    '-C', repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '--no-verify', '-m', subject, '-m', body,
  ], { env: { ...process.env, GIT_AUTHOR_DATE: landedAt, GIT_COMMITTER_DATE: landedAt } });
  landCommit('initial history', '');
  const main = git(['rev-parse', 'HEAD']);
  const head = 'a'.repeat(40);
  const now = Date.parse(landedAt);
  const lease = join(root, 'lease.json');
  const host = 'localhost';
  writeFileSync(lease, JSON.stringify({ holder: host, generation: 1, acquiredAt: now / 1000, renewedAt: now / 1000, ttlSeconds: 60 }));
  const ok = (stdout = ''): CmdResult => ({ ok: true, status: 0, stdout, stderr: '' });
  const firstPr = 51_000 + seed * 10;
  const model = `fixture-${seed}`;
  const stateRoot = join(root, 'state');
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
  writeFileSync(join(stateRoot, 'land-graph', 'customer-names.txt'), 'PrivateCustomer\n');
  const commands: (readonly string[])[] = [];

  for (const fromTrain of [false, true]) {
    const pr = firstPr + Number(fromTrain);
    const outcome = executeDirectLandGitFirst({
      repo, pr, expectedHead: head, fromTrain, stateRoot, subject: `fixture (#${pr})`, body: 'Summary\n\nRuntime: eln',
      snapshotRow: {
        number: pr, headRefOid: head, files: [], createdAt: start.toISOString(),
        body: fromTrain ? `작성: HAND-${seed} (runtime=eln · model=${model} · run=fixture-run)`
          : `Seat: HAND-${seed}\nModel: ${model}\nRun: PrivateCustomer`,
      },
      hqDeps: {
        config: { hostName: host, standby: '' }, hostPath: join(root, 'host'), localPath: join(root, 'local.json'),
        store: fileLeaseStore(lease, () => now / 1000), now: () => now / 1000, log: () => {},
      },
      git: (_repo, args) => {
        switch (args[0]) {
          case 'ls-remote': return ok(`${head}\trefs/pull/${pr}/head`);
          case 'rev-parse': case 'merge-base': return ok(main);
          case 'fetch': case 'diff': case 'log': return ok();
          default: throw new Error(`Unexpected git read ${args.join(' ')}`);
        }
      },
      gh: (_repo, args) => {
        commands.push(args);
        if (args[0] !== 'pr' || args[1] !== 'merge' || args[5] !== head) throw new Error(`Unexpected merge ${args.join(' ')}`);
        landCommit(args[args.indexOf('--subject') + 1]!, args[args.indexOf('--body') + 1]!);
        return ok();
      },
    });
    if (!outcome.ok) throw new Error(outcome.reason);
  }
  landCommit(`legacy (#${firstPr + 2})`, 'Runtime: eln');
  landCommit('no pull request number', 'Runtime: eln');
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const facts = gitLandFacts(start, end, join(repo, '.git'));
  const summary = aggregateLandAttribution(facts);
  const configDir = join(root, 'config');
  mkdirSync(configDir, { recursive: true });
  const cliModule = join(import.meta.dir, '../../../fed-state/fed-cli.ts');
  const output = execFileSync(process.execPath, ['-e', `
    import { runFedKpiCli } from ${JSON.stringify(cliModule)};
    const results = [];
    for (const [at, gitDir] of ${JSON.stringify([[end.getTime(), join(repo, '.git')], [Date.parse('2026-12-02T12:00:00Z'), join(repo, '.git')], [end.getTime(), join(root, 'missing.git')]])}) {
      process.env.ELANOUS_FED_GIT_DIR = gitDir;
      const status = await runFedKpiCli({ window: '2h' }, { now: () => new Date(at), observeIdle: async () => null, print: text => results.push(text) });
      if (status !== 0) throw new Error('KPI CLI failed: ' + status);
    }
    process.stdout.write(JSON.stringify(results));
  `], {
    encoding: 'utf8',
    env: { ...process.env, ELANOUS_CONFIG_DIR: configDir, ELANOUS_STATE_DIR: configDir, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
  });
  const [table, emptyTable, unavailableTable] = JSON.parse(output) as [string, string, string];
  return { commands, facts, model, summary, table, emptyTable, unavailableTable };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-ATTRIBUTION-TRAILER',
  title: 'Direct and train squash writes reach the first-parent landing KPI with PR attribution and age',
  async run(ctx) {
    const result = replayLandingAttribution(ctx.universeRoot, ctx.seed);
    const { commands, facts, model, summary, table } = result;
    const expectedRows = ['| hand | direct | 1 | 30.0 min |', '| harness-ta | train | 1 | 30.0 min |', '| hand | Unmeasured | 2 | Unmeasured |', '| unidentified | Unmeasured | 1 | Unmeasured |'];
    const trailersComplete = commands.length === 2 && commands.every(args => {
      const body = args[args.indexOf('--body') + 1] ?? '';
      return body.includes(`Seat: HAND-${ctx.seed}`) && body.includes('Runtime: eln') && body.includes(`Model: ${model}`);
    });
    const legacy = facts.find(fact => !fact.seat);
    ctx.recorder.event('land-attribution-trailer', { summary, table, trailersComplete });
    if (!trailersComplete || summary.total !== 3 || legacy?.runtime !== 'eln'
      || legacy?.authorBucket !== 'hand' || !expectedRows.every(row => table.includes(row))) {
      return { ok: false, reason: 'landing attribution differs from expected fixtures', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
