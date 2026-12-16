import { chmodSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { usesPosixModes } from '../platform/private-mode.js';
import { debug } from '../debug/log.js';

export interface PrivateFilesDeps {
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
  realpath?: (path: string) => string;
  readdir?: (path: string) => string[];
  lstat?: (path: string) => { mode: number; uid?: number; isDirectory?: () => boolean; isFile: () => boolean; isSymbolicLink: () => boolean };
  chmod?: (path: string, mode: number) => void;
}

export interface PrivateFilesScan {
  /** Directory to repair, including when only its own mode is loose. */
  configDir: string;
  /** null means there is no directory to repair. */
  dirMode: number | null;
  aclInherited?: boolean;
  manualReason?: string;
  linkedRoot?: boolean;
  loose: { path: string; mode: number }[];
}

export interface PrivateFilesFix {
  dir: { path: string; before: number; after: number } | null;
  files: { path: string; before: number; after: number }[];
}

const PRIVATE_NAME = /^(?:(?:config|secrets|auth|llm-fallback)\.json.*|.*\.bak.*)$/;

/** Resolve an owned state directory link, then inspect only immediate regular files. */
export function scanPrivateFiles(configDir: string, deps: PrivateFilesDeps = {}): PrivateFilesScan {
  const lstat = deps.lstat ?? lstatSync;
  const empty = { configDir, dirMode: null, loose: [] };
  if (deps.exists?.(configDir) === false) return empty;
  let directory: ReturnType<NonNullable<PrivateFilesDeps['lstat']>>;
  try {
    directory = lstat(configDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty;
    throw error;
  }
  const linkedRoot = directory.isSymbolicLink();
  if (linkedRoot) {
    try {
      configDir = (deps.realpath ?? realpathSync)(configDir);
      directory = lstat(configDir);
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        return { ...empty, manualReason: 'The state directory link has no accessible directory target.' };
      }
      throw error;
    }
    if (!directory.isDirectory?.()) return { ...empty, manualReason: 'The state directory link must point to a directory.' };
    if (directory.uid !== process.getuid?.() || directory.uid === undefined) {
      return { ...empty, manualReason: 'The state directory link must point to a directory you own.' };
    }
  }
  if (directory.isFile() || directory.isDirectory?.() === false) {
    return { ...empty, manualReason: 'The state directory path must be a directory.' };
  }
  if (!usesPosixModes(deps.platform)) return { configDir, dirMode: null, loose: [], aclInherited: true };
  const loose: PrivateFilesScan['loose'] = [];
  for (const name of (deps.readdir ?? readdirSync)(configDir).sort()) {
    if (name === '.' || name === '..' || name.includes('/') || name.includes('\\') || !PRIVATE_NAME.test(name)) continue;
    const path = join(configDir, name);
    const stat = lstat(path);
    if (stat.isFile() && !stat.isSymbolicLink() && (stat.mode & 0o044)) loose.push({ path, mode: stat.mode & 0o7777 });
  }
  return { configDir, dirMode: directory.mode & 0o7777, loose, ...(linkedRoot ? { linkedRoot } : {}) };
}

/** Reinspect just before chmod so stale scan modes cannot restore old owner bits. */
export function fixPrivateFiles(scan: PrivateFilesScan, deps: PrivateFilesDeps = {}): PrivateFilesFix {
  const lstat = deps.lstat ?? lstatSync;
  const chmod = deps.chmod ?? chmodSync;
  const dirStat = lstat(scan.configDir);
  if (dirStat.isSymbolicLink() || dirStat.isFile() || (dirStat.isDirectory && !dirStat.isDirectory())) throw new Error('config directory is not a directory');
  if (scan.linkedRoot && dirStat.uid !== process.getuid?.()) throw new Error('The state directory is no longer owned by the current user.');
  if (scan.aclInherited || !usesPosixModes(deps.platform)) return { dir: null, files: [] };
  const dirBefore = dirStat.mode & 0o7777;
  const dir = dirBefore === 0o700 ? null : { path: scan.configDir, before: dirBefore, after: 0o700 };
  if (dir) chmod(dir.path, dir.after);
  const files: PrivateFilesFix['files'] = [];
  for (const entry of scan.loose) {
    const stat = lstat(entry.path);
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    const before = stat.mode & 0o7777;
    const after = before & ~0o077;
    if (after === before) continue;
    chmod(entry.path, after);
    files.push({ path: entry.path, before, after });
  }
  const result = { dir, files };
  debug.log('doctor.private-files', 'fixed', result);
  return result;
}
