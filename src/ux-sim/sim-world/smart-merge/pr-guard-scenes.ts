import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultPrCreateGuard, type CmdRunner } from '../../../autopilot/pr-manager.js';
import { parseDiffHunks } from '../../../pr-tool/census.js';
import type { SimWorldScenario } from '../types.js';
import { GH_GOV_DEVICE, type GhGovDevice } from './gh-governor-scenes.js';

export const prGuardStaleBaseScene: SimWorldScenario = {
  id: 'PR-GUARD-HUNK-OVERLAP-STALE-BASE',
  title: 'Candidate files and hunks exclude changes already on main, while a shared two-line edit warns',
  devices: [GH_GOV_DEVICE],
  run: async (ctx) => {
    const device = ctx.device<GhGovDevice>(GH_GOV_DEVICE);
    const cwd = device.tmp();
    const git = (...args: string[]) => {
      // git-spawn-allow: SimKit fixture repository, with no network remote
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      return { ok: result.status === 0, out: result.stdout, err: result.stderr };
    };
    const setup = (...args: string[]) => {
      const result = git(...args);
      if (!result.ok) throw new Error(result.err);
      return result.out.trim();
    };
    const commit = (path: string, content: string, message: string) => {
      writeFileSync(join(cwd, path), content);
      setup('add', path);
      setup('-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.test', 'commit', '--no-gpg-sign', '-qm', message);
    };
    try {
      setup('init', '-q', '-b', 'main');
      commit('graph.ts', 'const first = 0;\nconst second = 0;\n', 'Base graph');
      const staleBase = setup('rev-parse', 'HEAD');
      commit('tsc-radius.ts', 'export const radius = 1;\n', 'Land TypeScript radius');
      setup('switch', '-qc', 'candidate');
      commit('graph.ts', 'const first = 1;\nconst second = 1;\n', 'Candidate edits two lines');
      setup('switch', '-qc', 'peer', 'main');
      commit('graph.ts', 'const first = 2;\nconst second = 2;\n', 'Peer edits the same two lines');
      const peerHead = setup('rev-parse', 'HEAD');
      setup('switch', '-q', 'main');
      commit('tsc-radius.ts', 'export const radius = 2;\n', 'Advance remote main independently');
      setup('update-ref', 'refs/remotes/origin/main', 'HEAD');
      setup('switch', '-q', 'candidate');
      setup('branch', '-f', 'main', staleBase);

      let files: string[] = [];
      let hunks: ReturnType<typeof parseDiffHunks> = [];
      const peer = {
        number: 2,
        head: { ref: 'peer', sha: peerHead },
        state: 'open',
        draft: false,
        title: 'Peer graph edit',
        updated_at: '2026-12-06T00:00:00Z',
        labels: [],
      };
      const run: CmdRunner = (cmd, args) => {
        if (cmd === 'git' && args[0] === '-C' && args[1] === cwd) {
          const result = git(...args.slice(2));
          if (result.ok && args[2] === 'diff') {
            if (args.includes('--name-only')) files = result.out.split('\0').filter(Boolean);
            if (args.includes('--unified=0')) hunks = parseDiffHunks(result.out);
          }
          return result;
        }
        if (cmd === 'gh' && args[0] === 'api' && args.some(arg => arg.includes('/pulls?'))) {
          return { ok: true, out: JSON.stringify([peer]) };
        }
        if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') {
          return { ok: true, out: JSON.stringify([{ number: 2, changedFiles: 1, files: [{ path: 'graph.ts' }] }]) };
        }
        return { ok: false, out: '', err: 'Unexpected command in PR guard scene' };
      };
      const verdict = defaultPrCreateGuard({ cwd, base: 'main', seat: null, body: '' }, run);
      const overlaps = [...verdict.reasons, ...verdict.warnings]
        .filter(reason => reason.code === 'hunk-overlap')
        .map(({ code, prs, files }) => ({ code, prs, files }));
      const observed = { files, hunks, overlaps };
      ctx.recorder.event('pr-guard:candidate-overlap', observed);
      const expected = {
        files: ['graph.ts'],
        hunks: [{ path: 'graph.ts', start: 1, end: 2 }],
        overlaps: [{ code: 'hunk-overlap', prs: [2], files: ['graph.ts'] }],
      };
      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, reason: 'Unexpected candidate scope or overlap', diff: JSON.stringify(observed) };
    } finally {
      device.disposeAll();
    }
  },
};
