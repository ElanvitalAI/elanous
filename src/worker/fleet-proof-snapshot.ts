import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { capsuleBaseSyncPolicy } from './fleet-child-harness-worktree.js';
import { discardProofRows } from '../kit/principles-lint/core-edge-proof.js';
import { debug } from '../debug/log.js';

// Immutable, batch-scoped trees let the ordinary pack loader validate exactly the body's commit.
// A batch shares one tree per commit; failed reads are never replaced by the checkout.
//
// PROOF-TREE-MOVES (12-28): a placing round wrote the whole repository (63,470 files, 33 s on a busy headquarters) for every commit a goal starts
// from, inside the ledger's turn. Two commits differ in some thousand files, so a tree nobody uses is moved to the next commit (2 to 5 s there). git
// compares every file with the commit on the way, so a file that went missing or was changed is written again. A tree whose move failed is thrown away.
interface Tree { readonly root: string; readonly dir: string; /** nobody holds its path any more: `trim` was called since */ free: boolean }
interface Answer { readonly status: number | null; readonly stdout: string; readonly stderr: string }
interface Ask { readonly args: readonly string[]; readonly cwd: string; readonly env: NodeJS.ProcessEnv }
type Steps<T> = Generator<Ask, T, Answer>;
const why = (r: Answer): string => r.stderr.trim().split('\n').at(-1)?.slice(0, 160) || `exit ${r.status}`;
const OUTPUT_MAX = 64 * 1024 * 1024; // not-policy: the names of all files of a repository fit
const noted = (what: string, error: unknown): void => { debug.log('fleet-proof', what, { error: String(error) }); };

