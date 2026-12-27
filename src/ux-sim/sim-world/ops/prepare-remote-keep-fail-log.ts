import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareRemote, type Exec } from '../../../../scripts/release-loop/prepare-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREPARE-REMOTE-KEEP-FAIL-LOG',
  title: 'Remote prepare preserves both hosts’ failure logs before cleanup',
  async run(ctx) {
    const out = join(ctx.universeRoot, 'prep');
    const padding = 'installer noise '.repeat(80);
    const messages: string[] = [];
    const scratch: string[] = [];
    const exec: Exec = (cmd, args, input) => {
      if (cmd === 'ssh' && input) {
        const host = args[4]!;
        const tmp = join(ctx.universeRoot, host);
        mkdirSync(tmp, { recursive: true });
        // Run the actual remote shell, including its failure status, log capture and cleanup.
        const result = spawnSync('bash', ['-s'], {
          cwd: tmp, encoding: 'utf8', env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmp, HOST_ID: host, NOISE: padding },
          input: `git() { if [ "$3 $4" = "worktree add" ]; then mkdir "$D/src"; printf '1.2.3\\n' > "$D/src/.bun-version"; fi; }
bun() {
  if [ "$1" = --version ]; then echo 1.2.3; return 0; fi
  if [ "$1" = install ]; then return 0; fi
  echo "05:05 $HOST_ID"
  echo "A158 Nexus: health failed" >&2
  echo "$NOISE" >&2
  echo "end of diagnostic" >&2
  return 17
}
${input}`,
        });
        const dir = /PREPARE_REMOTE_DIR=(\S+)/u.exec(result.stdout)?.[1];
        if (dir) scratch.push(dir);
        return result;
      }
      if (cmd === 'rsync') {
        const [host, file] = args.at(-2)!.split(':');
        if (!file?.startsWith(join(ctx.universeRoot, host!) + '/') || !file.endsWith('/full.log') || !existsSync(file)) {
          return { status: 23, stdout: '', stderr: 'missing remote log' };
        }
        copyFileSync(file, args.at(-1)!);
        return { status: 0, stdout: '', stderr: '' };
      }
      throw new Error(`Unexpected command ${cmd}`);
    };
    const run = () => prepareRemote({ version: '0.4.18', sha: 'a'.repeat(40), out, hosts: ['msb1', 'minim5'],
      mirror: ctx.universeRoot, exec, log: line => messages.push(line) });
    // Repeat the same cut to catch overwrites across attempts.
    const files = new Set<string>();
    for (const result of [run(), run()]) {
      ctx.recorder.event('release.prepare', { attempts: result.attempts, ok: result.ok });
      if (result.ok || result.attempts.map(a => a.host + ':' + a.outcome).join(',') !== 'msb1:prepare-failed,minim5:prepare-failed') {
        return simWorldFailure('hard stop', JSON.stringify(result));
      }
      for (const { host, detail } of result.attempts) {
        const file = /^rc 17 · log=(.+\/full\.log)$/u.exec(detail)?.[1];
        if (!file || !file.startsWith(out + '.failure-') || !existsSync(file) || !messages.some(line => line.includes(file))) {
          return simWorldFailure('missing HQ log path', detail);
        }
        if (readFileSync(file, 'utf8') !== `PREPARE_REMOTE_BUN=1.2.3\n05:05 ${host}\nA158 Nexus: health failed\n${padding}\nend of diagnostic\n`) {
          return simWorldFailure('incomplete log', host);
        }
        files.add(file);
      }
    }
    if (files.size !== 4 || scratch.length !== 4 || scratch.some(dir => existsSync(dir))) {
      return simWorldFailure('retry or cleanup', JSON.stringify({ files: files.size, scratch }));
    }
    ctx.recorder.event('simkit.metric', { tasks: 4, completed: files.size });
    return { ok: true };
  },
}];
