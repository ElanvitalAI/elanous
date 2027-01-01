// The documents of a project, seen from the page: /v1/design/docs (src/nexus/api/design-docs.ts). Paths are relative to the project folder.
// An answer of the program is a value. No answer (the program is away, or this person is not the owner) is thrown.
// ⛔ These signatures are shared by the tab frame and every viewer: change them only together.
import type { DocKind } from '../../../../../src/design/docs/doc-kinds';
import type { DrawingOp } from '../../../../../src/design/docs/excalidraw-ops';
import type { DaemonClient } from '../daemon-client';
import { withProject } from './design-project';
import { randomId } from '../random-id';

export type { DocKind };
/** `lookOnly`: this page only reads (a web link): no viewer offers a change. The program refuses one anyway. */
export type DocsClient = Pick<DaemonClient, 'fetchResponse'> & { readonly lookOnly?: boolean; /** The documents stand inside another page (an opened project file): that page's address and the person's own unsaved texts are not theirs. */ readonly visiting?: boolean; /** The page stands alone at its address: no way to the rest of the app and no chat beside it. */ readonly alone?: boolean };

export interface DocRow {
  readonly path: string;
  readonly kind: DocKind;
  readonly bytes: number;
  readonly changedAt: string;
  readonly editable: boolean;
  readonly syncPair?: string;
  readonly status?: 'draft' | 'review' | 'approved' | null;
  /** In an opened project file: this document is not what the file says it is. */
  readonly changed?: boolean;
  readonly asBuilt?: { readonly builtFrom: string; readonly state: 'built' | 'changed' | 'differs'; readonly differs?: string };
}
export interface DocList {
  readonly folder: string | null;
  readonly files: readonly DocRow[];
  /** There are more documents than are shown. */
  readonly more?: boolean;
  /** A page outside of the app may change these documents too (the outside door of a headquarters). */
  readonly edit?: boolean;
}
/** `version` = hash of what was read; `write` gives it back, so that nobody else's change is written over. */
export type DocRead =
  | { readonly ok: true; readonly path: string; readonly kind: DocKind; readonly text?: string; readonly blob?: Blob; readonly version: string }
  | { readonly ok: false; readonly reason: 'gone' | 'too-large' | 'outside' | 'not-a-document' };
export type DocWrite =
  | { readonly ok: true; readonly version: string; readonly movedToReview?: boolean; readonly text?: string }
  | { readonly ok: false; readonly reason: 'changed' | 'outside' | 'too-large' | 'not-editable' | 'gone' | 'invalid-state-metadata' };

/** A picture beside the documents (png, jpg, webp, gif), for a document that shows it. */
export type PictureRead = { readonly ok: true; readonly path: string; readonly blob: Blob } | { readonly ok: false; readonly reason: 'gone' | 'too-large' | 'outside' | 'not-a-document' };
/** What a new file answers. */
export type PictureWrite = { readonly ok: true; readonly version: string } | { readonly ok: false; readonly reason: 'exists' | 'outside' | 'too-large' | 'not-editable' | 'gone' };

/** What every viewer gets: `export default function X({ client, path, onDirty, onOpen }: DocViewProps)`. */
export interface DocViewProps {
  readonly client: DocsClient;
  readonly path: string;
  /** true = there is text that is not saved yet. */
  readonly onDirty: (dirty: boolean) => void;
  /** Opens another document, at a place in it when `ref` names one. */
  readonly onOpen: (path: string, ref?: string) => void;
}

export const DESIGN_DOCS_API = '/v1/design/docs';
const at = (path: string, more = ''): string => withProject(`${DESIGN_DOCS_API}?path=${encodeURIComponent(path)}${more}`);

async function answer<T>(client: DocsClient, address: string, init?: RequestInit): Promise<T> {
  const request = init?.method && init.method !== 'GET'
    ? { ...init, headers: { ...(init.headers as Record<string, string> | undefined), 'x-design-operation-id': randomId() } }
    : init;
  const response = await client.fetchResponse(address, request);
  const body = await response.json().catch(() => null) as { ok?: unknown; reason?: unknown } | null;
  if (body?.ok === true || (body?.ok === false && response.status !== 401 && response.status !== 403 && response.status < 500)) return body as T;
  throw new Error(`design documents: HTTP ${response.status}`);
}

