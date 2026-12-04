import type { Command } from 'commander';

/**
 * CLI-LAZY-IMPORT — `eln git …` and `eln gh …` on their own registrar.
 * The light entry registers only these two for `git`/`gh`, so the gateway call a hand runs
 * dozens of times an hour (`eln git fetch` · `eln gh prs`) never loads src/index.ts.
 * Actions load their implementation with a dynamic import at run time.
 */
export function registerGitGhCommands(program: Command): void {
  program
    .command('git <args...>')
    .description('Run git through the git-fs gateway and append a pipe-visible exit status')
    .helpOption(false)
    .allowUnknownOption(true)
    .passThroughOptions()
    .action(async (args: string[]) => {
      try {
        const { registerStandaloneLogSink } = await import('../domains/standalone-log-sink.js');
        await registerStandaloneLogSink('git-cli');
      } catch { /* fail-open — observation wiring must not block git */ }
      const { runGitCli } = await import('../git-fs/git-cli.js');
      runGitCli(args);
    });

  program
    .command('gh <args...>')
    .description('Run gh with retry-safe reads and append a pipe-visible outcome')
    .helpOption(false)
    .allowUnknownOption(true)
    .passThroughOptions()
    .action(async (args: string[]) => {
      try {
        const { registerStandaloneLogSink } = await import('../domains/standalone-log-sink.js');
        await registerStandaloneLogSink('gh-cli');
      } catch { /* fail-open — observation wiring must not block gh */ }
      // GH-QUOTA-BURN-1204: `eln gh prs` · `eln gh pr <N>` = the shared open-PR snapshot (one GraphQL refresher per host) — the
      // internal PR-state cache every caller reads instead of its own `gh pr view` / REST listing.
      if (args[0] === 'prs' || (args[0] === 'pr' && /^\d+$/.test(args[1] ?? '') && args.length === 2)) {
        const [{ localGhAnswer }, { readAllOpenPrs }] = await Promise.all([import('../kit/gh-proxy/local-answer.js'), import('../kit/work-pull/open-pr-pages.js')]);
        const local = localGhAnswer(args, process.cwd(), { openPrs: (cwd, slug) => readAllOpenPrs({ cwd, args: slug ? ['--repo', slug] : [] }) as Array<{ number: number }> });
        if (local) { process.stdout.write(local.stdout); process.exitCode = local.status; return; }
        process.stderr.write('[gh] open-PR snapshot unavailable (not a GitHub checkout, or the snapshot could not refresh)\n');
        process.exitCode = 1; return;
      }
      const { runGhCli } = await import('../git-fs/gh-cli.js');
      runGhCli(args);
    });
}
