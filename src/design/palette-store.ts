import { spawnSync } from 'node:child_process';
import { constants, closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { parsePaletteHex } from './design-tokens.js';

export type PaletteScope = { readonly kind: 'user' } | { readonly kind: 'project'; readonly projectRoot: string };
export type PaletteRoles = Readonly<Record<'primary' | 'secondary' | 'accent' | 'surface' | 'text', string>>;
export interface SavedPalette { readonly name: string; readonly roles: PaletteRoles }
const roleNames = ['primary', 'secondary', 'accent', 'surface', 'text'] as const;

function destination(scope: PaletteScope): string {
  if (scope.kind === 'user') return join(resolve(elanousStateRoot()), 'design', 'palettes.json');
  if (scope.kind !== 'project' || !scope.projectRoot || !lstatSync(scope.projectRoot).isDirectory()) throw new Error('Invalid project root.');
  return join(resolve(scope.projectRoot), '.elanous', 'design', 'palettes.json');
}

// Reject symlinks at every existing component, including the root and the file.
function noSymlinks(path: string): void {
  const parts = resolve(path).split(sep);
  let current: string = sep;
  for (const part of parts.filter(Boolean)) {
    current = join(current, part);
    try { if (lstatSync(current).isSymbolicLink()) throw new Error(`Symlink refused: ${current}`); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}

function ensureGitSafe(path: string): void {
  // ls-files --error-unmatch returns 1 for an untracked path; all other failures are unsafe.
  let dir = dirname(path);
  while (true) { try { lstatSync(dir); break; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; dir = dirname(dir); } }
  const probe = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (probe.error) throw probe.error;
  if (probe.status !== 0) {
    if (probe.status === 128 && probe.stderr.includes('not a git repository')) return;
    throw new Error('Could not verify Git repository.');
  }
  const root = probe.stdout.trim();
  const tracked = spawnSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', path], { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' });
  if (tracked.error || tracked.status === null || tracked.status > 1) throw new Error('Could not verify Git index.');
  if (tracked.status === 0) throw new Error('Tracked palette destination refused.');
}

function validate(name: string, roles: PaletteRoles): SavedPalette {
  if (typeof name !== 'string' || !name.trim() || name.length > 120 || !roles || typeof roles !== 'object') throw new Error('Invalid palette.');
  const result = {} as Record<typeof roleNames[number], string>;
  for (const key of roleNames) {
    const value = roles[key];
    if (typeof value !== 'string' || !parsePaletteHex(value)) throw new Error(`Invalid palette role: ${key}`);
    result[key] = value;
  }
  return { name: name.trim(), roles: result };
}

export function loadPalettes(scope: PaletteScope): readonly SavedPalette[] {
  const path = destination(scope); noSymlinks(path);
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error('Invalid palette store.');
  return data.map((item) => validate(item.name, item.roles));
}

export function savePalette(scope: PaletteScope, name: string, roles: PaletteRoles): void {
  const item = validate(name, roles);
  const path = destination(scope); noSymlinks(path); ensureGitSafe(path);
  const palettes = loadPalettes(scope).filter((old) => old.name !== item.name);
  palettes.push(item);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  noSymlinks(path); ensureGitSafe(path);
  const temp = join(dirname(path), `.palettes-${randomUUID()}.tmp`);
  // The temporary file is subject to the same Git safety requirement.
  ensureGitSafe(temp);
  let fd: number | undefined;
  try {
    fd = openSync(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    writeFileSync(fd, `${JSON.stringify(palettes, null, 2)}\n`);
    closeSync(fd); fd = undefined;
    noSymlinks(path); ensureGitSafe(path);
    renameSync(temp, path);
  } finally { if (fd !== undefined) closeSync(fd); try { unlinkSync(temp); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } }
}