/** Export the saved source, never the editor's unsaved draft. */
export async function exportWorkbook(client: DocsClient, path: string): Promise<{ ok: true; workbook: string; changed: Record<string, number> } | { ok: false; reason: string }> {
  return answer(client, withProject(`${DESIGN_DOCS_API}?action=export`), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ audience: 'workbook', path }) });
}

export async function list(client: DocsClient, find = ''): Promise<DocList> {
  const address = find.trim() ? `${DESIGN_DOCS_API}?find=${encodeURIComponent(find.trim())}` : DESIGN_DOCS_API;
  const { folder, files, more, edit } = await answer<{ folder: string | null; files: readonly DocRow[]; more?: boolean; edit?: boolean }>(client, withProject(address));
  return { folder, files, ...(more ? { more } : {}), ...(edit === true ? { edit } : {}) };
}

export async function setState(client: DocsClient, path: string, status: 'draft' | 'review' | 'approved', version: string): Promise<DocWrite> {
  return answer<DocWrite>(client, at(path, '&action=state'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status, version }) });
}

export async function read(client: DocsClient, path: string): Promise<DocRead> {
  const source = path.split('#', 1)[0]!;
  const seen = await answer<DocRead>(client, at(source));
  if (!seen.ok || seen.kind !== 'pdf') return seen;
  const response = await client.fetchResponse(at(source, '&raw=1'));
  if (response.status === 404) return { ok: false, reason: 'gone' };
  if (!response.ok) throw new Error(`design documents: HTTP ${response.status}`);
  return { ...seen, blob: await response.blob() };
}

export async function readPicture(client: DocsClient, path: string): Promise<PictureRead> {
  const response = await client.fetchResponse(at(path, '&raw=1'));
  if (response.ok) return { ok: true, path, blob: await response.blob() };
  const body = await response.json().catch(() => null) as { ok?: unknown; reason?: unknown } | null;
  if (body?.ok === false && response.status < 500) return body as PictureRead;
  throw new Error(`design documents: HTTP ${response.status}`);
}

/** Adds a new picture, never over one that is there: `exists` asks for another name. Its folder is made when only that one is missing. */
export function writeBlob(client: DocsClient, path: string, blob: Blob): Promise<PictureWrite> {
  return answer<PictureWrite>(client, at(path), { method: 'PUT', headers: { 'content-type': blob.type.startsWith('image/') ? blob.type : 'image/*' }, body: blob });
}

/** A PDF from outside as a document of the project: where it lies now. The same file brought again is the same document. */
export async function bringPdf(client: DocsClient, name: string, file: Blob): Promise<string> {
  const kept = await answer<{ ok: true; path: string } | { ok: false; why?: string }>(client, withProject(`${DESIGN_DOCS_API}?action=bring-pdf&name=${encodeURIComponent(name)}`), { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: file });
  if (!kept.ok) throw new Error(kept.why ?? 'not kept');
  return kept.path;
}

/** Adds a new text document, never over one that is there: `exists` asks for another name. */
export function create(client: DocsClient, path: string, text: string): Promise<PictureWrite> {
  return answer<PictureWrite>(client, at(path), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, version: null }) });
}

/** What a sentence did to a drawing. The steps are put on the open drawing by the page; the file is written by its own saving. */
export type DrawingSaid =
  | { readonly ok: true; readonly say: string; readonly ops: readonly DrawingOp[]; readonly refused: readonly { readonly step: number }[] }
  | { readonly ok: false; readonly reason: string; readonly why?: string };
export function askDrawing(client: DocsClient, path: string, text: string): Promise<DrawingSaid> {
  return answer<DrawingSaid>(client, at(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'ask', text, write: false }) });
}

export function write(client: DocsClient, path: string, text: string, version: string): Promise<DocWrite> {
  return answer<DocWrite>(client, at(path), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, version }) });
}

/** Keep the exact sentence shown by a viewer when its reader throws, without sending document data. */
export async function readerFailed(client: DocsClient, path: string, message: string): Promise<void> {
  await answer<{ readonly ok: true }>(client, at(path, '&action=reader-failed'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }),
  });
}
