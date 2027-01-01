import { selectCommitFiles, selectCommitPaths } from './commit-file-selector.js';
// Observation: durable view.json + refusal/promotion diagnostics. Recovery: reopen the same upper and commit it.
import { policiesDir } from '../kit/ops-values/reader.js';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { runSnapshotTool } from './capsule-snapshot-tools.js';
export interface WorkspaceView { lower: string; upper: string; whiteouts: Set<string> }
export interface WorkspaceAdapter {
  materialize(view: CapsuleView, target: string, recordMount: (path: string, active?: boolean) => void): void;
}
const command = (name: string, args: string[], env = process.env) => execFileSync(name, args, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const policy = parse(readFileSync(join(policiesDir(), 'capsule-overlay.yaml'), 'utf8')) as Record<string, string[]>;
export class CapsuleView implements WorkspaceView {
  readonly lower: string; readonly upper: string; readonly root: string; readonly allowedPaths?: readonly string[];
  whiteouts = new Set<string>(); promoted?: string;
  /** How long each step of making the folder took (ms). Absent = the body has not needed a folder yet: it is made at the first shell command. */
  madeMs?: { scan: number; record: number; mount: number; open: number };
  constructor(lower: string, upper: string, allowedPaths?: readonly string[]) {
    this.allowedPaths = allowedPaths?.length ? allowedPaths : undefined;
    this.lower = realpathSync(lower); let ancestor = resolve(upper);
    while (!existsSync(ancestor)) ancestor = dirname(ancestor);
    this.upper = resolve(realpathSync(ancestor), relative(ancestor, resolve(upper))); this.root = dirname(this.upper);
    if (this.lower === this.root || this.root.startsWith(this.lower + '/') || this.lower.startsWith(this.root + '/')) throw Error('View storage must be outside snapshot');
    if (existsSync(join(this.root, 'view.json'))) {
      const saved = JSON.parse(readFileSync(join(this.root, 'view.json'), 'utf8'));
      if (saved.lower !== this.lower) throw Error('Snapshot identity changed');
      this.whiteouts = new Set((saved.whiteouts as string[]).map(p => this.key(p)));
      if (saved.promoted && saved.promoted !== join(this.root, 'tree')) throw Error('Promoted tree escaped workspace');
      this.promoted = saved.promoted; this.madeMs = saved.madeMs;
    }
  }
  private save() {
    mkdirSync(this.root, { recursive: true });
    const file = join(this.root, 'view.json'), temp = file + '.tmp';
    writeFileSync(temp, JSON.stringify({ lower: this.lower, whiteouts: [...this.whiteouts], promoted: this.promoted, madeMs: this.madeMs })); renameSync(temp, file);
  }
  key(path: string): string {
    const key = isAbsolute(path) ? relative(this.promoted && path.startsWith(this.promoted + '/') ? this.promoted : this.lower, path) : path;
    if (!key || key.includes('\0') || key.includes('\\') || key.split('/').some(p => p === '..' || p.toLowerCase() === '.git') || isAbsolute(key))
      return this.refuse('path-escape');
    const normalized = relative(this.lower, resolve(this.lower, key));
    if (!normalized) return this.refuse('empty-path');
    return normalized;
  }
  refuse(reason: string): never { debug.log('capsule-view', 'refused', { reason, upper: this.upper }); throw Error(`workspace-refused:${reason}`); }
  safe(root: string, key: string): string {
    if (existsSync(root) && realpathSync(root) !== resolve(root)) return this.refuse('root-symlink');
    let at = root;
    for (const part of ['', ...key.split('/')]) {
      at = join(at, part); const s = lstatSync(at, { throwIfNoEntry: false });
      if (s?.isSymbolicLink()) return this.refuse('symlink');
    }
    return at;
  }
  hidden(key: string) { return [...this.whiteouts].some(p => key === p || key.startsWith(p + '/')); }
  /** A committed link may point elsewhere in the same tree. Returns the key it names; a target outside the tree is refused. */
  follow(root: string, key: string): string {
    const base = realpathSync(root), rel = relative(base, realpathSync(join(base, key)));
    return !rel || isAbsolute(rel) || rel === '..' || rel.startsWith('../') ? this.refuse('symlink') : rel;
  }
  path(key: string): string {
    const root = this.promoted ?? this.lower;
    if (!lstatSync(join(this.upper, key), { throwIfNoEntry: false }) && !this.hidden(key) && existsSync(join(root, key))) {
      const target = this.follow(root, key);
      if (target !== key) return this.path(target); // An edit of the target must show through the link.
    }
    if (this.promoted) return this.safe(this.promoted, key);
    const upper = this.safe(this.upper, key);
    if (existsSync(upper)) return upper;
    if (this.hidden(key)) throw Error('File deleted');
    return this.safe(this.lower, key);
  }
  files(root: string, prefix = '', refuseDependencies = false): string[] {
    if (!existsSync(root)) return [];
    // Shared dependencies are omitted, but GC must not discard output hidden under that name.
    return readdirSync(join(root, prefix)).filter(n => {
      if (n === '.git') return false;
      if (n !== 'node_modules') return true;
      if (refuseDependencies && (root === this.upper || prefix !== '' || !lstatSync(join(root, n)).isSymbolicLink()))
        throw Error('Workspace dependencies may contain work; retained');
      return false;
    }).flatMap(n => {
      const key = prefix ? `${prefix}/${n}` : n, stat = lstatSync(join(root, key));
      if (stat.isSymbolicLink()) { this.follow(root, key); return [key]; }
      if (stat.isDirectory()) return this.files(root, key, refuseDependencies);
      if (!stat.isFile()) return this.refuse('special-file');
      return [key];
    });
  }
  list(): string[] { return this.promoted ? this.files(this.promoted) : [...new Set([...this.files(this.lower).filter(k => !this.hidden(k)), ...this.files(this.upper)])].sort(); }
  read(path: string) { return readFileSync(this.path(this.key(path))); }
  private checkAllowed(key: string): void {
    if (this.allowedPaths && !this.allowedPaths.some(p => new Bun.Glob(p).match(key))) this.refuse('outside-allowed-paths');
  }
  write(path: string, bytes: string | Uint8Array, mode?: number) {
    const key = this.key(path); this.checkAllowed(key);
    if (!this.hidden(key)) this.safe(this.promoted ?? this.lower, key); // never write through a link
    const dest = this.safe(this.promoted ?? this.upper, key);
    let oldMode = 0o644; try { oldMode = lstatSync(this.path(key)).mode; } catch { /* new file */ }
    mkdirSync(dirname(dest), { recursive: true });
    const temp = `${dest}.${randomUUID()}.tmp`;
    writeFileSync(temp, bytes, { mode: mode ?? ((oldMode & 0o777) | 0o200), flag: 'wx' }); renameSync(temp, dest);
    this.whiteouts.delete(key); this.save();
  }
  delete(path: string) {
    const key = this.key(path); this.checkAllowed(key); rmSync(this.safe(this.promoted ?? this.upper, key), { recursive: true, force: true });
    this.whiteouts.add(key); this.save();
  }
  materialize(adapter: WorkspaceAdapter = platformAdapter, recordMount: (path: string, active?: boolean) => void = (_path, active = true) => { if (active) throw Error('Mount ledger required'); }): string {
    if (this.promoted) return this.promoted;
    const target = join(this.root, 'tree'); mkdirSync(this.root, { recursive: true });
    adapter.materialize(this, target, recordMount);
    for (const key of this.whiteouts) rmSync(this.safe(target, key), { recursive: true, force: true });
    for (const key of this.files(this.upper)) {
      const src = this.safe(this.upper, key), dst = this.safe(target, key); mkdirSync(dirname(dst), { recursive: true });
      rmSync(dst, { force: true }); copyFileSync(src, dst); chmodSync(dst, lstatSync(src).mode & 0o777);
    }
    this.promoted = target; this.save();
    debug.log('capsule-view', 'promoted', { upper: this.upper, target }); return target;
  }
  /** Temporary index lives outside the checkout; objects go into the repository's existing object store. */
  commitWithPatch(repo: string, base: string, message: string, committerName?: string, includeIgnored = false, wantPatch = true): { commit: string | null; patch: string; excluded: string[] } {
    if (includeIgnored && this.promoted && lstatSync(join(this.promoted, 'node_modules'), { throwIfNoEntry: false }) && !lstatSync(join(this.promoted, 'node_modules'))?.isSymbolicLink())
      throw Error('Workspace dependencies may contain work; retained');
    mkdirSync(this.root, { recursive: true }); const index = join(this.root, `index-${randomUUID()}`);
    const env = { ...process.env, ...(committerName ? { GIT_COMMITTER_NAME: committerName } : {}), GIT_INDEX_FILE: index };
    const git = (args: string[]) => command('git', ['-C', repo, ...args], env).trim();
    const excluded: string[] = [];
    try {
      git(['read-tree', base]);
      // Promotion omits dependencies from the upper; inspect it too before GC can remove it.
      if (includeIgnored && this.promoted) this.files(this.upper, '', true);
      if (this.promoted) {
        // Shell output lives in the whole tree. git add skips ignored files and keeps modes, links and deletions.
        this.files(this.promoted, '', includeIgnored); // refuses a link the body pointed outside
        const dir = git(['rev-parse', '--absolute-git-dir']);
        const workEnv = { ...env, GIT_DIR: dir, GIT_WORK_TREE: this.promoted };
        const workGit = (args: readonly string[]) => command('git', ['-C', this.promoted!, ...args], workEnv);
        const selected = selectCommitPaths([
          ...selectCommitFiles(workGit).paths,
          ...this.files(this.promoted, '', includeIgnored),
        ]);
        excluded.push(...selected.excluded);
        command('git', ['-C', this.promoted, 'add', ...(includeIgnored ? ['-f'] : []), '-A', '--', '.', ':(exclude,glob)**/node_modules', ...selected.pathspecs], workEnv);
      } else {
        // Only the deleted paths are listed: the whole tree of a large repository does not fit the output buffer.
        const changes = selectCommitPaths([...this.whiteouts, ...this.files(this.upper, '', includeIgnored)]);
        excluded.push(...changes.excluded);
        const refused = new Set(changes.paths);
        for (const key of this.whiteouts) if (!refused.has(key)) git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', `:(literal)${key}`]);
        for (const key of this.files(this.upper, '', includeIgnored)) {
          if (refused.has(key)) continue;
          const path = this.safe(this.upper, key); const sha = git(['hash-object', '-w', '--no-filters', '--', path]);
          git(['update-index', '--add', '--cacheinfo', lstatSync(path).mode & 0o111 ? '100755' : '100644', sha, key]);
        }
      }
      const tree = git(['write-tree']);
      if (tree === git(['rev-parse', `${base}^{tree}`])) return { commit: null, patch: '', excluded };
      const commit = git(['-c', 'user.name=elanous-capsule', '-c', 'user.email=capsule@elanous.invalid', 'commit-tree', tree, '-p', base, '-m', message]);
      const patch = wantPatch ? command('git', ['-C', repo, 'diff-tree', '-p', '--binary', base, commit], env) : '';
      return { commit, patch, excluded };
    } finally { rmSync(index, { force: true }); }
  }
  commit(repo: string, base: string, message: string): string {
    const { commit } = this.commitWithPatch(repo, base, message, undefined, false, false);
    if (!commit) throw Error('The capsule changed no files');
    return commit;
  }
}
/** The snapshot's own link is relative to the snapshot, so it would dangle in a copy. */
export function linkDependencies(lower: string, target: string): void {
  if (!lstatSync(join(lower, 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink()) return;
  rmSync(join(target, 'node_modules'), { force: true });
  symlinkSync(realpathSync(join(lower, 'node_modules')), join(target, 'node_modules'), 'dir');
}
export const platformAdapter: WorkspaceAdapter = { materialize: materializeWorkspace };
/** A pooled snapshot is sealed and never changes, so its links are followed once for all the bodies on it, not by each (47,000 files). */
function scanSnapshot(view: CapsuleView): void {
  const pooled = existsSync(join(dirname(view.lower), 'READY')), done = join(dirname(view.lower), 'LINKS-CHECKED');
  if (pooled && existsSync(done)) return;
  view.files(view.lower);
  if (pooled) try { writeFileSync(done, ''); } catch { /* the next body looks again */ }
}
export function materializeWorkspace(view: CapsuleView, target: string, recordMount: (path: string, active?: boolean) => void, candidates = policy[process.platform]) { if (!candidates) throw Error('Workspace platform adapter unavailable');
  // Validate before any recursive native operation; symlinks must never reach the copy/mount.
  let from = Date.now(); const since = () => { const ms = Date.now() - from; from = Date.now(); return ms; };
  scanSnapshot(view); const scan = since();
  for (const kind of candidates) {
    mkdirSync(target, { recursive: true }); let record = 0; since();
    try {
      if (kind === 'overlay' || kind === 'fuse-overlayfs') {
        const upper = join(view.root, 'mount-upper'), work = join(view.root, 'mount-work');
        mkdirSync(upper, { recursive: true }); mkdirSync(work, { recursive: true });
        if ([view.lower, upper, work].some(p => /[:,\n]/.test(p))) throw Error('Unsupported mount path');
        recordMount(target); // Durable BEFORE mount, including ambiguous command failure.
        record = since();
        const options = `lowerdir=${view.lower},upperdir=${upper},workdir=${work}`;
        command(kind === 'overlay' ? 'mount' : kind, kind === 'overlay' ? ['-t', 'overlay', 'overlay', '-o', options, target] : ['-o', options, target]);
      } else if (kind === 'clonefile') command('cp', ['-cR', view.lower + '/.', target]);
      else if (kind === 'reflink') command('cp', ['-a', '--reflink=always', view.lower + '/.', target]);
      else if (kind === 'copy') command('cp', ['-a', view.lower + '/.', target]);
      else throw Error('Unknown workspace adapter');
      const mount = since();
      // The snapshot is sealed read-only. A private copy becomes writable; an overlay only needs writable directories.
      if (kind !== 'overlay' && kind !== 'fuse-overlayfs') command('chmod', ['-R', 'u+w', target]);
      else command('find', [target, '-type', 'd', '-exec', 'chmod', 'u+w', '{}', '+']);
      linkDependencies(view.lower, target);
      view.madeMs = { scan, record, mount, open: since() };
      debug.log('capsule-view', 'adapter', { kind, target, madeMs: view.madeMs }); return;
    } catch (error) {
      if (kind === 'overlay' || kind === 'fuse-overlayfs') {
        // A successful-but-interrupted mount cannot be traversed by fallback cleanup.
        try { command('umount', [target]); } catch { /* absent mount verified below */ }
        if (process.platform === 'linux' && readFileSync('/proc/self/mountinfo', 'utf8').split('\n').some(l => l.split(' ')[4]?.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8))) === target)) throw error;
        recordMount(target, false);
      }
      try { command('chmod', ['-R', 'u+w', target]); } catch { /* absent copy */ }
      rmSync(target, { recursive: true, force: true });
      debug.log('capsule-view', 'adapter-unavailable', { kind, reason: error instanceof Error ? error.message.split('\n')[0] : String(error) });
    }
  }
  throw Error('No safe workspace materialization capability');
}
export function overlayCatalog(view: CapsuleView, shell: (cwd: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>, adapter?: WorkspaceAdapter, recordMount?: (path: string, active?: boolean) => void) {
  return async (name: string, args: Record<string, unknown>, context?: { signal?: AbortSignal }): Promise<unknown> => {
    try {
      const path = String(args.file_path ?? '');
      if (name === 'Read') return view.read(path).toString('utf8');
      if (name === 'Write') { view.write(path, String(args.content ?? '')); return { ok: true }; }
      if (name === 'Delete') { view.delete(path); return { ok: true }; }
      if (name === 'Edit') {
        const old = String(args.old_string ?? ''), content = view.read(path).toString('utf8');
        if (!old || !content.includes(old) || (!args.replace_all && content.split(old).length !== 2)) throw Error('Edit must match uniquely');
        view.write(path, args.replace_all ? content.split(old).join(String(args.new_string ?? '')) : content.replace(old, String(args.new_string ?? ''))); return { ok: true };
      }
      if (['Glob', 'Grep', 'ListDir'].includes(name)) {
        const scope = args.path && args.path !== '.' && args.path !== view.lower && args.path !== view.promoted ? view.key(String(args.path)) : '';
        const lines = (root: string, keep: (key: string) => boolean) => {
          let text: string | null = null;
          try { text = runSnapshotTool(root, name, { ...args, path: scope || '.', ignore_case: args.ignore_case ?? args['-i'] }); } catch { /* absent in this layer */ }
          return text === null || text === 'no matches' ? [] : text.split('\n').filter(line => keep(
            name === 'Grep' ? line.split(':')[0]! : name === 'Glob' ? line : join(scope, line.replace(/\/$/, ''))));
        };
        if (view.promoted) return lines(view.promoted, () => true).join('\n') || 'no matches';
        const changed = new Set(view.files(view.upper));
        return [...new Set([...lines(view.upper, () => true), ...lines(view.lower, key => !changed.has(key) && !view.hidden(key))])].join('\n') || 'no matches';
      }
      if (name === 'Bash') return await shell(view.materialize(adapter, recordMount), args, context?.signal);
      return view.refuse(`tool:${name}`);
    } catch (error) { return { error: String(error) }; }
  };
}
