import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

type Kind = 'task' | 'milestone';
type Source = { file: string; sheet: string | null; row: number };
type Claim = { id: string; kind: Kind; predecessors: string[]; source: Source };
type Edge = { key: number; dependent: string; predecessor: string; sources: Record<string, Source[]> };

interface RelationPolicy {
  max_depth: number;
  headers: { id: string[]; depends: string[] };
  markdown: Record<Kind, string>;
}

let policy: RelationPolicy | undefined;
function relationPolicy(): RelationPolicy {
  return policy ??= parse(readFileSync(new URL('../../graphs/policies/project-relations.yaml', import.meta.url), 'utf8')) as RelationPolicy;
}

export const maxRelationDepth = () => relationPolicy().max_depth;
const normalize = (text: string) => text.trim().toUpperCase();

export function sheetClaims(file: string, sheet: string, rows: string[][], firstRow: number): Claim[] {
  const { headers } = relationPolicy();
  const ids = headers.id.map(normalize);
  const depends = headers.depends.map(normalize);
  for (const [index, row] of rows.entries()) {
    const idColumn = row.findIndex((cell) => ids.includes(normalize(cell)));
    const depColumn = row.findIndex((cell) => depends.includes(normalize(cell)));
    if (idColumn < 0 || depColumn < 0 || idColumn === depColumn) continue;
    return rows.slice(index + 1).flatMap((cells, offset) => {
      const id = normalize(cells[idColumn] ?? '');
      const predecessors = (cells[depColumn] ?? '').split(',').map(normalize).filter(Boolean);
      return id ? [{ id, kind: 'task', predecessors, source: { file, sheet, row: firstRow + index + offset + 1 } }] : [];
    });
  }
  return [];
}

export function markdownClaims(file: string, text: string): Claim[] {
  const patterns = Object.entries(relationPolicy().markdown).map(([kind, pattern]) => ({
    kind: kind as Kind, regex: new RegExp(pattern, 'u'),
  }));
  return text.split(/\r?\n/).flatMap((line, index) => {
    for (const { kind, regex } of patterns) {
      const match = regex.exec(line);
      if (match) return [{ id: normalize(match[1]!), kind, predecessors: [normalize(match[2]!)],
        source: { file, sheet: null, row: index + 1 } }];
    }
    return [];
  });
}

