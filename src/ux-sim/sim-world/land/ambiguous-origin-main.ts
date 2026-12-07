import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const CELL = 'MSB1-AMBIGUOUS-ORIGIN-MAIN';

interface PregateReceipt {
  head: string;
  base: string;
  files: string[];
  failure: string | null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Pregate measures against remote main when a stale local branch shadows it',
  async run(ctx) {
    const repo = mkdtempSync(join(ctx.universeRoot, 'ambiguous-origin-main-'));
    const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const git = (...args: string[]) => run('git', args);
    const commit = (name: string) => {
      writeFileSync(join(repo, name), name + '\n');
      git('add', name);
      git('commit', '-qm', name);
      return git('rev-parse', 'HEAD');
    };

    try {
      git('init', '-qb', 'main');
      git('config', 'user.name', 'SimKit');
      git('config', 'user.email', 'simkit@example.invalid');
      const stale = commit('initial.md');
      git('update-ref', 'refs/heads/origin/main', stale);
      const remote = commit('already-landed.md');
      git('update-ref', 'refs/remotes/origin/main', remote);
      const head = commit('pr-only.md');

      const shortRef = git('rev-parse', 'origin/main');
      ctx.recorder.event('git.ref-collision', { cell: CELL, stale, remote, shortRef });
      const output = run(process.execPath, ['-e', buildPregateLightScript()]);
      const payload = output.match(/__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u)?.[1];
      if (!payload) return { ok: false, reason: 'Pregate receipt was missing', diff: output };
      const receipt = JSON.parse(payload) as PregateReceipt;
      ctx.recorder.event('git.pregate-base', { cell: CELL, ...receipt });
      if (shortRef !== stale || receipt.head !== head || receipt.base !== remote || receipt.failure !== null ||
        receipt.files.length !== 1 || receipt.files[0] !== 'pr-only.md') {
        return { ok: false, reason: 'Pregate did not isolate the PR change from landed work', diff: JSON.stringify(receipt) };
      }
      return { ok: true };
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  },
}];
