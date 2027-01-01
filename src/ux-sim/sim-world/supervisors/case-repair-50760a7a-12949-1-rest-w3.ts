// CASE-REPAIR-50760A7A-12949-1-REST-W3 — beforeShip single-line error retained in failure and end reason
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { endAfterShip, shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-50760A7A-12949-1-REST-W3',
    title: 'beforeShip single-line error retained in failure and end reason',
    async run(ctx) {
      const repo = join(ctx.universeRoot, 'repo');
      mkdirSync(repo, { recursive: true });
      const git = (args: readonly string[]) =>
        execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });

      git(['init', '-q', '-b', 'main']);
      git(['commit', '-q', '--allow-empty', '-m', 'base']);
      const baseSha = git(['rev-parse', 'HEAD']).trim();
      git(['update-ref', 'refs/remotes/origin/main', baseSha]);

      writeFileSync(join(repo, 'work.txt'), 'updated\n');
      git(['add', '-A']);
      git(['commit', '-qm', 'work']);

      const expectedError = 'pre-ship gate refused: dirty worktree check failed';
      const initialEnd = { state: 'done' as const, turns: 1, sessionId: 'sim-session', reason: 'completed', reply: 'ok' };
      const shipped = shipLocal({
        id: 'w3-sim',
        goalId: 'CASE-REPAIR-50760A7A-12949-1-REST-W3',
        goal: 'Preserve beforeShip single-line error',
        baseSha,
        end: initialEnd,
        policy: { env: 'SHIP_SIM', value: 'yes', from: 'graph', runtime: 'graph', branchPrefix: 'sim/' },
        beforeShip: () => {
          throw new Error(expectedError);
        },
        git,
      });

      const ended = endAfterShip(initialEnd, shipped);
      ctx.recorder.event('ship-failed', {
        branch: shipped.branch,
        head: shipped.head,
        line: shipped.line,
        endReason: ended.reason,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });

      if (shipped.branch !== null || shipped.head !== null) {
        return simWorldFailure(`expected null branch/head on beforeShip error, got branch=${shipped.branch} head=${shipped.head}`);
      }
      if (shipped.line !== 'ship-to-hq failed: pre-ship gate refused: dirty worktree check failed') {
        return simWorldFailure(`resulting failure did not retain single-line error: ${shipped.line}`);
      }
      if (ended.reason !== 'completed · ship-to-hq failed: pre-ship gate refused: dirty worktree check failed') {
        return simWorldFailure(`end reason did not retain single-line error: ${ended.reason}`);
      }
      return { ok: true };
    },
  },
];
