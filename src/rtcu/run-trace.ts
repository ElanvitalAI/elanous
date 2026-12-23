import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { surfaceLine, surfaceRows } from './run-surfaces.js';

interface Entry {
  graph: string;
  node: string;
  kind: string;
  detail: string;
  payload: string;
}

// Only project identifiers and counts. Drafts and corrections can contain private screen text.
function summary(row: Entry): string {
  if ((row.detail !== 'replay' && row.detail !== 'recapture') || row.kind === 'repair') {
    if (row.kind === 'promotion') return JSON.parse(row.payload).door;
    return row.kind === 'repair' ? 'correction' : 'draft';
  }
  const data = JSON.parse(row.payload);
  switch (row.kind) {
    case 'recipe': return `${data.recipeId} · ${data.modelCalls} model calls`;
    case 'weave': return `${data.playId} · ${data.status}`;
    case 'video': return `shot list · scenes: ${data.scenes.length}`;
    case 'edge-repair': return `${data.length} suggestions`;
    case 'motion-mask': return data.cleared ? 'Capture cleared' : 'Capture blocked';
    case 'layer-badge': return data.badge;
    default: return '';
  }
}

export function renderRunTrace(run: string, root = join(effectiveInstanceRoot(), 'rtcu')): string {
  const path = join(root, 'recipe-ledger.sqlite');
  let rows: Entry[] = [];
  if (existsSync(path)) {
    const db = new Database(path, { readonly: true });
    try {
      rows = db.query<Entry, [string]>(
        'SELECT graph, node, kind, detail, payload FROM recipe_ledger WHERE run_id=? ORDER BY rowid',
      ).all(run);
    } finally {
      db.close();
    }
  }
  const lines = [`Run ${run}`];
  const seen = surfaceRows(dirname(root), run);
  if (seen.length) lines.push(`Took part: ${surfaceLine(seen)}`, ...seen.map(row => `- ${row.at} ${row.surface} · ${row.what}${row.part ? ` · ${row.part}` : ''}`));
  if (!rows.length && !seen.length) lines.push('No recorded steps. Check the run ID and instance.');
  for (const [i, row] of rows.entries()) {
    const detail = summary(row);
    lines.push(`${i + 1}. ${row.kind} · ${row.graph}/${row.node}` + (detail ? ` · ${detail}` : ''));
  }
  return lines.map(line => line.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')).join('\n');
}
