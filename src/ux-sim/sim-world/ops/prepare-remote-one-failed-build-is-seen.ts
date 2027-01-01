import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatPrepareRemoteResult, prepareRemote, type Exec } from '../../../../scripts/release-loop/prepare-remote.js';
import { createRun, loadRun, runDir, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREPARE-REMOTE-ONE-FAILED-BUILD-IS-SEEN',
  title: 'A recovered build names its failed host and log on the release step',
  async run(ctx) {
    for (const first of ['build', 'unreachable', 'stale'] as const) {
      const root = join(ctx.universeRoot, first); mkdirSync(root, { recursive: true });
      const out = join(root, 'prep');
      const exec: Exec = (cmd, args, input) => {
        if (cmd === 'ssh') {
          if (input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
          if (args[4] === 'first') {
            if (first === 'unreachable') return { status: 255, stdout: '', stderr: 'offline' };
            if (first === 'stale') return { status: 3, stdout: 'PREPARE_REMOTE_MIRROR_STALE', stderr: '' };
            return { status: 17, stdout: 'PREPARE_REMOTE_DIR=/remote/first', stderr: 'PREPARE_REMOTE_BUILD_STARTED=1\n' };
          }
          return { status: 0, stdout: 'PREPARE_REMOTE_DIR=/remote/second\nPREPARE_REMOTE_OK=/remote/second/prep', stderr: '' };
        }
        if (cmd === 'rsync') {
          const dest = args.at(-1)!;
          if (args.at(-2)!.endsWith('/full.log')) writeFileSync(dest, 'error: synthetic build failure\n');
          else { mkdirSync(dest, { recursive: true }); writeFileSync(join(dest, 'release.json'), '{}'); }
          return { status: 0, stdout: '', stderr: '' };
        }
        throw new Error(`unexpected ${cmd}`);
      };
      const result = prepareRemote({ version: '0.4.18', sha: 'a'.repeat(40), out, hosts: ['first', 'second'], mirror: '/mirror', exec, log: () => {} });
      const failed = result.failedBuilds;
      const file = /log=(.+)$/u.exec(failed?.[0]?.detail ?? '')?.[1];
      if (!result.ok || result.host !== 'second' || (first === 'build'
        ? failed?.length !== 1 || failed[0]?.host !== 'first' || !file || !existsSync(file) || !readFileSync(file, 'utf8').includes('synthetic build failure')
        : !!failed?.length)) return simWorldFailure('prepare result', JSON.stringify(result));

      const now = new Date('2026-11-25T20:00:00Z');
      const clock = { rehearsalAt: '2026-11-25T13:00:00Z', cutAt: '2026-11-25T19:00:00Z', publishAt: '2026-11-25T21:00:00Z' };
      const options = { railHqHost: null, pregateHosts: ['first'] };
      const state = createRun(root, { version: '0.4.18', quick: true, clock }, now, options);
      for (const [id, step] of Object.entries(state.steps)) step.status = id === 'prepare' ? 'running' : 'done';
      saveRun(root, state);
      const logs = join(runDir(root, '0.4.18'), 'logs'); mkdirSync(logs, { recursive: true });
      writeFileSync(join(logs, 'prepare.rc'), '0');
      writeFileSync(join(logs, 'prepare.log'), formatPrepareRemoteResult(result));
      const deps = { now: () => now, stateRoot: root, mode: () => 'live', detect: async () => null,
        start: () => 1, alive: () => false, post: () => 'msg', planOptions: options } as unknown as ExecDeps;
      await tickRelease('0.4.18', deps);
      const step = loadRun(root, '0.4.18')!.steps.prepare!;
      const warnings = step.warnings?.join('\n') ?? '';
      if (step.status !== 'done' || (first === 'build' ? !warnings.includes('second') || !warnings.includes('first') || !warnings.includes(file!) : warnings.includes('failed build'))) {
        return simWorldFailure('release step', JSON.stringify(step));
      }
      ctx.recorder.event('release.prepare', { first, result, warnings });
    }
    return { ok: true };
  },
}];
