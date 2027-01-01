// CAUSE-ELSEWHERE-441103D23A — corefix-48238 allows build failures to retry and recover across hosts
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareRemote, type Exec } from '../../../../scripts/release-loop/prepare-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-441103D23A',
    title: 'corefix-48238 allows build failures to retry and recover across hosts',
    async run(ctx) {
      // C1: corefix-48238.test.ts passes against main's retry-and-recovery behavior
      const testRun = spawnSync('bun', ['test', 'src/ux-sim/sim-world/ops/corefix-48238.test.ts'], {
        encoding: 'utf8',
      });
      const c1 = testRun.status === 0;

      // E1: repeated pre-build install errors still stop before a third host
      const e1Root = join(ctx.universeRoot, 'e1-repeated-install');
      mkdirSync(e1Root, { recursive: true });
      const e1Exec: Exec = (cmd, args, input) => {
        if (cmd === 'ssh' && input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
        if (cmd === 'ssh' && input) {
          const r = spawnSync('bash', ['-s'], {
            cwd: e1Root,
            encoding: 'utf8',
            env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', HOME: e1Root, TMPDIR: e1Root },
            input: `git() { if [ "$3 $4" = "worktree add" ]; then mkdir -p "$D/src"; echo 1.0 > "$D/src/.bun-version"; fi; }\nbun() { if [ "$1" = --version ]; then echo 1.0; return 0; fi; echo 'error: install failed' >&2; return 17; }\n${input}`,
          });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        }
        if (cmd === 'rsync') {
          copyFileSync(args.at(-2)!.split(':').slice(1).join(':'), args.at(-1)!);
          return { status: 0, stdout: '', stderr: '' };
        }
        throw new Error(`unexpected ${cmd}`);
      };
      const e1Res = prepareRemote({
        version: '0.4.34',
        sha,
        out: join(e1Root, 'out'),
        hosts: ['h1', 'h2', 'h3'],
        mirror: e1Root,
        exec: e1Exec,
        log: () => {},
      });
      const e1 = e1Res.ok === false
        && JSON.stringify(e1Res.attempts.map(a => a.host)) === JSON.stringify(['h1', 'h2'])
        && JSON.stringify(e1Res.attempts.map(a => a.outcome)) === JSON.stringify(['prepare-failed', 'prepare-failed']);

      // U1: build failure on first host retries and recovers on second host while retaining first host log
      const u1Root = join(ctx.universeRoot, 'u1-build-retry');
      mkdirSync(u1Root, { recursive: true });
      const u1Exec: Exec = (cmd, args, input) => {
        if (cmd === 'ssh' && input) {
          const host = args[4]!;
          const r = spawnSync('bash', ['-s'], {
            cwd: u1Root,
            encoding: 'utf8',
            env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', HOME: u1Root, TMPDIR: u1Root, HOST_ID: host },
            input: `git() { if [ "$3 $4" = "worktree add" ]; then mkdir -p "$D/src"; echo 1.0 > "$D/src/.bun-version"; fi; }\nbun() {\n  if [ "$1" = --version ]; then echo 1.0; return 0; fi\n  if [ "$1" = install ]; then echo install-ok; return 0; fi\n  if [ "$HOST_ID" = h1 ]; then echo build-failed >&2; return 17; fi\n  mkdir -p "$D/prep"; echo '{}' > "$D/prep/release.json"\n}\n${input}`,
          });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        }
        if (cmd === 'rsync') {
          const source = args.at(-2)!.split(':').slice(1).join(':');
          const target = args.at(-1)!;
          if (source.endsWith('/full.log') && existsSync(source)) copyFileSync(source, target);
          else { mkdirSync(target, { recursive: true }); writeFileSync(join(target, 'release.json'), JSON.stringify({ sourceCommit: sha })); }
          return { status: 0, stdout: '', stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      };
      const u1Res = prepareRemote({
        version: '0.4.34',
        sha,
        out: join(u1Root, 'out'),
        hosts: ['h1', 'h2'],
        mirror: u1Root,
        exec: u1Exec,
        log: () => {},
      });
      const u1FirstLogPath = /log=(\S+)/u.exec(u1Res.attempts[0]?.detail ?? '')?.[1];
      const u1FirstLog = u1FirstLogPath && existsSync(u1FirstLogPath) ? readFileSync(u1FirstLogPath, 'utf8') : '';
      const u1 = u1Res.ok === true
        && u1Res.host === 'h2'
        && JSON.stringify(u1Res.attempts.map(a => `${a.host}:${a.outcome}`)) === JSON.stringify(['h1:prepare-failed', 'h2:ok'])
        && u1FirstLog.includes('install-ok')
        && u1FirstLog.includes('build-failed');

      ctx.recorder.event('done-when', {
        cell: 'CAUSE-ELSEWHERE-441103D23A',
        checks: { C1: c1, E1: e1, U1: u1 },
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: Number(c1) + Number(e1) + Number(u1) });

      if (!c1 || !e1 || !u1) {
        return simWorldFailure(
          `C1=${c1} (testStatus=${testRun.status}) E1=${e1} U1=${u1}`,
          'CAUSE-ELSEWHERE-441103D23A checks failed',
        );
      }
      return { ok: true };
    },
  },
];
