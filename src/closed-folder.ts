import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Code that is never published: paid studios and the services we run (12-25). Published code reaches it only through loadClosedPart. */
export const CLOSED_FOLDER = 'proprietary';

/** The part `proprietary/<name>.ts`, or null in a copy without it (public repository, npm, desktop): then that feature is not there. */
export async function loadClosedPart<T>(name: string, root = resolve(import.meta.dir, '..')): Promise<T | null> {
  if (!/^[\w-]+(?:\/[\w-]+)*$/.test(name)) throw new Error(`not a part name: ${name}`);
  const file = join(root, CLOSED_FOLDER, `${name}.ts`);
  // A part that is there but does not load is an error, never «not there».
  return statSync(file, { throwIfNoEntry: false }) ? await import(file) as T : null;
}

/** Every part of this copy. The compiled CLI is built with them: a file it reads from disk cannot import what is compiled in (bun 1.5). */
export function closedParts(root: string): string[] {
  const at = join(root, CLOSED_FOLDER);
  if (!existsSync(at)) return [];
  return (readdirSync(at, { recursive: true }) as string[]).map((name) => name.replaceAll('\\', '/'))
    .filter((name) => /\.ts$/.test(name) && !/\.(?:test|d)\.ts$/.test(name)).map((name) => `${CLOSED_FOLDER}/${name}`).sort();
}

/** Names of a finished package or list that come from the closed folder, at any depth. */
export function closedNames(names: readonly string[]): string[] {
  return names.filter((name) => name.split(/[\\/]/).includes(CLOSED_FOLDER));
}

const NAMES_IT = new RegExp(`['"\`]\\.{1,2}/(?:[^'"\`\\n]*/)?${CLOSED_FOLDER}/[^'"\`\\n]*['"\`]`);
const CODE = /\.[cm]?[jt]sx?$/;
/** Tests and scenes may read it: they are dropped from the public copy with it, and no app bundles them. */
const CHECKING = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)src\/ux-sim\//;

/** Published source that names a file of the closed folder: a bundler would pull that file into the app. */
export function closedCallers(files: readonly string[], read: (file: string) => string): string[] {
  return files.filter((file) => CODE.test(file) && closedNames([file]).length === 0 && NAMES_IT.test(read(file)));
}

/** Before an app is bundled: stop when source that can end up in it names the closed folder. */
export function assertAppSourceOpen(root: string, folders = ['src', 'apps', 'packages']): void {
  const files: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(join(root, at), { withFileTypes: true })) {
      if (/^(?:node_modules|dist|out|vendor|\..*)$/.test(entry.name)) continue;
      const path = `${at}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && CODE.test(path) && !CHECKING.test(path)) files.push(path);
    }
  };
  for (const folder of folders) if (existsSync(join(root, folder))) walk(folder);
  const callers = closedCallers(files, (file) => readFileSync(join(root, file), 'utf8'));
  if (callers.length) throw new Error(`${CLOSED_FOLDER}/ never ships, but the app source names it: ${callers.join(', ')} — call loadClosedPart instead`);
}
