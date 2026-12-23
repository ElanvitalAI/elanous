// PUSH-CHECK-SLOW-HOST — a finished repair whose own push check times out (or whose host has no memory for a type check)
// still reaches GitHub and gets a PR; a red check because the code is wrong is still refused.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { publishRepair, repairIo, repairKey, type Repair } from '../../../land-graph/train/repair-pr.js';
import { simWorldScenarios as remoteTypecheckScenarios } from './capsule-remote-typecheck.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PUSH-CHECK-SLOW-HOST-PROOF',
  title: 'A repair whose push check outlasts a read or needs HQ typecheck still gets a PR, while a red check fails',
  async run(ctx) {
    try {
      const remote = join(ctx.universeRoot, 'remote.git');
      const slowRepo = join(ctx.universeRoot, 'slow-repo');
      const redRepo = join(ctx.universeRoot, 'red-repo');
      const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

      // C1 (part 1) + U1: a repair commit whose pre-push check sleeps longer than the ordinary git read timeout (1s < 2s < gitPushTimeoutMs)
      // still reaches GitHub (bare remote) and gets a PR through publishRepair + repairIo.
      git('init', '-q', '--bare', remote);
      git('init', '-q', slowRepo);
      git('-C', slowRepo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'repair');
      git('-C', slowRepo, 'remote', 'add', 'origin', remote);
      writeFileSync(join(slowRepo, '.git/hooks/pre-push'), '#!/bin/sh\nsleep 2\n', { mode: 0o755 });

      const key = repairKey(`src/slow.test.ts > push-check-slow-host seed ${ctx.seed}`);
      const open: Repair[] = [];
      const created: number[] = [];
      const slowRun = gitAt(slowRepo, { timeoutMs: 1_000 });
      const baseIo = repairIo(slowRepo, 'slow-host repair', slowRun);
      const published = publishRepair(key, 'slow-host repair body', {
        open: () => [...open],
        check: () => {},
        close: () => {},
        push: (branch, prior) => baseIo.push(branch, prior),
        create: (branch) => {
          const pr = 42;
          created.push(pr);
          open.push({ number: pr, branch, head: publishedHead(), draft: true, body: '' });
          return pr;
        },
      }, 3);
      function publishedHead() {
        return git('-C', slowRepo, 'rev-parse', 'HEAD');
      }
      const remoteHead = git('-C', remote, 'rev-parse', `refs/heads/fleet/main-red-${key}`);
      if (published.pr !== 42 || created.length !== 1 || remoteHead !== published.head) {
        return simWorldFailure(`Slow-host repair push did not reach remote and open a PR: ${JSON.stringify({ published, remoteHead })}`);
      }

      // E1: when the pre-push check is red because the code is wrong, publishRepair fails and creates no PR.
      git('init', '-q', redRepo);
      git('-C', redRepo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'bad-code');
      git('-C', redRepo, 'remote', 'add', 'origin', remote);
      writeFileSync(join(redRepo, '.git/hooks/pre-push'), '#!/bin/sh\necho "type error" >&2\nexit 1\n', { mode: 0o755 });
      const redKey = repairKey(`src/red.test.ts > push-check-red seed ${ctx.seed}`);
      let redFailed = false;
      let redCreated = false;
      const redIo = repairIo(redRepo, 'red repair', gitAt(redRepo, { timeoutMs: 5_000 }));
      try {
        publishRepair(redKey, 'red repair body', {
          open: () => [],
          check: () => {},
          close: () => {},
          push: (branch, prior) => redIo.push(branch, prior),
          create: () => { redCreated = true; return 99; },
        }, 3);
      } catch {
        redFailed = true;
      }
      if (!redFailed || redCreated) {
        return simWorldFailure(`Red pre-push check was not refused: ${JSON.stringify({ redFailed, redCreated })}`);
      }

      // C1 (part 2) + E1: a host with no memory/slot for a type check commits only, reaches GitHub through HQ, and gets a PR;
      // a red check on that path is still refused.
      const subRoot = join(ctx.universeRoot, 'remote-typecheck');
      mkdirSync(subRoot, { recursive: true });
      const typecheckScenario = remoteTypecheckScenarios[0];
      if (!typecheckScenario) return simWorldFailure('CAPSULE-REMOTE-TYPECHECK scenario not found');
      const savedCapsuleEnv: Record<string, string | undefined> = {};
      for (const k of Object.keys(process.env)) {
        if (k.startsWith('ELANOUS_CAPSULE_')) {
          savedCapsuleEnv[k] = process.env[k];
          delete process.env[k];
        }
      }
      let tcResult;
      try {
        tcResult = await typecheckScenario.run({ ...ctx, universeRoot: subRoot });
      } finally {
        for (const [k, v] of Object.entries(savedCapsuleEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
      if (!tcResult.ok) return tcResult;

      ctx.recorder.event('push-check-slow-host', { pr: published.pr, head: published.head, redFailed, remoteTypecheck: tcResult.ok });
      return { ok: true };
    } catch (e) {
      return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e));
    }
  },
}];
