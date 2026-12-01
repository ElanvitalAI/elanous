// kit/writer-seat · live — the writer rules as the land graph reads them (graphs/loop-agents/land-steward/policies.yaml
// `incident:` · writer_line · branch_owners · owner_fallback). Unreadable pack → the defaults (no branch rule · fallback DSP):
// a question still reaches the cell's writer / owner / the assigner, never a placeholder.
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { landPolicyPath } from '../../land-graph/lane-order.js';
import { parseWriterRules, type WriterRules } from './index.js';

export function liveWriterRules(path = landPolicyPath()): WriterRules {
  try {
    const doc = existsSync(path) ? parse(readFileSync(path, 'utf8')) as { incident?: unknown } | null : null;
    return parseWriterRules(doc?.incident);
  } catch { return parseWriterRules(undefined); }
}
