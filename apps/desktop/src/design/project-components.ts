// DESIGN-ELEMENT-MENU-COMPONENT — the project's saved components (`<project>/.elanous/design/components/<id>.json` · Git-ignored).
// One reader for both sides: the browser element menu «Save Component» writes here (element-menu-artifacts.ts) and the
// Design home lists them through GET /v1/design/boards (src/nexus/api/design-boards.ts → `components`). Node-only, no Electron.
import { lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import policy from '../../../../graphs/policies/desktop-design-element-menu.yaml';
import type { DesignLayer } from './design-model.js';

export interface ProjectComponent {
  readonly id: string;
  readonly name: string;
  readonly layers: readonly DesignLayer[];
}

/** One row of the Design home's «Project components». */
export interface ProjectComponentRow {
  readonly id: string;
  readonly name: string;
  readonly layerCount: number;
}

/** `<project>/.elanous/<relative>` — every step must be a real folder (no symlink escapes); `create` makes the missing ones. */
export function projectArtifactDirectory(projectRoot: string, relative: string, create: boolean): string {
  let path = resolve(projectRoot);
  if (!lstatSync(path).isDirectory()) throw new Error('Project folder is not a directory');
  for (const part of join(policy.project.state_directory, relative).split(/[/\\]/u)) {
    path = join(path, part);
    if (create) {
      try { mkdirSync(path); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    if (!lstatSync(path).isDirectory()) throw new Error('Design artifact folder is not a directory');
  }
  return path;
}

export function listProjectComponents(projectRoot: string): readonly ProjectComponent[] {
  let folder: string;
  try { folder = projectArtifactDirectory(projectRoot, policy.project.components_directory, false); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return readdirSync(folder, { withFileTypes: true })
    .filter((file) => file.isFile() && file.name.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(join(folder, file.name), 'utf8')) as ProjectComponent)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The Design home's rows: name order, one per saved component. */
export function projectComponentRows(projectRoot: string): ProjectComponentRow[] {
  return listProjectComponents(projectRoot).map((component) => ({
    id: component.id,
    name: component.name,
    layerCount: Array.isArray(component.layers) ? component.layers.length : 0,
  }));
}
