// GOAL-ONE-50412-PROOF — Release notes drop "Run a recorded recipe." without requiring "again"
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageReleaseNotes } from '../../../cli/release-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const VERSION = '0.4.26';
const PREVIOUS = '0.4.25';
const TIME = '2026-12-23T00:00:00Z';
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_DATE: TIME,
  GIT_COMMITTER_DATE: TIME,
  LC_ALL: 'C',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
}

async function runCase(root: string, reply: string): Promise<string> {
  const repo = join(root, 'repo');
  const out = join(root, 'notes.md');
  const redactionsPath = join(root, 'redactions.tsv');
  mkdirSync(join(repo, 'release'), { recursive: true });
  writeFileSync(redactionsPath, 'Example Customer\tCustomer\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Release simulation');
  git(repo, 'config', 'user.email', 'simulation@example.invalid');
  const commit = (file: string, data: string, subject: string) => {
    writeFileSync(join(repo, file), data);
    git(repo, 'add', file);
    git(repo, 'commit', '-qm', subject);
  };
  commit(`release/${VERSION}-draft.md`, `# Elanous ${VERSION}\n\n## What you get\n<!-- pending -->\n\n## Fix\n`, 'Seed draft');
  const base = git(repo, 'rev-parse', 'HEAD');
  mkdirSync(join(root, 'release', PREVIOUS), { recursive: true });
  writeFileSync(join(root, 'release', PREVIOUS, 'release.json'), JSON.stringify({ version: PREVIOUS, publishedAt: TIME, sourceCommit: base }));
  commit('desktop.ts', '// Improve desktop reconnect\n', 'Improve desktop reconnect');
  const cutSha = git(repo, 'rev-parse', 'HEAD');
  await stageReleaseNotes(
    { version: VERSION, to: cutSha, out },
    { cwd: repo, root, ledgerRoot: root, redactionsPath, callLLM: async () => reply },
  );
  return readFileSync(out, 'utf8');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-50412-PROOF',
    title: 'Release notes drop Run a recorded recipe without again',
    async run(ctx) {
      const mixed = await runCase(join(ctx.universeRoot, 'mixed'), '- Run a recorded recipe.\n- The desktop reconnects after sleep.');
      const only = await runCase(join(ctx.universeRoot, 'only'), '- Run a recorded recipe.');
      const expectedMixed = `# Elanous ${VERSION}\n\n## What you get\n\n- The desktop reconnects after sleep.\n\n## Fix\n`;
      const expectedOnly = `# Elanous ${VERSION}\n\n## What you get\n\n- This release includes stability and usability improvements.\n\n## Fix\n`;
      ctx.recorder.event('release.not-yet-run-recipe', { mixedOk: mixed === expectedMixed, onlyOk: only === expectedOnly });
      if (mixed !== expectedMixed) {
        return simWorldFailure('mixed notes kept Run a recorded recipe.', `expected:\n${expectedMixed}\ngot:\n${mixed}`);
      }
      if (only !== expectedOnly) {
        return simWorldFailure('only notes did not fall back after dropping Run a recorded recipe.', `expected:\n${expectedOnly}\ngot:\n${only}`);
      }
      return { ok: true };
    },
  },
];
