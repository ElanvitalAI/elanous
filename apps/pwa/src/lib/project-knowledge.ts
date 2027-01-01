// DESKTOP-PROJECT-KNOWLEDGE (0.4.4) — client side of the Project panel (src/nexus/api/project-knowledge-route.ts).
// Pure helpers + typed fetches; the page (app/project/page.tsx) only renders. User-facing text is English.

import { inEnglish, type Words } from './screen-words';
import type { ContextFileView } from './project-screen';

export type KnowledgeStatus = 'pending' | 'indexed' | 'failed' | 'missing' | 'too-large' | 'unsupported';

export interface KnowledgeEntryView {
  id: string;
  name: string;
  source: string;
  type: 'file' | 'folder';
  origin: 'upload' | 'path';
  addedAt: string;
  status: KnowledgeStatus;
  bytes: number;
  chunks: number;
  files: number;
  error?: string;
  indexedAt?: string;
}

export interface ProjectKnowledgeView {
  instructions: string;
  entries: KnowledgeEntryView[];
  totals: { files: number; chunks: number; bytes: number };
  limits: { maxFileBytes: number; maxFileLabel: string; maxInstructionsChars: number; topK: number };
}

export interface ProjectKnowledgeAsideView extends ProjectKnowledgeView {
  contextFiles: readonly ContextFileView[];
}

export interface KnowledgeHitView {
  n: number;
  name: string;
  locator: string | null;
  text: string;
  citation: string;
  matchedBy: 'keyword' | 'vector' | 'both';
}

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

const STATUS_LABELS: Record<KnowledgeStatus, string> = {
  pending: 'Indexing…',
  indexed: 'Indexed',
  failed: 'Failed',
  missing: 'Missing',
  'too-large': 'Too large',
  unsupported: 'Unsupported',
};

export function statusLabel(status: KnowledgeStatus): string {
  return STATUS_LABELS[status] ?? status;
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** One summary line under the knowledge list. */
export function totalsLine(view: Pick<ProjectKnowledgeView, 'totals'>, say: Words = inEnglish): string {
  const { files, chunks, bytes } = view.totals;
  if (files === 0) return say('No knowledge files yet.');
  return `${countLine(files, 'file', say)} · ${countLine(chunks, 'passage', say)} · ${formatSize(bytes)}`;
}

export function countLine(count: number, what: 'file' | 'passage', say: Words = inEnglish): string {
  return say(what === 'file' ? (count === 1 ? '{count} file' : '{count} files') : count === 1 ? '{count} passage' : '{count} passages', { count });
}

const base = (projectId: string): string => `/v1/projects/${encodeURIComponent(projectId)}/knowledge`;

async function readJson<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status}).`);
  if (!body) throw new Error('Unexpected response.');
  return body;
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export async function loadKnowledge(fetcher: Fetcher, projectId: string): Promise<ProjectKnowledgeView> {
  return readJson(await fetcher(base(projectId)));
}

/** Read the folder inventory alongside the editable knowledge without triggering indexing. */
export async function loadKnowledgeAside(fetcher: Fetcher, projectId: string): Promise<ProjectKnowledgeAsideView> {
  const view = await readJson<ProjectKnowledgeAsideView>(await fetcher(`${base(projectId)}?include=context`));
  if (typeof view.instructions !== 'string' || !Array.isArray(view.entries) || !Array.isArray(view.contextFiles)) {
    throw new Error('Unexpected project knowledge response.');
  }
  return view;
}

export async function saveInstructions(fetcher: Fetcher, projectId: string, text: string): Promise<ProjectKnowledgeView> {
  return readJson(await fetcher(`${base(projectId)}/instructions`, jsonInit('PUT', { text })));
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(binary);
}

export async function uploadFile(
  fetcher: Fetcher,
  projectId: string,
  file: { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> },
  maxFileBytes: number,
  maxFileLabel: string,
): Promise<ProjectKnowledgeView> {
  if (file.size > maxFileBytes) throw new Error(`${file.name} is larger than ${maxFileLabel}.`);
  const contentBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  return readJson(await fetcher(`${base(projectId)}/files`, jsonInit('POST', { name: file.name, contentBase64 })));
}

export async function addPath(fetcher: Fetcher, projectId: string, path: string): Promise<ProjectKnowledgeView> {
  return readJson(await fetcher(`${base(projectId)}/files`, jsonInit('POST', { path })));
}

export async function removeEntry(fetcher: Fetcher, projectId: string, entryId: string): Promise<ProjectKnowledgeView> {
  return readJson(await fetcher(`${base(projectId)}/files/${encodeURIComponent(entryId)}`, { method: 'DELETE' }));
}

export async function reindex(fetcher: Fetcher, projectId: string): Promise<ProjectKnowledgeView> {
  return readJson(await fetcher(`${base(projectId)}/sync`, { method: 'POST' }));
}

export async function searchKnowledge(fetcher: Fetcher, projectId: string, q: string): Promise<KnowledgeHitView[]> {
  const body = await readJson<{ hits: KnowledgeHitView[] }>(await fetcher(`${base(projectId)}/search?q=${encodeURIComponent(q)}`));
  return body.hits;
}
