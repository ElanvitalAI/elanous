import { parse as parseYaml } from 'yaml';
import { graphVersionHash, parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { graphLayoutRef } from './layout-file.js';
import { lowerGraphV2 } from './lower.js';

/**
 * CANVAS-LAYOUT-FILE — the `graph:` binding of a layout sidecar, computed server-side
 * (the PWA canvas imports only layout-file.ts). v2 = hash of the lowered IR · v1 = hash of the parsed template.
 * Returns null when the graph does not parse/lower (the sidecar is then stored unbound).
 */
export function graphLayoutRefForSource(source: string, label = '<graph>'): string | null {
  let raw: unknown;
  try { raw = parseYaml(source); } catch { return null; }
  if (raw === null || typeof raw !== 'object') return null;
  const head = raw as { apiVersion?: unknown; graph?: { id?: unknown }; graph_id?: unknown };
  if (head.apiVersion === 'elanous.dev/graph/v2') {
    const lowered = lowerGraphV2(source, { label, warnUnknownWords: true }); // a saved graph keeps its layout
    const id = typeof head.graph?.id === 'string' ? head.graph.id : lowered.template?.graphId;
    return lowered.template && id ? graphLayoutRef(id, graphVersionHash(lowered.template)) : null;
  }
  const parsed = parseGraphTemplateYaml(source, label);
  return parsed.template ? graphLayoutRef(parsed.template.graphId, graphVersionHash(parsed.template)) : null;
}
