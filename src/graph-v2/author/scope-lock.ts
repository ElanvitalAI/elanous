import { parse, stringify } from 'yaml';

const record = (x: unknown): Record<string, any> => x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, any> : {};
const stable = (x: unknown): string => JSON.stringify(x, (_key, value) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);

/** v2 rows carry `id`; the PWA canvas model (legacy shape) carries `node_id`. */
const nodeId = (node: unknown): string => String(record(node).id ?? record(node).node_id);

export function graphItems(yaml: string): Map<string, unknown> {
  const doc = record(parse(yaml));
  const items = new Map<string, unknown>();
  const add = (key: string, value: unknown) => {
    if (items.has(key)) throw new Error(`duplicate graph item: ${key}`);
    items.set(key, value);
  };
  for (const node of Array.isArray(doc.nodes) ? doc.nodes : []) add(`node:${nodeId(node)}`, node);
  for (const edge of Array.isArray(doc.edges) ? doc.edges : []) {
    const e = record(edge);
    if (e.to !== undefined) add(`edge:${e.from}:to:${e.to}`, edge);
    const exits = Object.entries(record(e.map));
    for (const [exit, target] of exits) add(`edge:${e.from}:${exit}:${target}`, { ...e, map: { [exit]: target } });
    if (e.to === undefined && exits.length === 0) add(`edge:${e.from}:<targetless>`, edge);
  }
  for (const section of ['policy', 'allow']) {
    const value = doc[section];
    if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) items.set(section, value);
    else if (value !== undefined) {
      const entries = Object.entries(record(value));
      if (!entries.length) items.set(`${section}:<empty>`, value);
      for (const [key, item] of entries) items.set(`${section}:${key}`, item);
    }
  }
  if (Array.isArray(doc.terminal)) for (const terminal of doc.terminal) add(`terminal:${String(terminal)}`, terminal);
  else if (doc.terminal !== undefined) items.set('terminal', doc.terminal);
  for (const [key, value] of Object.entries(doc)) {
    if (!['nodes', 'edges', 'policy', 'allow', 'terminal'].includes(key)) add(`top:${key}`, value);
  }
  return items;
}

export function diffGraph(base: string | undefined, candidate: string) {
  const before = base ? graphItems(base) : new Map<string, unknown>();
  const after = graphItems(candidate);
  const added: string[] = [], removed: string[] = [], changed: string[] = [];
  for (const [key, value] of before) {
    if (!after.has(key)) removed.push(key);
    else if (stable(value) !== stable(after.get(key))) changed.push(key);
  }
  for (const key of after.keys()) if (!before.has(key)) added.push(key);
  return { added, removed, changed };
}

export interface ScopeCheck {
  pass: boolean;
  /** Items (node · edge exit · policy key · top-level field) the candidate changed outside the selection. */
  outOfScope: number;
  /** First line = «범위 밖 변경 N건»; a renamed boundary exit adds «widen the scope»; then the item keys. */
  reasons: string[];
}

/** A canvas selection becomes a chat chip: node ids ⊕ the YAML slice ⊕ boundary edges (CANVAS-SCOPE-REGEN). */
export interface ScopeChip { readonly nodeIds: readonly string[]; readonly yaml: string; readonly boundaryEdges: readonly unknown[] }

const edgeEnds = (value: unknown): { from?: string; targets: string[] } => {
  const edge = record(value);
  const targets = [...(edge.to === undefined ? [] : [edge.to]), ...Object.values(record(edge.map)),
    ...Object.values(record(edge.branches)).flatMap(list => Array.isArray(list) ? list : []), ...(edge.join === undefined ? [] : [edge.join])];
  return { ...(typeof edge.from === 'string' ? { from: edge.from } : {}), targets: targets.map(String) };
};

/** Shared scope lock: a candidate may change only the selected nodes and the edges that stay inside the selection.
 *  Boundary exits (inside → outside) keep their names — renaming one asks to widen the scope. */
