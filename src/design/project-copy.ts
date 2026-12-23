import { cpSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createDesignStore } from './design-store.js';
import { createProject } from '../project/project-store.js';

/** Names are folder names, not paths. A suffix is always chosen without replacing an existing entry. */
export function nextProjectCopyName(name: string, existing: readonly string[]): string {
  if (!name || name !== name.trim() || name === '.' || name === '..' || /[\\/\x00-\x1f]/u.test(name) || name.length > 70) throw new Error('Invalid project name');
  const used = new Set(existing.map(x => x.toLocaleLowerCase()));
  if (!used.has(name.toLocaleLowerCase())) return name;
  let n = 2;
  while (used.has(`${name} (${n})`.toLocaleLowerCase())) n++;
  return `${name} (${n})`;
}

/** Copy only the design boards and the project's selected system, never arbitrary project files. */
export function copyDesignProject(sourceRoot: string, destinationParent: string, name: string): { projectRoot: string; projectId: string } {
  const source = resolve(sourceRoot);
  const parent = resolve(destinationParent);
  // Refuse malformed or unreadable boards before reserving a destination.
  const store = createDesignStore({ projectRoot: source });
  const boards = store.listBoards().map(row => {
    const board = store.loadBoard(row.id);
    if (!board) throw new Error('Could not read board');
    return board;
  });
  let chosen: string;
  let projectRoot: string;
  for (;;) {
    chosen = nextProjectCopyName(name, readdirSync(parent));
    projectRoot = join(parent, chosen);
    try { mkdirSync(projectRoot, { mode: 0o700 }); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  // Selected system files are conventional design artifacts; reject links instead of sharing state.
  for (const file of ['DESIGN.md', 'tokens.css']) {
    // Older projects keep the selected system in design/system; copies live in the private design store.
    let from = join(source, '.elanous/design/system', file);
    try { lstatSync(from); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      from = join(source, 'design/system', file);
    }
    let stat;
    try { stat = lstatSync(from); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    if (!stat.isFile()) throw new Error('Invalid design system file');
    const to = join(projectRoot, '.elanous/design/system', file);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, { errorOnExist: true, force: false });
  }
  const created = createProject({ name: chosen, primaryFolder: projectRoot });
  const target = createDesignStore({ projectRoot });
  for (const board of boards) target.saveBoard({ ...board, projectId: created.id });
  return { projectRoot, projectId: created.id };
}
