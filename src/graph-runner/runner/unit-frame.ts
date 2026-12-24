// Unit frames (WEAVE-ORGAN-NODE · WEAVE-ELAN-NODE): a resolver branch (`organ:` · `elan:`) turns its call into a one-node component
// unit whose shape lives in a YAML frame (graph_id prefix · entry node · exits · contract). This file is the shared part: read the
// frame, fill the entry node's input, and write the synthesized unit content-addressed (the child runGraph needs a real file and a
// recipes.yaml beside it) into a cache dir outside the repo.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';
import type { ResolvedGraphUnit } from '../../self-implement/graph-unit-resolver.js';

export interface UnitFrame {
  /** The contract major a weave may call (`<branch>:<id>@1` · `@^1`). */
  readonly boundaryMajor: number;
  readonly graphIdPrefix: string;
  /** Every other top-level number of the frame (e.g. tick_every_ms) by its YAML key. */
  readonly numbers: Readonly<Record<string, number>>;
  /** The frame as a graph document (version · entry_node · terminal_nodes · unit · nodes · edges). */
  readonly graph: Readonly<Record<string, unknown>>;
}

const cache = new Map<string, UnitFrame>();
const FRAME_KEYS = ['version', 'entry_node', 'terminal_nodes', 'unit', 'nodes', 'edges'];

export function loadUnitFrame(path: string): UnitFrame {
  const hit = cache.get(path);
  if (hit) return hit;
  const raw = readGraphFile(path) as Record<string, unknown>;
  const { boundary_major: major, graph_id_prefix: prefix } = raw;
  if (typeof major !== 'number' || !Number.isSafeInteger(major) || typeof prefix !== 'string' || !prefix)
    throw new Error(`unit frame invalid: ${path} (boundary_major · graph_id_prefix)`);
  const numbers = Object.fromEntries(Object.entries(raw).filter(([k, v]) => !FRAME_KEYS.includes(k) && k !== 'boundary_major' && typeof v === 'number')) as Record<string, number>;
  const graph = Object.fromEntries(Object.entries(raw).filter(([k]) => FRAME_KEYS.includes(k)));
  const frame = { boundaryMajor: major, graphIdPrefix: prefix, numbers, graph };
  cache.set(path, frame);
  return frame;
}

/** The frame filled for one callee: graph_id = prefix ⊕ id · the entry node gets `input`. `salt` (the callee's own file text)
 *  joins the hash so an edit between load and call is caught as «unit source changed». Throws `<what> unit refused: …`. */
export function materializeFrameUnit(frame: UnitFrame, id: string, input: Readonly<Record<string, unknown>>, salt: string, labelPath: string, what: string, call: string): ResolvedGraphUnit {
  const graphId = `${frame.graphIdPrefix}${id}`;
  const entry = frame.graph.entry_node;
  const nodes = (Array.isArray(frame.graph.nodes) ? frame.graph.nodes : []) as Array<Record<string, unknown>>;
  const source = stringifyYaml({ graph_id: graphId, ...frame.graph, nodes: nodes.map(n => (n.node_id === entry ? { ...n, input } : n)) });
  const lowered = parseGraphTemplateYaml(source, labelPath);
  if (!lowered.template || lowered.errors.length) throw new Error(`${what} unit refused: ${call} — ${lowered.errors.map(e => e.message).join('; ')}`);
  const hash = createHash('sha256').update(source).update('\0').update(salt).digest('hex');
  const dir = join(tmpdir(), 'elanous-weave-units', `${graphId}-${hash.slice(0, 16)}`);
  const path = join(dir, `${graphId}.yaml`);
  if (!existsSync(path) || readFileSync(path, 'utf8') !== source) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
    writeFileSync(path, source);
  }
  return { path, template: lowered.template, source, hash, definition: 'component' };
}
