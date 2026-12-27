import { lstatSync, realpathSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, isAbsolute, resolve, win32 } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { openToOthers, usesPosixModes } from './private-mode.js';

export interface CredentialFileOptions {
  platform?: NodeJS.Platform;
  configDir?: string;
  profile?: string;
  realpath?: (path: string) => string;
}

/** Compare canonical descendants only. A missing config directory cannot grant access. */
export function inWindowsCredentialRoot(path: string, options: CredentialFileOptions): boolean {
  const canonical = options.realpath ?? realpathSync;
  const file = canonical(path);
  return [options.profile ?? homedir(), options.configDir ?? getElanousConfigDir()].some(root => {
    try {
      const relative = win32.relative(canonical(root), file);
      return !!relative && relative !== '..' && !relative.startsWith('..\\') && !win32.isAbsolute(relative);
    } catch { return false; }
  });
}

type OwnOnly = Pick<CredentialFileOptions, 'platform' | 'profile' | 'realpath'>;

/** Windows gives every file the same permission number; there the person's own profile folder is what keeps others out. */
function inOwnProfile(path: string, options: OwnOnly): boolean {
  const profile = options.profile ?? homedir();
  return inWindowsCredentialRoot(path, { profile, configDir: profile, realpath: options.realpath });
}

/** May nobody else write in this folder? The caller has checked that it is a folder of its own and no link. */
export function folderOnlyOwnerWrites(path: string, mode: number, options: OwnOnly = {}): boolean {
  return usesPosixModes(options.platform) ? (mode & 0o022) === 0 : inOwnProfile(path, options);
}

/** May nobody else read this file? The caller has checked that it is a regular file and no link. */
export function fileOnlyOwnerReads(path: string, mode: number, options: OwnOnly = {}): boolean {
  return usesPosixModes(options.platform) ? !openToOthers(mode, options.platform) : inOwnProfile(path, options);
}

// lstat identifies junctions and symlinks. Check other reparse tags on the native host too.
// Keep the binding for the process lifetime: a policy reload checks each ancestor repeatedly.
let getFileAttributes: ((path: Buffer) => number) | undefined;
function hasReparsePoint(path: string): boolean {
  if (platform() !== 'win32') return false;
  if (!getFileAttributes) {
    const windows = process.env.SystemRoot;
    if (!windows || !win32.isAbsolute(windows)) return true;
    const { dlopen } = require('bun:ffi') as typeof import('bun:ffi');
    const kernel = dlopen(win32.join(windows, 'System32', 'kernel32.dll'), {
      GetFileAttributesW: { args: ['buffer'], returns: 'u32' },
    });
    getFileAttributes = buffer => kernel.symbols.GetFileAttributesW(buffer);
  }
  const attributes = getFileAttributes(Buffer.from(path + '\0', 'utf16le'));
  // INVALID_FILE_ATTRIBUTES also has FILE_ATTRIBUTE_REPARSE_POINT set.
  return (attributes & 0x400) !== 0;
}

type PolicyPathOptions = Pick<CredentialFileOptions, 'platform' | 'realpath'>;

export function isCanonicalPolicyPath(path: string, options: PolicyPathOptions = {}): boolean {
  if ((options.platform ?? process.platform) !== 'win32') return realpathSync(path) === path;
  return win32.relative((options.realpath ?? realpathSync.native)(path), path) === '';
}

/** Relay policy cannot opt into an arbitrary config root outside the user's profile. */
export function privateWindowsPolicyParent(parent: string, profile = process.env.USERPROFILE, options: PolicyPathOptions = {}): boolean {
  if (!profile || !isAbsolute(profile) || !isAbsolute(parent)) return false;
  const root = resolve(profile);
  if (dirname(root) === root || !isCanonicalPolicyPath(parent, options) ||
      !inWindowsCredentialRoot(parent, { profile: root, configDir: root, realpath: options.realpath })) return false;
  for (let dir = parent; ; dir = dirname(dir)) {
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || hasReparsePoint(dir)) return false;
    if (dir === root || (platform() === 'win32' && !win32.relative(root, dir))) return true;
    if (dirname(dir) === dir) return false;
  }
}

export function windowsPolicyFile(path: string) {
  if (!privateWindowsPolicyParent(dirname(path))) throw new Error('relay policy parent refused');
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || hasReparsePoint(path))
    throw new Error('relay policy file metadata refused');
  return stat;
}
