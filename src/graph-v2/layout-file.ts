import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

/**
 * CANVAS-LAYOUT-FILE — `<graph>.layout.yaml` (graph-layout/v1), the canvas coordinate sidecar.
 *
 * Coordinates only: it carries no execution meaning and never enters `graphVersionHash`.
 * `graph: <id>@<irHash first 12>` records which graph version the coordinates were drawn for;
 * a mismatch only marks the layout stale (known node ids keep their coordinates, the rest auto-place).
 * This module stays free of loader imports so the PWA canvas model can use it as is.
 */
export const GRAPH_LAYOUT_API_VERSION = 'elanous.dev/graph-layout/v1';

export interface GraphLayoutNode { readonly x: number; readonly y: number; readonly w?: number; readonly collapsed?: boolean }
export interface GraphLayoutGroup { readonly id: string; readonly label?: string; readonly nodes: readonly string[]; readonly collapsed?: boolean }
export interface GraphLayoutNote { readonly id: string; readonly x: number; readonly y: number; readonly text: string }
export interface GraphLayoutViewport { readonly x: number; readonly y: number; readonly zoom: number }

export interface GraphLayoutFile {
  readonly apiVersion: typeof GRAPH_LAYOUT_API_VERSION;
  /** `<graph id>@<irHash first 12>` — absent only on a client draft the server has not stamped yet. */
  readonly graph?: string;
  readonly nodes: Readonly<Record<string, GraphLayoutNode>>;
  readonly groups?: readonly GraphLayoutGroup[];
  readonly notes?: readonly GraphLayoutNote[];
  readonly viewport?: GraphLayoutViewport;
}

// `<id>@<irHash 12>` (bound) · a bare `<id>` (a client draft before the server stamps it — read as unbound, i.e. stale).
const GRAPH_REF = /^[^@\s]+(?:@[0-9a-f]{12})?$/;
const TOP_KEYS = new Set(['apiVersion', 'graph', 'nodes', 'groups', 'notes', 'viewport']);
/** The first sidecars (graphs API before the contract · #45225) spelled the version `schema: graph-layout/v1` — read, never written. */
const SCHEMA_ALIAS = 'graph-layout/v1';

const isObject = (item: unknown): item is Record<string, unknown> =>
  item !== null && typeof item === 'object' && !Array.isArray(item);
const isNumber = (item: unknown): item is number => typeof item === 'number' && Number.isFinite(item);
function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  if (extra !== undefined) throw new Error(`graph-layout/v1: ${where} has a non-layout key «${extra}»`);
}

/** `<id>@<irHash first 12>` — the binding a stored layout carries. */
export function graphLayoutRef(graphId: string, irHash: string): string {
  return `${graphId}@${irHash.slice(0, 12)}`;
}

