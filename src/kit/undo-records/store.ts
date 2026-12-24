import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { dirname, join, normalize, posix, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import ts from 'typescript';
import { sealRecord } from './seal.js';
import type { Current, Measurement, Part } from './assessment.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { nexusRootDir } from '../../nexus/paths.js';
import { withFileLockSync } from '../../storage/file-lock.js';

/** Resolve the instance store and move the legacy directory without copying its key. */
export function undoStoreRoot(): string {
  const root = effectiveInstanceRoot(), current = resolve(root, 'undo-records'), old = resolve(nexusRootDir(), 'undo-records');
  if (current === old) return root;
  mkdirSync(root, { recursive: true });
  return withFileLockSync(join(root, '.undo-records-migration.lock'), () => {
    const stat = (path: string) => { try { return lstatSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; } };
    const before = stat(old), after = stat(current);
    if (before?.isDirectory() && after?.isDirectory()) throw new Error(`Undo records exist in both ${old} and ${current}`);
    if (before?.isDirectory() && !after) {
      renameSync(old, current);
      try { symlinkSync(relative(dirname(old), current), old, 'dir'); }
      catch (error) {
        if (!stat(old)) renameSync(current, old);
        throw error;
      }
    } else if (!before && after?.isDirectory()) {
      mkdirSync(dirname(old), { recursive: true });
      symlinkSync(relative(dirname(old), current), old, 'dir');
    }
    return root;
  }, { breakDeadHolder: true });
}

export type RowParts = { readonly cell: string; readonly row: string; readonly textHash: string; readonly scene: string; readonly parts: readonly Part[]; readonly at: string; readonly replaced?: readonly string[] };
export const rowTextHash = (text: string): string => createHash('sha256').update(text.trim()).digest('hex');

/** True when the text of every part of `before` is still a part of `after`: a list may grow, a promised part may not leave it. */
export const keepsParts = (before: readonly Part[], after: readonly Part[]): boolean => before.every(part => after.some(current => current.text === part.text));

function readLines<T>(path: string): T[] {
  let content: string;
  try { content = readFileSync(path, 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  return content.split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as T);
}

export function readUndoStore(stateRoot: string): { readonly records: readonly Measurement[]; readonly rows: readonly RowParts[] } {
  const dir = join(stateRoot, 'undo-records');
  return { records: readLines<Measurement>(join(dir, 'records.jsonl')), rows: readLines<RowParts>(join(dir, 'rows.jsonl')) };
}

/** Append-only measurement store. Only the measurement door calls this writer, and it seals each record; a remote worker writes nothing and has no key. */
export function writeUndoStore(stateRoot: string, rows: readonly RowParts[], records: readonly Measurement[]): void {
  const dir = join(stateRoot, 'undo-records');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (rows.length) appendFileSync(join(dir, 'rows.jsonl'), rows.map(r => JSON.stringify(sealRecord(stateRoot, r))).join('\n') + '\n', { mode: 0o600 });
  if (records.length) appendFileSync(join(dir, 'records.jsonl'), records.map(r => JSON.stringify(sealRecord(stateRoot, r))).join('\n') + '\n', { mode: 0o600 });
}

/** Hash only committed git objects; uncommitted checkout contents are never evidence. */
export function currentHashes(repo: string, commit: string, scene: string, productFiles: readonly string[], options?: { readonly omitUnreadableProducts?: boolean }): Current {
  if (!/^[a-f0-9]{40,64}$/u.test(commit)) throw new Error('commit must be a full object id');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  const paths = git('ls-tree', '-r', '--name-only', commit).split('\n').filter(Boolean);
  const tracked = new Set(paths);
  const object = (path: string) => {
    if (!tracked.has(path) || path.startsWith('/') || normalize(path).startsWith('..')) throw new Error(`missing git object: ${path}`);
    return execFileSync('git', ['-C', repo, 'show', `${commit}:${path}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  };
  const [world, id, extra] = scene.split('/');
  if (!world || !id || extra || !/^[\w-]+$/u.test(world) || !/^[\w-]+$/u.test(id)) throw new Error(`invalid scene: ${scene}`);
  let matching = '';
  try { matching = git('grep', '-l', '-F', '-e', id, commit, '--', `src/ux-sim/worlds/packs/${world}/`, `src/ux-sim/worlds/sim-world-${world}.yaml`); }
  catch (error) { if ((error as { status?: number }).status !== 1) throw error; }
  const packs = matching.split('\n').filter(Boolean).map(p => p.slice(commit.length + 1)).filter(p => /\.ya?ml$/u.test(p));
  const modules = new Set<string>();
  const sceneFiles: Record<string, string> = {};
  const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
  for (const pack of packs) {
    const data = parse(object(pack).toString('utf8')) as { scenarios?: { id?: string; module?: string }[] } | null;
    for (const row of data?.scenarios ?? []) if (row.id === id && row.module) {
      modules.add(row.module);
      sceneFiles[`${pack}#${id}`] = digest(JSON.stringify(row)); // the settings of this scene, not of its neighbours in the same pack
    }
  }
  if (modules.size !== 1) throw new Error(`scene ${scene}: expected one module, found ${modules.size}`);
  const visit = (path: string): void => {
    if (sceneFiles[path]) return;
    const content = object(path);
    sceneFiles[path] = digest(content);
    const info = ts.preProcessFile(content.toString('utf8'), true, true);
    for (const ref of [...info.importedFiles, ...info.referencedFiles]) {
      if (!ref.fileName.startsWith('.')) continue;
      const target = posix.normalize(posix.join(posix.dirname(path), ref.fileName));
      if (!target.startsWith('src/ux-sim/')) continue;
      const base = /\.[cm]?js$/u.test(target) ? target.replace(/\.[cm]?js$/u, '') : target;
      const choices = [target, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${target}/index.ts`];
      const resolved = choices.find(p => tracked.has(p));
      if (!resolved) throw new Error(`unresolved scene import: ${path} -> ${ref.fileName}`);
      visit(resolved);
    }
  };
  visit([...modules][0]!);
  const product: Record<string, string> = {};
  for (const path of [...new Set(productFiles)].sort()) {
    try { product[path] = digest(object(path)); }
    catch (error) { if (!options?.omitUnreadableProducts) throw error; }
  }
  return { sceneFiles, productFiles: product };
}
