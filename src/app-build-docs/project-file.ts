import { randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Document, isMap, isScalar, isSeq, parseDocument } from 'yaml';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type ObjectValue = { [key: string]: Json };
const object = (value: unknown): value is ObjectValue => !!value && typeof value === 'object' && !Array.isArray(value);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const strings = (value: unknown, label: string): string[] => {
  if (!Array.isArray(value) || !value.every(v => typeof v === 'string' && v.length > 0) || new Set(value).size !== value.length)
    throw new Error(`Expected unique string list for ${label}`);
  return value as string[];
};

/** Convert explicitly planned app nodes and edges; never infer missing app kinds or folders. */
function projectFromArchitecture(input: unknown): ObjectValue {
  if (!object(input) || !Array.isArray(input.nodes) || !Array.isArray(input.edges)) throw new Error('Expected architecture nodes and edges');
  const apps: ObjectValue = {};
  const names = new Map<string, string>();
  for (const node of input.nodes) {
    if (!object(node) || typeof node.id !== 'string' || typeof node.name !== 'string' || !node.id || !node.name || node.name.includes('.') ||
      typeof node.kind !== 'string' || !['page', 'service', 'worker', 'job'].includes(node.kind) || typeof node.folder !== 'string' || !node.folder)
      throw new Error('Expected app node id, name, kind and folder');
    if (names.has(node.id) || Object.hasOwn(apps, node.name)) throw new Error(`Duplicate app ${node.name}`);
    names.set(node.id, node.name);
    Object.defineProperty(apps, node.name, { value: { folder: node.folder, kind: node.kind, needs: [], values: strings(node.values, `${node.name}.values`) }, enumerable: true, writable: true, configurable: true });
  }
  for (const edge of input.edges) {
    if (!object(edge) || typeof edge.from !== 'string' || typeof edge.to !== 'string' || !names.has(edge.from) || !names.has(edge.to))
      throw new Error('Expected edge with existing from and to app ids');
    const needs = (apps[names.get(edge.from)!] as ObjectValue).needs as string[];
    const dependency = names.get(edge.to)!;
    if (needs.includes(dependency)) throw new Error(`Duplicate dependency ${dependency}`);
    needs.push(dependency);
  }
  const order: string[] = [];
  const active = new Set<string>();
  const visit = (name: string) => {
    if (active.has(name)) throw new Error(`Dependency cycle at ${name}`);
    if (order.includes(name)) return;
    active.add(name);
    for (const dep of (apps[name] as ObjectValue).needs as string[]) visit(dep);
    active.delete(name);
    order.push(name);
  };
  for (const name of Object.keys(apps)) visit(name);
  if (input.data !== undefined && !object(input.data)) throw new Error('Expected data mapping');
  if (input.values !== undefined && !object(input.values)) throw new Error('Expected values mapping');
  return { apps, data: input.data ?? {}, values: input.values ?? {}, order };
}

/** Three-way reconciliation: only change architecture-owned fields that still match the last write. */
function reconcile(old: Json | undefined, current: Json | undefined, next: Json | undefined, path: string, changes: string[], conflicts: string[]): Json | undefined {
  if (equal(old, next)) return current;
  if (equal(current, next)) return current;
  if (path && equal(current, old)) { changes.push(path); return next; }
  if (object(old) && object(current) && object(next)) {
    const result: ObjectValue = { ...current };
    for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
      const value = reconcile(old[key], current[key], next[key], path ? `${path}.${key}` : key, changes, conflicts);
      if (value === undefined) delete result[key];
      else Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true });
    }
    return result;
  }
  // Retain independently added manual names while applying architectural list changes.
  if (path.endsWith('.values') && Array.isArray(old) && Array.isArray(current) && Array.isArray(next) &&
      [...old, ...current, ...next].every(v => typeof v === 'string')) {
    const removedByPerson = old.filter(v => !current.includes(v));
    if (removedByPerson.some(v => next.includes(v))) { conflicts.push(path); return current; }
    changes.push(path);
    return [...next, ...current.filter(v => !old.includes(v) && !next.includes(v))];
  }
  conflicts.push(path);
  return current;
}

export interface ProjectWriteResult { changes: string[]; conflicts: string[] }

/** Atomically update the project file using its embedded previous architecture snapshot. */
export function writeProjectFromArchitecture(root: string): ProjectWriteResult {
  const path = join(root, 'elanous-project.yaml');
  const lock = join(root, '.elanous-project.lock');
  // A second process fails closed rather than interleaving read/modify/write transactions.
  const fd = openSync(lock, 'wx', 0o600);
  let temp: string | undefined;
  try {
    const architecture: unknown = JSON.parse(readFileSync(join(root, 'docs', 'architecture.json'), 'utf8'));
    const next = projectFromArchitecture(architecture);
    let text: string | undefined;
    try { text = readFileSync(path, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const doc = text === undefined ? new Document({}) : parseDocument(text);
    if (doc.errors.length || !isMap(doc.contents)) throw new Error('Expected valid project YAML mapping');
    const current: unknown = doc.toJS();
    if (!object(current)) throw new Error('Expected project mapping');
    const baseline = current['x-elanous-architecture'];
    if (text !== undefined && !object(baseline)) throw new Error('Existing project has no architecture baseline; refusing to overwrite');
    const old = (baseline ?? {}) as ObjectValue;
    const changes: string[] = [];
    const conflicts: string[] = [];
    // A person's kind must not silently disagree with the architecture, even on a no-op write.
    if (object(current.apps) && object(next.apps)) for (const [name, app] of Object.entries(next.apps)) {
      const present = current.apps[name];
      const previousApps = object(baseline) && object(baseline.apps) ? baseline.apps : undefined;
      const previous = previousApps?.[name];
      if (object(app) && object(present) && present.kind !== app.kind && (!object(previous) || present.kind !== previous.kind))
        conflicts.push(`apps.${name}.kind: project=${String(present.kind)}, architecture=${String(app.kind)}`);
    }
    if (conflicts.length) return { changes, conflicts };
    const merged = reconcile(old, Object.fromEntries(Object.entries(current).filter(([key]) => key !== 'x-elanous-architecture')) as ObjectValue, next, '', changes, conflicts) as ObjectValue;
    if (conflicts.length) return { changes: [], conflicts };
    if (!changes.length && equal(old, next)) return { changes, conflicts };
    // Set individual leaves to retain YAML comments and formatting on unchanged nodes.
    for (const change of changes) {
      const keys = change.split('.');
      let value: Json | undefined = merged;
      for (const key of keys) value = object(value) ? value[key] : undefined;
      const existing = doc.getIn(keys, true);
      if (Array.isArray(value) && isSeq(existing) && value.every(item => typeof item === 'string') &&
          existing.items.every(item => isScalar(item) && typeof item.value === 'string')) {
        const nodes = new Map(existing.items.map(item => [isScalar(item) ? item.value : undefined, item]));
        existing.items = value.map(item => nodes.get(item) ?? doc.createNode(item));
      } else if (value === undefined) doc.deleteIn(keys);
      else doc.setIn(keys, value);
    }
    doc.set('x-elanous-architecture', next);
    temp = join(root, `.elanous-project-${randomUUID()}.tmp`);
    writeFileSync(temp, doc.toString(), { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
    temp = undefined;
    return { changes, conflicts };
  } finally {
    if (temp) rmSync(temp, { force: true });
    closeSync(fd);
    rmSync(lock, { force: true });
  }
}
