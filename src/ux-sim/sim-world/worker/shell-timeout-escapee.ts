// SHELL-TIMEOUT-ESCAPEE — a command that moves itself to its own process group and then ignores SIGTERM (`timeout 100 <test>` on a hung
// test) ends when its shell call does. 12-21 msb1: one spun on a core for 14 hours. The shipped shell tools run it here, and only the
// exact pid it wrote is looked at.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchBash } from '../../../skills/tools/index.js';
import { runShell } from '../../../shell-primitive/runtime.js';
import { createFileCaptureEngine } from '../../../shell-runner/file-engine.js';
import type { RunCtx } from '../../../shell-runner/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LIMIT_MS = 1_500, GONE_MS = 8_000;

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHELL-TIMEOUT-ESCAPEE',
  title: 'A timed-out shell call ends a command that left its group and ignores SIGTERM',
  async run(ctx) {
    const dir = join(ctx.universeRoot, `escapee-${ctx.engine}-${ctx.seed}`);
    mkdirSync(dir, { recursive: true });
    const stubborn = (name: string): string => `trap '' TERM; echo $$ > ${join(dir, name)}; while :; do sleep 0.2; done`;
    // What `timeout` does first: its own group. Perl is on every host here; `timeout` is not on a stock Mac.
    const argv = (name: string): string[] => ['perl', '-e', 'setpgrp(0, 0); exec @ARGV or die', '/bin/sh', '-c', stubborn(name)];
    const quoted = (name: string): string => argv(name).map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(' ');
    const doors: Readonly<Record<string, () => Promise<unknown>>> = {
      Bash: () => dispatchBash({ command: `${quoted('Bash')}; true`, timeout: LIMIT_MS }, { cwd: dir }),
      RunShell: () => runShell({ command: ['/bin/sh', '-c', `${quoted('RunShell')}; true`], cwd: dir, timeoutMs: LIMIT_MS }),
      file: () => createFileCaptureEngine().run({ command: ['/bin/sh', '-c', `${quoted('file')}; true`], cwd: dir, timeoutMs: LIMIT_MS }, {} as RunCtx).result,
    };
    const left: string[] = [];
    for (const [name, call] of Object.entries(doors)) {
      const started = performance.now();
      await call();
      if (!existsSync(join(dir, name))) return simWorldFailure(`${name}: the command never started`, 'not-started');
      const pid = Number(readFileSync(join(dir, name), 'utf8'));
      while (alive(pid) && performance.now() - started < LIMIT_MS + GONE_MS) await Bun.sleep(50);
      if (alive(pid)) { left.push(name); process.kill(pid, 'SIGKILL'); }
    }
    ctx.recorder.event('escapee', { left });
    return left.length === 0 ? { ok: true } : simWorldFailure(`still running after the call timed out: ${left.join(', ')}`, 'escapee-left');
  },
}];
