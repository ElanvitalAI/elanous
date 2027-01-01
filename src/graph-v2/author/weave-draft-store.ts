// The single on-disk draft store shared by chat, canvas and the desktop screen ledger.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';

const DRAFT_ID = /^[a-f0-9]{20}$/;
interface StoredDraft { draftId: string; request: string; draftYaml: string; applicable: boolean; at: string; screenRun?: { run: string; graph: string; ledgerDir?: string } }

const draftsDir = (root?: string) => join(root ?? effectiveInstanceRoot(), 'graph-author', 'chat-drafts');

/** The draft's id = its content (request ⊕ draft text): the same answer twice is one stored draft. */
export function weaveDraftId(request: string, draftYaml: string): string {
  return createHash('sha256').update(JSON.stringify([request, draftYaml])).digest('hex').slice(0, 20);
}

/** Keep the draft (atomic write · same id = same content; a re-check of the same text replaces the stored verdict so the
 *  canvas never reads an older `applicable` than the card shows). */
export function storeDraft(draft: StoredDraft, root?: string): void {
  const dir = draftsDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${draft.draftId}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(draft), { mode: 0o600 });
  renameSync(tmp, file);
}

/** Keep an existing draft in the same store used by chat and the canvas. */
export function keepWeaveDraft(request: string, draftYaml: string, root?: string, screenRun?: { run: string; graph: string; ledgerDir?: string }): string {
  if (!draftYaml.trim()) throw new Error('A Weave draft is required.');
  const draftId = weaveDraftId(request, draftYaml);
  storeDraft({ draftId, request, draftYaml, applicable: false, at: new Date().toISOString(), ...(screenRun ? { screenRun } : {}) }, root);
  return draftId;
}

/** A kept chat draft by id (null = unknown or malformed id). Read-only — opening it in the canvas applies nothing. */
export function readWeaveDraft(draftId: string, root?: string): { draftId: string; request: string; draftYaml: string; applicable: boolean; screenRun?: { run: string; graph: string; ledgerDir?: string } } | null {
  if (!DRAFT_ID.test(draftId)) return null;
  const file = join(draftsDir(root), `${draftId}.json`);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoredDraft>;
    if (raw.draftId !== draftId || typeof raw.draftYaml !== 'string' || typeof raw.request !== 'string') return null;
    return { draftId, request: raw.request, draftYaml: raw.draftYaml, applicable: raw.applicable === true,
      ...(raw.screenRun && typeof raw.screenRun.run === 'string' && typeof raw.screenRun.graph === 'string' ? { screenRun: raw.screenRun } : {}) };
  } catch { return null; }
}

