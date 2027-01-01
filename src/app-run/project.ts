import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parse } from 'yaml';

/** Read and validate a project description. This function never starts apps. */
export function readProject(root: string): unknown {
  const document: unknown = parse(readFileSync(resolve(root, 'elanous-project.yaml'), 'utf8'));
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!record(document) || !record(document.apps)) throw new Error('Expected apps mapping');
  const apps = document.apps;
  const definitions = document.values === undefined ? {} : document.values;
  if (!record(definitions)) throw new Error('Expected values mapping');
  const needs = new Map<string, string[]>();
  for (const [name, app] of Object.entries(apps)) {
    if (!record(app) || typeof app.folder !== 'string' || !app.folder || typeof app.kind !== 'string' || !app.kind)
      throw new Error(`Expected folder and kind for app ${name}`);
    const folder = resolve(root, app.folder);
    const rel = relative(resolve(root), folder);
    if (isAbsolute(app.folder) || rel === '..' || rel.startsWith('..' + sep)) throw new Error(`Invalid folder for app ${name}: ${app.folder}`);
    try { if (!statSync(folder).isDirectory()) throw new Error('not directory'); }
    catch { throw new Error(`Missing app ${name}: ${app.folder}`); }
    if (!Array.isArray(app.needs) || !app.needs.every(item => typeof item === 'string')) throw new Error(`Expected needs list for app ${name}`);
    if (!Array.isArray(app.values) || !app.values.every(item => typeof item === 'string')) throw new Error(`Expected values list for app ${name}`);
    for (const value of app.values as string[]) {
      if (!Object.hasOwn(definitions, value) || definitions[value] === null || definitions[value] === undefined)
        throw new Error(`Value ${value} used by ${name} has no definition`);
    }
    needs.set(name, app.needs as string[]);
  }
  const visited = new Set<string>();
  const active = new Set<string>();
  function visit(name: string): void {
    if (active.has(name)) throw new Error(`Dependency cycle at ${name}`);
    if (visited.has(name)) return;
    const deps = needs.get(name);
    if (!deps) throw new Error(`Missing app ${name} in dependencies`);
    active.add(name);
    for (const dep of deps) visit(dep);
    active.delete(name);
    visited.add(name);
  }
  for (const name of needs.keys()) visit(name);
  return document;
}
