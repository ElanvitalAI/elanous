import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWaitLinesReasonGate } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { simWorldScenarios as oldScenarios } from './WAIT-LINES-NEED-REASON.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-WAIT-LINES-NEED-REASON',
  title: 'Conditional shell waits require reasons only when added or changed',
  async run(ctx) {
    const old = await oldScenarios[0]!.run(ctx);
    if (!old.ok) return old;
    const dir = mkdtempSync(join(tmpdir(), 'conditional-wait-scene-'));
    const file = 'scripts/ratchets/conditional.sh';
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const source = (wait: string, other = 'echo old') => `#!/bin/sh\n${wait}\n${other}\n`;
    try {
      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'scene@example.invalid');
      git('config', 'user.name', 'scene');
      git('config', 'commit.gpgsign', 'false');
      mkdirSync(join(dir, 'scripts/ratchets'), { recursive: true });
      const write = (text: string) => writeFileSync(join(dir, file), text);
      write(source('if sleep 1; then echo ready; fi'));
      git('add', file); git('commit', '-qm', 'legacy conditional wait');
      const failures: string[] = [];
      const check = (name: string, expected: number, diagnostic?: string) => {
        const logs: string[] = [];
        const observed = runWaitLinesReasonGate({ cwd: dir, base: 'main', log: m => logs.push(m) });
        if (observed !== expected) failures.push(`${name}: expected exit ${expected}, observed ${observed}; ${logs.join(' ')}`);
        if (diagnostic && !logs.join('\n').includes(diagnostic)) failures.push(`${name}: expected diagnostic ${diagnostic}, observed ${logs.join(' ')}`);
      };
      write(source('if sleep 1; then echo ready; fi', 'echo changed'));
      check('unchanged legacy conditional', 0);
      write(source('if sleep 2; then echo ready; fi'));
      check('modified if wait', 1, `${file}:2`);
      write(source('if sleep 1; then echo ready; fi') + 'if sleep 3; then echo ready; fi\n');
      check('added if wait', 1, `${file}:4`);
      for (const [keyword, line] of [
        ['elif', 'if false; then :; elif sleep 3; then :; fi'],
        ['while', 'while sleep 3; do :; done'],
        ['until', 'until sleep 3; do :; done'],
      ]) {
        write(source('if sleep 1; then echo ready; fi') + `${line}\n`);
        check(`added ${keyword} wait`, 1, `${file}:4`);
      }
      write(source('if sleep 2; then echo ready; fi # Allow the service to settle.'));
      check('reasoned conditional', 0);
      write(source('if sleep 1; then echo ready; fi') + 'echo "if sleep 3"\n');
      check('quoted text', 0);
      write(source('if sleep 1; then echo ready; fi') + 'time sleep 3\n');
      check('added timed wait', 1, `${file}:4`);
      write(source('time sleep 2'));
      check('modified timed wait', 1, `${file}:2`);
      write(source('time sleep 2 # Allow the service to settle.'));
      check('reasoned timed wait', 0);
      write(source('if sleep 1; then echo ready; fi') + 'echo "time sleep 3"\n');
      check('quoted timed text', 0);
      write(source('if sleep 1; then echo ready; fi') + 'time -p sleep 3\n');
      check('added POSIX timed wait', 1, `${file}:4`);
      write(source('if time -p sleep 2; then echo ready; fi'));
      check('modified conditional POSIX timed wait', 1, `${file}:2`);
      write(source('if time -p sleep 2; then echo ready; fi # Allow the service to settle.'));
      check('reasoned POSIX timed wait', 0);
      write(source('if sleep 1; then echo ready; fi') + 'echo time -p sleep 3\n');
      check('timed words as arguments', 0);
      write(source('if sleep 1; then echo ready; fi') + 'command -- sleep 3\n');
      check('added command option wait', 1, `${file}:4`);
      write(source('command -- sleep 2'));
      check('modified command option wait', 1, `${file}:2`);
      write(source('command -- sleep 2 # Allow the service to settle.'));
      check('reasoned command option wait', 0);
      write(source('if sleep 1; then echo ready; fi') + 'echo command -- sleep 3\n');
      check('command words as arguments', 0);
      write(source('if sleep 1; then echo ready; fi') + 'command -v sleep\n');
      check('command lookup is not a wait', 0);
      ctx.recorder.event('conditional-wait.checked', { failures });
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