/** Parse and validate; anything but coordinates/visual grouping/notes/viewport is rejected. */
export function parseGraphLayoutYaml(source: string): GraphLayoutFile {
  const raw: unknown = parseYaml(source);
  const aliased = isObject(raw) && raw.apiVersion === undefined && raw.schema === SCHEMA_ALIAS;
  const value: unknown = aliased ? (({ schema: _schema, ...rest }) => ({ ...rest, apiVersion: GRAPH_LAYOUT_API_VERSION }))(raw as Record<string, unknown>) : raw;
  if (!isObject(value) || value.apiVersion !== GRAPH_LAYOUT_API_VERSION) {
    throw new Error(`invalid graph-layout document: apiVersion must be ${GRAPH_LAYOUT_API_VERSION}`);
  }
  const unknownTop = Object.keys(value).find((key) => !TOP_KEYS.has(key));
  if (unknownTop !== undefined) throw new Error(`graph-layout/v1: non-layout key «${unknownTop}»`);
  if (value.graph !== undefined && (typeof value.graph !== 'string' || !GRAPH_REF.test(value.graph))) {
    throw new Error('graph-layout/v1: graph must be <id> or <id>@<12 hex>');
  }
  if (!isObject(value.nodes)) throw new Error('graph-layout/v1: nodes must be a map');
  // A null-prototype map: any node id (even `__proto__`) is an own key, never a prototype write.
  const nodes: Record<string, GraphLayoutNode> = Object.create(null) as Record<string, GraphLayoutNode>;
  for (const [id, position] of Object.entries(value.nodes)) {
    if (!id || !isObject(position) || !isNumber(position.x) || !isNumber(position.y)) {
      throw new Error(`invalid graph layout coordinates: ${id}`);
    }
    onlyKeys(position, ['x', 'y', 'w', 'collapsed'], `nodes.${id}`);
    if (position.w !== undefined && (!isNumber(position.w) || position.w <= 0)) throw new Error(`invalid graph layout coordinates: ${id}`);
    if (position.collapsed !== undefined && typeof position.collapsed !== 'boolean') throw new Error(`invalid graph layout coordinates: ${id}`);
    nodes[id] = {
      x: position.x, y: position.y,
      ...(position.w === undefined ? {} : { w: position.w }),
      ...(position.collapsed === undefined ? {} : { collapsed: position.collapsed }),
    };
  }
  let groups: GraphLayoutGroup[] | undefined;
  if (value.groups !== undefined) {
    if (!Array.isArray(value.groups)) throw new Error('graph-layout/v1: groups must be a list');
    groups = value.groups.map((group, index) => {
      if (!isObject(group) || typeof group.id !== 'string' || !Array.isArray(group.nodes)
        || !group.nodes.every((id) => typeof id === 'string')
        || (group.label !== undefined && typeof group.label !== 'string')
        || (group.collapsed !== undefined && typeof group.collapsed !== 'boolean')) {
        throw new Error(`graph-layout/v1: invalid group #${index}`);
      }
      onlyKeys(group, ['id', 'label', 'nodes', 'collapsed'], `groups[${index}]`);
      return {
        id: group.id,
        ...(group.label === undefined ? {} : { label: group.label as string }),
        nodes: group.nodes as string[],
        ...(group.collapsed === undefined ? {} : { collapsed: group.collapsed as boolean }),
      };
    });
  }
  let notes: GraphLayoutNote[] | undefined;
  if (value.notes !== undefined) {
    if (!Array.isArray(value.notes)) throw new Error('graph-layout/v1: notes must be a list');
    notes = value.notes.map((note, index) => {
      if (!isObject(note) || typeof note.id !== 'string' || typeof note.text !== 'string' || !isNumber(note.x) || !isNumber(note.y)) {
        throw new Error(`graph-layout/v1: invalid note #${index}`);
      }
      onlyKeys(note, ['id', 'x', 'y', 'text'], `notes[${index}]`);
      return { id: note.id, x: note.x, y: note.y, text: note.text };
    });
  }
  let viewport: GraphLayoutViewport | undefined;
  if (value.viewport !== undefined) {
    const view = value.viewport;
    if (!isObject(view) || !isNumber(view.x) || !isNumber(view.y) || !isNumber(view.zoom) || view.zoom <= 0) {
      throw new Error('graph-layout/v1: viewport must be {x, y, zoom>0}');
    }
    onlyKeys(view, ['x', 'y', 'zoom'], 'viewport');
    viewport = { x: view.x, y: view.y, zoom: view.zoom };
  }
  return {
    apiVersion: GRAPH_LAYOUT_API_VERSION,
    ...(value.graph === undefined ? {} : { graph: value.graph as string }),
    nodes,
    ...(groups ? { groups } : {}),
    ...(notes ? { notes } : {}),
    ...(viewport ? { viewport } : {}),
  };
}

/** Deterministic text so a coordinate-only save is a small, stable diff: node ids in `order` (e.g. the graph's own
 *  order) first, the rest sorted; without `order`, all sorted. */
export function stringifyGraphLayoutYaml(layout: GraphLayoutFile, order: readonly string[] = []): string {
  const ids = [...order.filter((id) => id in layout.nodes), ...Object.keys(layout.nodes).filter((id) => !order.includes(id)).sort()];
  const nodes = Object.fromEntries(ids.map((id) => [id, layout.nodes[id]]));
  const ordered = {
    apiVersion: GRAPH_LAYOUT_API_VERSION,
    ...(layout.graph === undefined ? {} : { graph: layout.graph }),
    nodes,
    ...(layout.groups?.length ? { groups: layout.groups } : {}),
    ...(layout.notes?.length ? { notes: layout.notes } : {}),
    ...(layout.viewport ? { viewport: layout.viewport } : {}),
  };
  const source = stringifyYaml(ordered);
  parseGraphLayoutYaml(source);
  return source;
}

/** Bind (or re-bind) a layout to the graph version it is stored next to. */
export function stampGraphLayoutYaml(source: string, graphRef: string): string {
  return stringifyGraphLayoutYaml({ ...parseGraphLayoutYaml(source), graph: graphRef });
}

/** True when the layout was drawn for this exact graph version (false = stale or unbound). */
export function graphLayoutMatches(layout: GraphLayoutFile, graphRef: string): boolean {
  return layout.graph === graphRef;
}
