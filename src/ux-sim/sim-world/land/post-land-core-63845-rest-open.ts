// POST-LAND-CORE-63845-REST-OPEN — Unrelated commands carrying gh api tokens as arguments are not classified as GitHub API writes through the capsule Bash entrance
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchBash } from '../../../skills/tools/index.js';
import { capsuleShellCommandReject } from '../../../worker/capsule-shell-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface ShellResultLike {
  exitCode: number | null;
  output: string;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'POST-LAND-CORE-63845-REST-OPEN',
    title: 'Unrelated commands carrying gh api tokens as arguments are not classified as GitHub API writes through the capsule Bash entrance',
    async run(ctx) {
      const repo = join(ctx.universeRoot, 'repo');
      mkdirSync(join(repo, 'tools'), { recursive: true });
      writeFileSync(join(repo, 'note.txt'), 'gh api repos/o/r/contents/f -f a=b\n');
      writeFileSync(join(repo, 'tools', 'gh'), '#!/bin/sh\necho "$*" >> gh-calls\n');
      chmodSync(join(repo, 'tools', 'gh'), 0o755);

      execFileSync('git', [
        '-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
        '-c', 'commit.gpgsign=false', 'init', '-q', '-b', 'main',
      ]);
      execFileSync('git', ['-C', repo, 'add', '.']);
      execFileSync('git', [
        '-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
        '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base',
      ]);

      const env = { ...process.env, PATH: `${join(repo, 'tools')}:${process.env.PATH ?? ''}` };
      const runBash = (command: string): Promise<ShellResultLike> =>
        dispatchBash(
          { command },
          { cwd: repo, env, capsuleGuard: (cmd, cwd) => capsuleShellCommandReject(cmd, cwd) },
        ) as Promise<ShellResultLike>;

      const unrelatedCommands = [
        'echo gh api repos/o/r/contents/f -X PUT',
        'echo bash "gh api -X PUT repos/o/r/contents/f"',
        "printf '%s\\n' gh api repos/o/r/contents/f -X PUT",
        'grep -F gh note.txt',
        'git grep -F gh -- note.txt',
        'grep -F -e gh -e api -f note.txt note.txt || true',
        'env -i PATH="$PATH" printf "%s" gh api -X PUT',
        'timeout 5 echo gh api repos/o/r/contents/f -X PUT',
        'command -v gh api -X PUT >/dev/null',
        'true gh api repos/o/r/contents/f -X PUT',
      ];

      const writeCommands = [
        'gh api repos/o/r/contents/f -X PUT',
        'X=1 gh api -X PUT repos/o/r/contents/f',
        'timeout 5 gh api -X PUT repos/o/r/contents/f',
        'env GH_TOKEN=sim gh api -X PUT repos/o/r/contents/f',
        'if true; then gh api -X PUT repos/o/r/contents/f; fi',
        'bash -c "gh api -X PUT repos/o/r/contents/f"',
      ];

      const readCommand = 'gh api repos/o/r/contents/f';

      const unrelatedResults: { command: string; res: ShellResultLike }[] = [];
      for (const command of unrelatedCommands) {
        unrelatedResults.push({ command, res: await runBash(command) });
      }

      const writeResults: { command: string; res: ShellResultLike }[] = [];
      for (const command of writeCommands) {
        writeResults.push({ command, res: await runBash(command) });
      }

      const readResult = await runBash(readCommand);
      const ghCalls = existsSync(join(repo, 'gh-calls'))
        ? readFileSync(join(repo, 'gh-calls'), 'utf8').trim().split('\n').filter(Boolean)
        : [];

      const failedUnrelated = unrelatedResults.filter(r => r.res.exitCode !== 0);
      const allowedWrites = writeResults.filter(
        r => r.res.exitCode === 0 || !r.res.output.includes('workspace-requires-child-harness'),
      );

      const checks = {
        unrelatedCommandsAllowed: failedUnrelated.length === 0,
        ghApiWritesBlocked: allowedWrites.length === 0,
        ghApiReadAllowed: readResult.exitCode === 0 && ghCalls.length === 1 && ghCalls[0] === 'api repos/o/r/contents/f',
      };

      ctx.recorder.event('post-land-core-63845-rest-open', {
        checks,
        failedUnrelated: failedUnrelated.map(f => ({ command: f.command, exitCode: f.res.exitCode, output: f.res.output })),
        allowedWrites: allowedWrites.map(w => ({ command: w.command, exitCode: w.res.exitCode, output: w.res.output })),
        readResult,
        ghCalls,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: Object.keys(checks).length,
        completed: Object.values(checks).filter(Boolean).length,
        hints: 0,
        calls: unrelatedCommands.length + writeCommands.length + 1,
        costUsd: 0,
        timeMs: 1,
      });

      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length === 0
        ? { ok: true as const }
        : simWorldFailure(
          `failed checks: ${failed.join(', ')}; refused unrelated=${failedUnrelated.map(f => f.command).join(' | ')}`,
          JSON.stringify({ checks, failedUnrelated, allowedWrites, ghCalls }),
        );
    },
  },
];
