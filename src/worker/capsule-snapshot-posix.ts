import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';

/** Windows gets its own adapter; never follow repository/dependency symlinks while sealing or deleting. */
export const snapshotFs = {
  join,
  seal(path: string, writable = false): void {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return;
    chmodSync(path, writable ? st.mode | 0o700 : st.mode & ~0o222);
    if (st.isDirectory()) for (const name of readdirSync(path)) snapshotFs.seal(join(path, name), writable);
  },
  remove(path: string): void {
    if (!existsSync(path)) return;
    snapshotFs.seal(path, true);
    rmSync(path, { recursive: true, force: true });
  },
  bytes(path: string): number {
    const st = lstatSync(path);
    return st.isDirectory() ? readdirSync(path).reduce((n, p) => n + snapshotFs.bytes(join(path, p)), st.size) : st.size;
  },
  link(target: string, path: string): void { symlinkSync(relative(dirname(path), target), path, 'dir'); },
  atomic(path: string, value: unknown): void {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value));
    renameSync(tmp, path);
  },
  async lock(path: string, timeout: number, poll: number): Promise<() => void> {
    if (process.platform === 'win32') throw Error('Snapshot pool requires the POSIX adapter');
    const end = Date.now() + timeout;
    do {
      const release = tryAdvisoryFileLock(path);
      if (release) return release;
      await Bun.sleep(poll);
    } while (Date.now() < end);
    throw Error('Snapshot pool lock timed out');
  },
};

/** Port matches #49851 withCapsuleBase; bind repo, repair=null and CapsuleGit at composition time.
 * The callback is synchronous so that predecessor's common-repository fetch lock covers export. */
export interface CapsuleSnapshotSource {
  exportPinned(sha: string, tree: string): Promise<void> | void;
  installDependencies(tree: string): Promise<void> | void;
}
export function warmMirrorSnapshotSource(repo: string, withPinnedBase: <T>(sha: string, ready: () => T) => T): CapsuleSnapshotSource {
  const run = (cmd: string, args: string[], cwd: string) => execFileSync(cmd, args, { cwd, env: process.env, stdio: 'pipe' });
  return {
    exportPinned: (sha, tree) => withPinnedBase(sha, () => {
      const archive = join(dirname(tree), 'source.tar');
      run('git', ['archive', '--format=tar', `--output=${archive}`, sha], repo);
      run('tar', ['-xf', archive, '-C', tree], repo);
      rmSync(archive);
    }),
    installDependencies: tree => { run('bun', ['install', '--frozen-lockfile'], tree); },
  };
}
