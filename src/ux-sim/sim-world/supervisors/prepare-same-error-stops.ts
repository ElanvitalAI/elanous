import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareRemote, type Exec } from '../../../../scripts/release-loop/prepare-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREPARE-SAME-ERROR-STOPS', title: 'Repeated prepare errors stop the host walk',
  async run(ctx) {
    const run = (name: string, responses: string[]) => {
      const base = join(ctx.universeRoot, name); mkdirSync(base, { recursive: true });
      const messages: string[] = [];
      const exec: Exec = (cmd, args, input) => {
        if (cmd === 'ssh') {
          if (input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
          const index = Number(args[4]!.slice(1)) - 1;
          const response = responses[index]!;
          if (response === 'lost') return { status: 255, stdout: '', stderr: 'Connection lost' };
          const dir = join(base, `remote${index}`); mkdirSync(dir, { recursive: true });
          if (response === 'ok') return { status: 0, stdout: `PREPARE_REMOTE_DIR=${dir}\nPREPARE_REMOTE_OK=${dir}/prep\n`, stderr: '' };
          writeFileSync(join(dir, 'full.log'), `building\n${response}\n`);
          return { status: 1, stdout: `PREPARE_REMOTE_DIR=${dir}\n${response}\n`, stderr: '' };
        }
        if (cmd === 'rsync') {
          const source = args.at(-2)!.split(':').slice(1).join(':'); const dest = args.at(-1)!;
          if (source.endsWith('/full.log')) copyFileSync(source, dest);
          else { mkdirSync(dest, { recursive: true }); writeFileSync(join(dest, 'release.json'), '{}'); }
          return { status: 0, stdout: '', stderr: '' };
        }
        throw new Error(`unexpected ${cmd}`);
      };
      const result = prepareRemote({ version: '0.4.27', sha: 'a'.repeat(40), out: join(base, 'out'), hosts: ['h1', 'h2', 'h3'], mirror: '/mirror', exec, log: s => messages.push(s) });
      return { result, messages };
    };
    const same = run('same', ['error: broken theme', 'error: broken theme', 'ok']);
    if (same.result.ok || same.result.attempts.map(a => a.host).join(',') !== 'h1,h2' || !same.messages.some(s => s.includes('error: broken theme'))) return simWorldFailure('matching errors must stop at second host and name the line', JSON.stringify(same));
    for (const attempt of same.result.attempts) {
      const file = /log=(.+)$/u.exec(attempt.detail)?.[1];
      if (!file || readFileSync(file, 'utf8') !== 'building\nerror: broken theme\n') return simWorldFailure('both logs retained', attempt.detail);
    }
    const lost = run('lost', ['lost', 'ok']);
    if (!lost.result.ok || lost.result.host !== 'h2') return simWorldFailure('connection loss continues to success', JSON.stringify(lost));
    const different = run('different', ['error: alpha', 'error: beta', 'ok']);
    if (!different.result.ok || different.result.host !== 'h3') return simWorldFailure('different errors continue to third host', JSON.stringify(different));
    const disk = run('disk', ['error: No space left on device', 'error: No space left on device', 'ok']);
    if (!disk.result.ok || disk.result.host !== 'h3') return simWorldFailure('full disks continue', JSON.stringify(disk));
    ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4 });
    return { ok: true };
  },
}];
