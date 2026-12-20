import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRailInstallDevice } from '../../../kit/stage-ledger/rail-world-install.js';
import type { SimWorldScenario } from '../types.js';
export async function replay(parent: string) {
  const repo = mkdtempSync(join(parent, 'rail-race-'));
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    git('init'); git('commit', '--allow-empty', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    git('commit', '--allow-empty', '-m', 'advance');
    const next = git('rev-parse', 'HEAD');
    async function install(target: string, installed: string) {
      const device = createRailInstallDevice('local', repo, { origin: async () => repo, run: async (_host, argv) => {
        if (argv[0] === 'git' && argv.includes('rev-parse')) return argv.at(-1) === 'HEAD' ? target : '.git';
        if (argv[0] === 'git' && argv.includes('merge-base')) { git('merge-base', '--is-ancestor', ...argv.slice(-2)); return ''; }
        if (argv[0] === 'eln') return `1.0 ${installed}`;
        return '';
      } });
      return device({ host: 'local', sha: target, env: {} });
    }
    return { descendant: (await install(base, next)).ok, older: (await install(next, base)).ok, empty: (await install(base, '')).ok, exact: (await install(base, base)).ok }; 
  } finally { rmSync(repo, { recursive: true, force: true }); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RAIL-EXPECTED-SHA-RACE-PROOF', title: 'Rail accepts a concurrent descendant install',
  async run(ctx) {
    const r = await replay(ctx.universeRoot);
    ctx.recorder.event('rail.expected-sha', r);
    return r.descendant && r.exact && !r.older && !r.empty ? { ok: true } : { ok: false, reason: 'rail ancestry verdict', diff: JSON.stringify(r) };
  },
}];
