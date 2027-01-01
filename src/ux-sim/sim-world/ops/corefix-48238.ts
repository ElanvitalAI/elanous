import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareRemote, type Exec } from '../../../../scripts/release-loop/prepare-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48238', title: 'A failed remote build retries on the next host, recovers, and retains install output',
  async run(ctx) {
    const errors: string[] = [];
    const run = (name: string, fail: boolean) => {
      const root = join(ctx.universeRoot, name);
      mkdirSync(root, { recursive: true });
      const out = join(root, 'prep');
      const hosts: string[] = [];
      const exec: Exec = (cmd, args, input) => {
        if (cmd === 'ssh' && input) {
          const host = args[4]!;
          if (input.includes('PREPARE_REMOTE_DIR=')) hosts.push(host);
          const result = spawnSync('bash', ['-s'], { encoding: 'utf8', cwd: root,
            env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root, HOST_ID: host, FAIL_FIRST: fail ? '1' : '0' },
            input: `git() { if [ "$3 $4" = "worktree add" ]; then mkdir -p "$D/src"; echo 1.0 > "$D/src/.bun-version"; fi; }\nbun() {\n  if [ "$1" = --version ]; then echo 1.0; return 0; fi\n  if [ "$1" = install ]; then echo install-stdout; echo install-stderr >&2; return 0; fi\n  if [ "$HOST_ID" = msb1 ] && [ "$FAIL_FIRST" = 1 ]; then echo build-failed >&2; return 17; fi\n  mkdir -p "$D/prep"; echo '{}' > "$D/prep/release.json"\n}\n${input}` });
          return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
        }
        if (cmd === 'rsync') {
          const source = args.at(-2)!.split(':').slice(1).join(':');
          const target = args.at(-1)!;
          if (source.endsWith('/full.log') && existsSync(source)) copyFileSync(source, target);
          else { mkdirSync(target, { recursive: true }); writeFileSync(join(target, 'release.json'), '{}'); }
          return { status: 0, stdout: '', stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      };
      const result = prepareRemote({ version: '0.4.18', sha: 'a'.repeat(40), out, hosts: ['msb1', 'minim5'], mirror: root, exec, log: () => {} });
      const logPath = /log=(\S+)/u.exec(result.attempts[0]?.detail ?? '')?.[1];
      return { result, hosts, log: logPath && existsSync(logPath) ? readFileSync(logPath, 'utf8') : '' };
    };
    const mixed = run('mixed', true);
    const ordinary = run('ordinary', false);
    const retriedAndRecovered = mixed.result.ok
      && mixed.result.host === 'minim5'
      && mixed.hosts.join(',') === 'msb1,minim5'
      && mixed.result.attempts.map(a => `${a.host}:${a.outcome}`).join(',') === 'msb1:prepare-failed,minim5:ok';
    const captured = mixed.log.includes('install-stdout') && mixed.log.includes('install-stderr');
    const normal = ordinary.result.ok && ordinary.result.host === 'msb1';
    if (!retriedAndRecovered) errors.push(`C1: expected retry and recovery on minim5, observed ok=${mixed.result.ok} host=${mixed.result.host} hosts=${mixed.hosts.join(',')}`);
    if (!captured) errors.push(`E1: expected install stdout and stderr in recovered log, observed stdout=${mixed.log.includes('install-stdout')} stderr=${mixed.log.includes('install-stderr')}`);
    if (!normal) errors.push(`U1: expected ordinary prepare on msb1 to succeed, observed ok=${ordinary.result.ok} host=${ordinary.result.host}`);
    if (errors.length) return simWorldFailure(errors.join('\u2028'));
    return { ok: true };
  },
}];
