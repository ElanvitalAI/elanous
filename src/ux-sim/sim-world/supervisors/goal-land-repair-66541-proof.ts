// GOAL-LAND-REPAIR-66541-PROOF — run the generated cut commands against a local fixture.
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { releaseSteps, rehearsalSteps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66541-PROOF',
  title: 'Cut and rehearsal create the named worktrees in a disposable repository',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repository-alpha');
    const folder = join(root, 'folder-beta');
    const bin = join(root, 'fake-bin');
    mkdirSync(repo, { recursive: true });
    mkdirSync(bin, { recursive: true });
    // Only external pre-cut tooling is faked; git and the complete generated shell command are real.
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, 'bun'), 0o755);
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' });
    git('init', '-qb', 'main');
    git('config', 'user.name', 'Simulation');
    git('config', 'user.email', 'sim@example.invalid');
    for (const file of ['package.json', 'server.json', 'integrations/acp-registry/elanous/agent.json']) {
      mkdirSync(join(repo, file, '..'), { recursive: true });
      writeFileSync(join(repo, file), '{"version":"0.5.2-dev.0"}\n');
    }
    git('add', '.');
    git('commit', '-qm', 'fixture');
    git('remote', 'add', 'origin', repo);
    const clock = { rehearsalAt: '2027-01-01T00:00:00Z', cutAt: '2027-01-01T01:00:00Z', publishAt: '2027-01-01T02:00:00Z' };
    const files = { notesFile: join(root, 'notes.md'), prepDir: join(root, 'state', 'prepared') };
    const opts = { repo, worktree: folder, railHqHost: null, pregateHosts: [], seatState: root };
    for (const [kind, steps, expected] of [
      ['cut', releaseSteps('0.5.2', clock, files, opts), folder],
      ['rehearsal', rehearsalSteps('0.5.2', clock, files, opts), join(repo, '.claude', 'wt', 'release-0.5.2-rehearsal')],
    ] as const) {
      const command = steps.find(step => step.id === 'cut')?.cmd;
      if (!command) return simWorldFailure(`${kind}: missing cut command`, 'missing command');
      const result = spawnSync('sh', ['-c', command], { cwd: root, env, encoding: 'utf8' });
      const manifest = join(expected, 'package.json');
      const ok = result.status === 0 && existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).version === '0.5.2';
      ctx.recorder.event('cut-command', { kind, status: result.status, ok });
      if (!ok) return simWorldFailure(`${kind}: named worktree not created`, `${result.stdout}\n${result.stderr}`);
    }
    return { ok: true };
  },
}];