export function ensureProjectRelationTables(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS project_relation_nodes (
    domain TEXT NOT NULL, entry TEXT NOT NULL, file_key TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL,
    PRIMARY KEY (domain, entry, file_key, id, kind)
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS project_relation_edges (
    key INTEGER PRIMARY KEY, domain TEXT NOT NULL, dependent TEXT NOT NULL, predecessor TEXT NOT NULL,
    sources TEXT NOT NULL, valid_at TEXT NOT NULL, invalid_at TEXT
  )`);
  db.run(`CREATE UNIQUE INDEX IF NOT EXISTS project_relation_active
    ON project_relation_edges(domain, dependent, predecessor) WHERE invalid_at IS NULL`);
}

function activeEdges(db: Database, domain: string): Edge[] {
  return db.query(`SELECT key, dependent, predecessor, sources FROM project_relation_edges
    WHERE domain = ? AND invalid_at IS NULL ORDER BY dependent, predecessor`)
    .all(domain).map((row) => {
      const edge = row as Omit<Edge, 'sources'> & { sources: string };
      return { ...edge, sources: JSON.parse(edge.sources) as Edge['sources'] };
    });
}

/** Replace one file's assertions, or retire all assertions belonging to a removed entry. */
export function reconcileProjectRelations(
  db: Database, domain: string, entry: string, fileKey: string | undefined, claims: Claim[], at: string,
): void {
  const sourceKey = JSON.stringify([entry, fileKey]);
  const pair = (dependent: string, predecessor: string) => JSON.stringify([dependent, predecessor]);
  const desired = new Map<string, Source[]>();
  for (const { id, predecessors, source } of claims) {
    for (const predecessor of new Set(predecessors)) {
      const key = pair(id, predecessor);
      const sources = desired.get(key) ?? [];
      sources.push(source);
      desired.set(key, sources);
    }
  }
  db.run(`DELETE FROM project_relation_nodes WHERE domain = ? AND entry = ? AND (? IS NULL OR file_key = ?)`,
    [domain, entry, fileKey ?? null, fileKey ?? null]);
  for (const { id, kind } of claims) db.run('INSERT OR IGNORE INTO project_relation_nodes VALUES (?, ?, ?, ?, ?)',
    [domain, entry, fileKey!, id, kind]);

  const insert = db.prepare(`INSERT INTO project_relation_edges(domain, dependent, predecessor, sources, valid_at)
    VALUES (?, ?, ?, ?, ?)`);
  for (const edge of activeEdges(db, domain)) {
    const key = pair(edge.dependent, edge.predecessor);
    const next = { ...edge.sources };
    for (const source of Object.keys(next)) {
      if (source === sourceKey || (fileKey === undefined && JSON.parse(source)[0] === entry)) delete next[source];
    }
    const sources = desired.get(key);
    if (sources) next[sourceKey] = sources;
    desired.delete(key);
    const ordered = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
    if (JSON.stringify(ordered) === JSON.stringify(edge.sources)) continue;
    db.run('UPDATE project_relation_edges SET invalid_at = ? WHERE key = ?', [at, edge.key]);
    if (Object.keys(ordered).length) insert.run(domain, edge.dependent, edge.predecessor, JSON.stringify(ordered), at);
  }
  for (const [key, sources] of desired) {
    const [dependent, predecessor] = JSON.parse(key) as [string, string];
    insert.run(domain, dependent, predecessor, JSON.stringify({ [sourceKey]: sources }), at);
  }
}

export type RelationDirection = 'upstream' | 'downstream';

export function projectRelationPaths(db: Database, domain: string, from: string, direction: RelationDirection, depth: number) {
  const nodes = new Map<string, Kind>();
  for (const { id, kind } of db.query<{ id: string; kind: Kind }, [string]>(
    'SELECT id, kind FROM project_relation_nodes WHERE domain = ?',
  ).all(domain)) {
    if (kind === 'milestone' || !nodes.has(id)) nodes.set(id, kind);
  }
  const adjacent = new Map<string, Array<{ id: string; sources: Source[] }>>();
  for (const { dependent, predecessor, sources } of activeEdges(db, domain)) {
    const [start, end] = direction === 'downstream' ? [predecessor, dependent] : [dependent, predecessor];
    const edges = adjacent.get(start) ?? [];
    edges.push({ id: end, sources: Object.values(sources).flat() });
    adjacent.set(start, edges);
  }
  const root = normalize(from);
  const queue = [{ id: root, path: [root], provenance: [] as Source[][] }];
  const seen = new Set([root]);
  const traversed = new Map<string, string[]>();
  const indegree = new Map<string, number>([[root, 0]]);
  const dangling = new Map<string, Source[]>();
  for (const node of queue) {
    if (node.path.length > depth) continue;
    for (const edge of adjacent.get(node.id) ?? []) {
      const unknown = !nodes.has(node.id) ? node.id : !nodes.has(edge.id) ? edge.id : undefined;
      if (unknown) dangling.set(unknown, [...(dangling.get(unknown) ?? []), ...edge.sources]);
      const next = traversed.get(node.id) ?? [];
      next.push(edge.id);
      traversed.set(node.id, next);
      indegree.set(edge.id, (indegree.get(edge.id) ?? 0) + 1);
      if (seen.has(edge.id)) continue;
      seen.add(edge.id);
      queue.push({ id: edge.id, path: [...node.path, edge.id], provenance: [...node.provenance, edge.sources] });
    }
  }
  // A second path to a node can form a diamond. Only a directed cycle survives topological removal.
  const acyclic = [...indegree].filter(([, count]) => count === 0).map(([id]) => id);
  for (const id of acyclic) {
    for (const next of traversed.get(id) ?? []) {
      const count = indegree.get(next)! - 1;
      indegree.set(next, count);
      if (count === 0) acyclic.push(next);
    }
  }
  return {
    rows: queue.slice(1).map((node) => ({ ...node, kind: nodes.get(node.id) ?? 'unknown' })),
    cycle: acyclic.length < indegree.size, dangling: [...dangling].map(([id, sources]) => ({ id, sources })),
  };
}
