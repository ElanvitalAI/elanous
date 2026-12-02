// CAPSULE-LADDER-RAM-PER-RESULT · ladder step ③ — a child harness: ONE process in its OWN worktree as a fleet worker.
// Workspace = shared read-only base (the repo's object store — nothing is copied) + this capsule's write layer (a
// detached git worktree). The capsule's end is its cleanup (WORKER-UNIFY §18-3): commits after its base sha are saved as
// patches, uncommitted changes as one diff, then the worktree is removed — so a finished capsule leaves 0 worktrees.
// spawn = worktree add + the policy runtime argv ({goal} replaced) with cwd = the worktree · collect = exit code + the
// reply line (`eln agent --json` prints {reply}) · stop = SIGTERM to the process group, wait for exit · rss = ps.
import { spawn as spawnProcess, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { FleetCleanup, FleetDriver, FleetDriverPolicy } from './fleet.js';
import { screenTail } from './fleet-hand.js';

/** The git and process operations the driver needs — production: real git / ps; a test universe may wrap them. */
export interface ChildHarnessHost {
  git(cwd: string, args: readonly string[]): string;
  start(argv: readonly string[], cwd: string): ChildProcess;
  rssBytes(pid: number): number | null;
}

export const realChildHarnessHost: ChildHarnessHost = {
  git: (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  start: (argv, cwd) => spawnProcess(argv[0]!, argv.slice(1), { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }),
  rssBytes(pid) {
    try {
      const kb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim());
      return Number.isFinite(kb) && kb > 0 ? kb * 1024 : null; // not-policy: ps reports KiB
    } catch { return null; }
  },
};

interface Capsule {
  readonly id: string;
  readonly repo: string;
  readonly worktree: string;
  readonly salvageDir: string;
  /** The commit the capsule's worktree started from — salvage lists only commits after it (never the remote-tracking refs, which go stale). */
  readonly baseSha: string;
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
  out: string;
  code: number | null | undefined;
}

/** The reply an `eln agent --json` run prints (last JSON line with `reply`), else the last output line. */
export function childHarnessReply(out: string): string {
  for (const line of out.trim().split('\n').reverse()) {
    try { const j = JSON.parse(line) as { reply?: unknown }; if (typeof j.reply === 'string') return j.reply; } catch { /* not JSON */ }
  }
  return out.trim().split('\n').filter((l) => l.trim()).at(-1) ?? '';
}

export function createChildHarnessFleetDriver(host: ChildHarnessHost = realChildHarnessHost): FleetDriver {
  const capsules = new Map<string, Capsule>();

  const salvageAndRemove = (c: Capsule): FleetCleanup => {
    const salvaged: string[] = [];
    const left: { path: string; reason: string }[] = [];
    try {
      // this capsule's own commits → patches: the range starts at the base sha recorded at spawn. `--not --remotes` is not used —
      // a bare object store whose refs/remotes are stale would list the default branch's newer commits as the capsule's.
      const ahead = host.git(c.worktree, ['rev-list', '--reverse', `${c.baseSha}..HEAD`]).trim().split('\n').filter(Boolean);
      if (ahead.length > 0) {
        mkdirSync(c.salvageDir, { recursive: true });
        const files = host.git(c.worktree, ['format-patch', '-o', c.salvageDir, `${c.baseSha}..HEAD`]).trim();
        salvaged.push(...files.split('\n').filter(Boolean));
      }
      if (host.git(c.worktree, ['status', '--porcelain']).trim()) {
        host.git(c.worktree, ['add', '-A']);
        mkdirSync(c.salvageDir, { recursive: true });
        const diffPath = join(c.salvageDir, 'uncommitted.diff');
        writeFileSync(diffPath, host.git(c.worktree, ['diff', '--cached', '--binary', 'HEAD']));
        salvaged.push(diffPath);
      }
    } catch (error) {
      // nothing could be saved — the worktree stays (never delete work that was not salvaged)
      left.push({ path: c.worktree, reason: `salvage failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` });
      return { salvaged, removed: [], left };
    }
    try {
      host.git(c.repo, ['worktree', 'remove', '--force', c.worktree]);
      return { salvaged, removed: [c.worktree], left };
    } catch (error) {
      left.push({ path: c.worktree, reason: `worktree remove failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` });
      return { salvaged, removed: [], left };
    }
  };

  return {
    id: 'child-harness',

    async spawn(input, policy: FleetDriverPolicy, emit) {
      const params = input.params ?? {};
      const repo = typeof params.repo === 'string' && isAbsolute(params.repo) ? params.repo : null;
      if (!repo) throw new Error('a child harness needs params.repo (an absolute repo path)');
      if (!input.goal) throw new Error('a child harness needs a goal');
      if (!policy.workspaceDir || !policy.salvageDir) throw new Error('worker-fleet policy: child-harness workspace_dir and salvage_dir are required');
      const runtime = typeof params.runtime === 'string' ? params.runtime : policy.defaultRuntime;
      const argv = runtime ? policy.runtimes[runtime] : undefined;
      if (!argv || argv.length === 0) throw new Error(`no child-harness runtime ${runtime ?? '(none)'}`);
      // the base is the caller's (a cell's head); git's own default is the repo's HEAD
      const base = typeof params.base === 'string' && params.base ? params.base : 'HEAD';
      const id = randomUUID().slice(0, 12);
      const worktree = join(repo, policy.workspaceDir, id);
      const baseSha = host.git(repo, ['rev-parse', '--verify', `${base}^{commit}`]).trim();
      host.git(repo, ['worktree', 'add', '--detach', '-q', worktree, baseSha]);
      const goal = input.goal;
      let child: ChildProcess;
      try {
        child = host.start(argv.map((a) => a.split('{goal}').join(goal)), worktree);
      } catch (error) {
        try { host.git(repo, ['worktree', 'remove', '--force', worktree]); } catch { /* reported below */ }
        throw new Error(`child harness did not start: ${error instanceof Error ? error.message : String(error)}`);
      }
      const capsule: Capsule = {
        id, repo, worktree, salvageDir: join(repo, policy.salvageDir, id), baseSha, child, out: '', code: undefined,
        exited: new Promise<number | null>((resolveExit) => {
          child.once('error', () => resolveExit(null));
          child.once('close', (code) => resolveExit(code));
        }),
      };
      child.stdout?.on('data', (d: Buffer) => { capsule.out += d.toString(); });
      child.stderr?.on('data', (d: Buffer) => { emit({ kind: 'output', stream: 'stderr', text: d.toString() }); });
      void capsule.exited.then((code) => {
        capsule.code = code;
        emit({ kind: 'result', ok: code === 0, summary: code === 0 ? childHarnessReply(capsule.out) : `exit ${code ?? 'signal'} · ${childHarnessReply(capsule.out)}` });
      });
      capsules.set(id, capsule);
      return { ref: id, registryId: `capsule:${id}`, adopt: false };
    },

    async collect(id, policy) {
      const c = capsules.get(id);
      if (!c) throw new Error(`child harness ${id} is not in this process`);
      const tail = screenTail(c.out, policy.collectTailLines);
      if (c.code === undefined) return { tail };
      return { tail, result: { ok: c.code === 0, summary: childHarnessReply(c.out) } };
    },

    async stop(id, reason) {
      const c = capsules.get(id);
      if (!c) throw new Error(`child harness ${id} is not in this process`);
      if (c.code !== undefined) return `child harness ${id} already ended`;
      try { if (c.child.pid) process.kill(-c.child.pid, 'SIGTERM'); } catch { try { c.child.kill('SIGTERM'); } catch { /* gone */ } }
      await c.exited;
      return `child harness ${id} stopped: ${reason}`;
    },

    async cleanup(id) {
      const c = capsules.get(id);
      if (!c) throw new Error(`child harness ${id} is not in this process`);
      await c.exited;
      if (!existsSync(c.worktree)) return { salvaged: [], removed: [], left: [] };
      return salvageAndRemove(c);
    },

    async rss(id) {
      const c = capsules.get(id);
      return c?.child.pid && c.code === undefined ? host.rssBytes(c.child.pid) : null;
    },
  };
}