/** `keeps` = the last tree is left with the repository when this process ends, and the next process moves it instead of writing a whole one. */
export function createFleetProofSnapshots(options: { readonly keeps?: boolean } = {}) {
  const snapshots = new Map<string, Tree>(), kept = new Set<string>();
  const drop = ({ root, dir }: Tree): void => { discardProofRows(root); rmSync(dir, { recursive: true, force: true }); };
  const dispose = () => {
    const [last] = options.keeps ? [...snapshots.values()].slice(-1) : [];
    const [place] = kept;
    for (const tree of snapshots.values()) {
      if (tree === last && place) {
        try { discardProofRows(tree.root); mkdirSync(dirname(place), { recursive: true }); renameSync(tree.dir, place); continue; }
        catch (error) { noted('proof-tree-not-kept', error); }   // another process left its own, or the folder is on another disk
      }
      drop(tree);
    }
    snapshots.clear();
    process.removeListener('exit', dispose);
  };
  process.once('exit', dispose);
  sweepDeadSnapshots();
  /** Keep only the `keep` trees read last. Called between two questions, never while a tree is in use: every tree may be moved from here on. */
  const trim = (keep: number): void => {
    for (const [key, tree] of [...snapshots].slice(0, Math.max(0, snapshots.size - keep))) { snapshots.delete(key); drop(tree); }
    for (const tree of snapshots.values()) tree.free = true;
  };
  const known = (key: string): string | null => {
    const tree = snapshots.get(key);
    if (!tree) return null;
    tree.free = false; snapshots.delete(key); snapshots.set(key, tree);
    return tree.root;
  };
  /** A tree of this process that nobody uses, or the one an earlier process left. Nobody else can take it from here on. */
  const spare = (place: string): Tree | null => {
    for (const [key, tree] of snapshots) if (tree.free) { snapshots.delete(key); return tree; }
    if (!options.keeps) return null;
    const dir = mkdtempSync(join(tmpdir(), `fleet-proof-${process.pid}-`));
    try { renameSync(place, dir); return { root: join(dir, 'tree'), dir, free: false }; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') noted('proof-tree-not-taken', error);
      rmSync(dir, { recursive: true, force: true });
      return null;
    }
  };
  function* fill(repo: string, sha: string, key: string): Steps<string> {
    const base = { ...process.env, GIT_NO_LAZY_FETCH: '1' };
    const asked = yield { args: ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], cwd: repo, env: base };
    const [gitDir, common] = asked.stdout.trim().split('\n');
    if (asked.status !== 0 || !gitDir || !common) throw new Error('proof-main-unavailable: cannot read the repository');
    const place = join(common, 'elanous-proof-tree');
    kept.add(place);
    const write = (tree: Tree): Ask => ({ cwd: tree.root, env: { ...base, GIT_INDEX_FILE: join(tree.dir, 'index') },
      args: ['--git-dir', gitDir, '--work-tree', tree.root, '-c', 'core.sparseCheckout=false', '-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false', '-c', 'core.hooksPath=/dev/null',
        'read-tree', '-u', '--reset', sha] });
    const done = (tree: Tree): string => {
      // An empty pack directory must not cause sceneRow to fall back to the installed checkout.
      mkdirSync(join(tree.root, 'src/ux-sim/worlds'), { recursive: true });
      const first = snapshots.get(key);   // read meanwhile, while this one was written beside it
      if (first) { drop(tree); return first.root; }
      tree.free = false; snapshots.set(key, tree);
      return tree.root;
    };
    const old = spare(place);
    if (old) {
      try {
        discardProofRows(old.root);
        // Two names that differ only in case are one file on a Mac: taking one away would take the other too, so such a tree is not moved.
        const ask = write(old), names = yield { ...ask, args: ['--git-dir', gitDir, '--work-tree', old.root, 'ls-files', '-z'] };
        const files = names.stdout.split('\0');
        const r = names.status !== 0 ? names : new Set(files.map(name => name.toLowerCase())).size !== files.length ? null : yield ask;
        if (r?.status === 0) return done(old);
        noted('proof-tree-not-moved', r ? why(r) : 'names differ only in case');
      } catch (error) { noted('proof-tree-not-moved', error); }
      drop(old);
    }
    const dir = mkdtempSync(join(tmpdir(), `fleet-proof-${process.pid}-`)), tree: Tree = { root: join(dir, 'tree'), dir, free: false };
    try {
      mkdirSync(tree.root);
      const r = yield write(tree);
      if (r.status !== 0) throw new Error(`proof-main-unavailable: cannot write the pinned commit (${why(r)})`);
      return done(tree);
    } catch (error) { drop(tree); throw error; }
  }
  const start = (repo: string, sha: string): { key: string; root: string | null } => {
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('proof-main-unavailable: invalid commit');
    const key = `${resolve(repo)}\0${sha}`;
    return { key, root: known(key) };
  };
  const read = (repo: string, sha: string): string => {
    const { key, root } = start(repo, sha);
    if (root) return root;
    const steps = fill(repo, sha, key), timeout = capsuleBaseSyncPolicy().timeoutMs;
    for (let at = steps.next(); ;) {
      if (at.done) return at.value;
      const r = spawnSync('git', [...at.value.args], { cwd: at.value.cwd, env: at.value.env, encoding: 'utf8', timeout, maxBuffer: OUTPUT_MAX });
      at = steps.next({ status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr || r.error || '') });
    }
  };
  /** The same tree, written without holding this process: before a round takes its turn. The tree is free again when it is there. */
  const prepare = async (repo: string, sha: string): Promise<void> => {
    const { key, root } = start(repo, sha);
    if (!root) {
      const steps = fill(repo, sha, key), timeout = capsuleBaseSyncPolicy().timeoutMs;
      for (let at = steps.next(); !at.done;) {
        const { args, cwd, env } = at.value;
        const r = await new Promise<Answer>(answer => execFile('git', [...args], { cwd, env, encoding: 'utf8', timeout, maxBuffer: OUTPUT_MAX }, (error, stdout, stderr) =>
          answer({ status: !error ? 0 : typeof error.code === 'number' ? error.code : null, stdout, stderr: stderr || String(error ?? '') })));
        at = steps.next(r);
      }
    }
    const tree = snapshots.get(key);
    if (tree) tree.free = true;
  };
  return { read, prepare, trim, dispose };
}

/** A process ended by a signal leaves its tree behind; the next one takes away the trees whose process is gone. */
function sweepDeadSnapshots(): void {
  try {
    for (const name of readdirSync(tmpdir())) {
      const pid = Number(/^fleet-proof-(\d+)-/.exec(name)?.[1]);
      if (!pid) continue;
      try { process.kill(pid, 0); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') rmSync(join(tmpdir(), name), { recursive: true, force: true });
      }
    }
  } catch (error) { noted('proof-trees-not-swept', error); /* the next process tries again */ }
}

let shared: ReturnType<typeof createFleetProofSnapshots> | undefined;
/** One set of trees for a whole process: asking about ten hosts writes the tree of a commit once, not ten times. */
export const sharedFleetProofSnapshots = (): ReturnType<typeof createFleetProofSnapshots> => shared ??= createFleetProofSnapshots({ keeps: true });
