// SPOT-DIFFERENT-STILL-WORKS. S: a machine is let in after one test. C: «there» is not «works»: a machine that passed could still not think, or
// make a commit HQ can take. Q: what does a new machine show before it gets work? A: one small real piece of each kind of work.
// Observe = the unit's row · judge = the answer of each piece · recover = spot-ready@1 (graphs/units/spot-ready.yaml).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { liveSsh, type SshPort } from '../kit/host-readiness/live.js';
import { readyHandlers, type ReadyAsk, type ReadyExit, type ReadyPorts, type ReadyResult } from '../kit/spot-ready/index.js';

const GRAPH = resolve(import.meta.dir, '../../graphs/guardian/machine-prepare.yaml');
const TRIES = 5;   // not-policy: how often a graph that cannot run is started again for one machine

/** One machine through graphs/guardian/machine-prepare.yaml. */
export async function prepareMachine(root: string, ask: ReadyAsk, ports: ReadyPorts): Promise<ReadyResult & { exit: ReadyExit }> {
  let end: (ReadyResult & { exit: ReadyExit }) | undefined;
  let broke = '';
  try {
    // Watching fleet state must not load the graph runner until a machine is actually prepared.
    const { runGraph } = await import('../graph-runner/runner.js');
    const run = await runGraph(GRAPH, { quiet: true, deps: { root, startedBy: 'machine-prepare', inProcessHandlers: {
      'machine-pick': async () => ({ ok: true, outcome: 'ok', result: { laters: 0, ...ask } }),
      ...readyHandlers({ ...ports, record: row => { end = row; return ports.record(row); } }),
    } } });
    broke = run.reason ?? run.status;
  } catch (e) { broke = String(e); }
  // The graph itself could not run: nothing is known about the machine. It is asked again a few times, never kept for good.
  return end ?? { exit: (ask.laters ?? 0) < TRIES ? 'later' : 'lost', roles: [], gaveUp: [], repaired: [], seconds: {}, why: `the preparation graph stopped: ${broke}`.slice(0, 300) };
}

/** null = done · a text = what went wrong. */
export interface RealWork { think(host: string): Promise<string | null>; commit(host: string): Promise<string | null>; store(host: string): Promise<string | null> }

const ENV = `export PATH="$HOME/.local/share/elanous/bin:$HOME/.bun/bin:$PATH" GIT_NO_LAZY_FETCH=1`;
/** A commit on top of what the machine has, made the way a body makes one, under the machine's own name, and sent back as a bundle. Its ref goes away again. */
const COMMIT = String.raw`set -e
eval cd "$dir"
# FIRST-WORK-ANY-HEAD: in a bare copy whose HEAD names no branch, «rev-parse HEAD» prints the file of that name (12-24 12:25, a new GCP spot gave up its hand role)
base=$(git rev-parse -q --verify 'HEAD^{commit}' || git rev-parse -q --verify 'refs/remotes/origin/main^{commit}' || git rev-parse -q --verify 'refs/heads/main^{commit}'); wt=$(mktemp -d); ref=refs/elanous/try/first
trap 'git worktree remove --force "$wt" >/dev/null 2>&1 || true; git update-ref -d $ref || true; rm -rf "$wt" "$wt.bundle"' EXIT
rmdir "$wt"; git worktree add -q --detach --no-checkout "$wt" "$base"
( cd "$wt" && git read-tree HEAD && blob=$(date +%s | git hash-object -w --stdin) && git update-index --add --cacheinfo 100644,"$blob",first-work && git commit -q --no-verify -m 'first work of this machine' && git update-ref $ref HEAD )
git bundle create -q "$wt.bundle" $ref "^$base"
echo "made $(git rev-parse $ref)"; echo "bundle $(base64 < "$wt.bundle" | tr -d '\n')"`;
const STORE = String.raw`set -e
mkdir -p "$HOME/.elanous/spot"; f="$HOME/.elanous/spot/first-note"; printf '%s\n' "$note" > "$f.tmp"; sync "$f.tmp" 2>/dev/null || true; mv "$f.tmp" "$f"; echo "read $(cat "$f")"; rm -f "$f"`;

/** `brain` = the first backend of HQ's relay. */
export function liveRealWork(o: { ssh: SshPort; hqRepo: () => string; repoDir: string; brain: () => string | null; timeoutMs: number }): RealWork {
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const said = (r: { status: number | null; stdout: string; stderr: string }) => (r.stderr.trim().split('\n').at(-1) || r.stdout.trim().split('\n').at(-1) || `exit ${r.status ?? 'none: timed out'}`).slice(0, 200);
  return {
    async think(host) {
      const brain = o.brain();
      if (!brain) return 'no brain answered: HQ has no configured relay brain';  // No answer is not evidence that the hand can think.
      const r = await o.ssh(host, `${ENV}\neval cd ${quote(o.repoDir)}\neln brain relay try ${quote(brain)} --json`, o.timeoutMs);
      let answer: { ok?: boolean; error?: string } = {};
      try { answer = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? ''); } catch { /* it said nothing */ }
      // «full» comes from the relay itself: the way there works.
      return r.status === 0 && (answer.ok === true || /payer-at-cap|full/u.test(answer.error ?? '')) ? null : `no brain answered: ${answer.error ?? said(r)}`;
    },
    async commit(host) {
      const r = await o.ssh(host, `${ENV}\ndir=${quote(o.repoDir)}\n${COMMIT}`, o.timeoutMs);
      const sha = /^made ([0-9a-f]{40})$/m.exec(r.stdout)?.[1], body = /^bundle (\S+)$/m.exec(r.stdout)?.[1];
      if (r.status !== 0 || !sha || !body) return `no commit came out: ${said(r)}`;
      const dir = mkdtempSync(join(tmpdir(), 'first-work-'));
      try {
        const file = join(dir, 'b'); writeFileSync(file, Buffer.from(body, 'base64'));
        const git = (...args: string[]) => spawnSync('git', ['--git-dir=' + o.hqRepo(), ...args], { encoding: 'utf8', timeout: o.timeoutMs, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
        const got = git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', file, 'refs/elanous/try/first');
        return got.status === 0 && git('cat-file', '-e', `${sha}^{commit}`).status === 0 ? null : `HQ could not take its commit: ${said({ ...got, stdout: got.stdout ?? '', stderr: got.stderr ?? '' })}`;
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
    store: host => writeNote(o.ssh, host, o.timeoutMs),
  };
}

/** A note is written on the machine and read back. */
async function writeNote(ssh: SshPort, host: string, timeoutMs: number): Promise<string | null> {
  const note = `note-${crypto.randomUUID()}`, r = await ssh(host, `note=${note}\n${STORE}`, timeoutMs);
  if (r.status === 0 && r.stdout.includes(`read ${note}`)) return null;
  const why = r.stderr.trim().split('\n').at(-1) || `exit ${r.status ?? 'none: timed out'}`;
  return `a note could not be written and read back: ${why.slice(0, 200)}`;
}
export const liveStore = (host: string, timeoutMs: number) => writeNote(liveSsh, host, timeoutMs);