export function checkScope(baseYaml: string, candidateYaml: string, nodeIds: readonly string[]): ScopeCheck {
  try {
    const selected = new Set(nodeIds);
    const diff = diffGraph(baseYaml, candidateYaml);
    const beforeItems = graphItems(baseYaml);
    const afterItems = graphItems(candidateYaml);
    const internal = (value: unknown) => {
      if (value === undefined) return true;
      const { from, targets } = edgeEnds(value);
      return from !== undefined && selected.has(from) && targets.length > 0 && targets.every(target => selected.has(target));
    };
    const boundary = (value: unknown) => {
      const { from, targets } = edgeEnds(value);
      return from !== undefined && selected.has(from) && targets.some(target => !selected.has(target));
    };
    const outside: string[] = [];
    for (const key of [...diff.added, ...diff.removed, ...diff.changed]) {
      if (key.startsWith('node:') && selected.has(key.slice('node:'.length))) continue;
      if (key.startsWith('edge:') && internal(beforeItems.get(key)) && internal(afterItems.get(key))) continue;
      outside.push(key);
    }
    // A boundary exit is «renamed» when a crossing edge loses an exit name and the same from → target gains another.
    const crossing = (keys: string[], items: Map<string, unknown>) => keys.filter(key => key.startsWith('edge:') && boundary(items.get(key)))
      .map(key => { const [, from, exit, target] = key.split(':'); return { from, exit, target }; });
    const lost = crossing(diff.removed, beforeItems), gained = crossing(diff.added, afterItems);
    const boundaryRenamed = lost.some(a => gained.some(b => a.from === b.from && a.target === b.target && a.exit !== b.exit));
    if (!outside.length) return { pass: true, outOfScope: 0, reasons: [] };
    return { pass: false, outOfScope: outside.length, reasons: [`범위 밖 변경 ${outside.length}건`,
      ...(boundaryRenamed ? ['경계 출구 이름은 유지한다 — 바꾸려면 범위를 넓히세요 (widen the scope)'] : []), ...outside] };
  } catch (error) { return { pass: false, outOfScope: 1, reasons: [`범위 검사 실패: ${error instanceof Error ? error.message : String(error)}`] }; }
}

/** Build the chat chip for a canvas selection: the selected node rows, the edges among them and every edge that
 *  crosses the selection boundary (either direction). An unknown or repeated id is refused. */
export function scopeChip(baseYaml: string, nodeIds: readonly string[]): ScopeChip {
  const doc = record(parse(baseYaml));
  if (!Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) throw new Error('scope requires nodes and edges');
  const selected = new Set(nodeIds);
  const nodes = doc.nodes.filter(node => selected.has(nodeId(node)));
  const found = new Set(nodes.map(nodeId));
  if (!selected.size || nodeIds.length !== selected.size || nodes.length !== found.size || found.size !== selected.size) throw new Error('invalid scope selection');
  const touching = (edge: unknown) => { const { from, targets } = edgeEnds(edge); return [from, ...targets].filter((id): id is string => id !== undefined); };
  const internal = doc.edges.filter(edge => touching(edge).every(id => selected.has(id)));
  const boundaryEdges = doc.edges.filter(edge => { const ends = touching(edge); return ends.some(id => selected.has(id)) && ends.some(id => !selected.has(id)); });
  return { nodeIds: [...nodeIds], yaml: stringify({ nodes, edges: [...internal, ...boundaryEdges] }), boundaryEdges };
}

/** Count-only form for callers that report their own error (PWA chat): throws when the YAML cannot be compared. */
export function outsideScopeCount(baseYaml: string, candidateYaml: string, nodeIds: readonly string[]): number {
  scopeChip(baseYaml, nodeIds);
  const check = checkScope(baseYaml, candidateYaml, [...nodeIds]);
  if (!check.pass && check.reasons[0]?.startsWith('범위 검사 실패')) throw new Error(check.reasons[0]);
  return check.outOfScope;
}

/** Order-free JSON for «did this value change» comparisons (PWA step maps). */
export const canonicalScope = (value: unknown): string => stable(value) ?? 'undefined';

/** One line for the author check row. */
export const scopeReason = (check: ScopeCheck): string | undefined =>
  check.pass ? undefined : check.reasons.filter(reason => !/^(node|edge|policy|allow|top|terminal)[:]/.test(reason) && reason !== 'terminal').join(' · ');
