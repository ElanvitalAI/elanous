#!/usr/bin/env bun
// Read-only first stage of DOCS-PRUNE-LOOP. No archive, deletion, indexing or outbound delivery.
import { runDocsRevision, runDocsStale } from '../src/cli/docs-cli.js';

type Candidate = { path: string; superseded: boolean; supersededBy: string | null };
type Assessment = { checked: number; stale: number; documents: Candidate[] };

export async function sweep(root: string, limit = 20, offset = 0, deps = { runDocsStale, runDocsRevision }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be an integer between 1 and 100');
  if (!Number.isInteger(offset) || offset < 0) throw new Error('offset must be a non-negative integer');
  let raw = '';
  let error = '';
  const status = await deps.runDocsStale(undefined, { json: true, axis: 'all' }, root, {
    print: (line) => { raw = line; }, printError: (line) => { error = line; }, log: () => {},
  });
  if (status !== 0) throw new Error(`stale assessment failed: ${error || status}`);
  const assessed = JSON.parse(raw) as Assessment;
  // Deterministic order; supersession is only a signal, never permission to remove.
  const selected = [...assessed.documents].sort((a, b) => Number(b.superseded) - Number(a.superseded) || a.path.localeCompare(b.path)).slice(offset, offset + limit);
  const candidates = [];
  for (const candidate of selected) {
    let revision = '';
    let revisionError = '';
    const rc = await deps.runDocsRevision(candidate.path, { json: true }, root, {
      print: (line) => { revision = line; }, printError: (line) => { revisionError = line; },
    });
    candidates.push({ ...candidate, revision: rc === 0 ? JSON.parse(revision) : null, revisionError: rc === 0 ? null : revisionError || `exit ${rc}` });
  }
  return { checked: assessed.checked, signalled: assessed.stale, offset, examined: candidates.length, remaining: Math.max(0, assessed.documents.length - offset - selected.length), candidates,
    safety: 'Signals are not deletion evidence. Verify references, replacement and loss note before a separately reviewed change.' };
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await sweep(process.cwd(), 20, Number(process.argv[2] ?? 0)), null, 2)); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
