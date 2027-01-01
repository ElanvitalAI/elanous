// DESKTOP-PROJECT-CONTEXT (대표 12-06 19:0x «프로젝트 기능도 완성하고, 그 프로젝트 안에 맥락 자료를 넣어 두고» ·
// 내부 문서 `DESKTOP-SHELL-REDESIGN` §5h ③) — the Project screen's parts beyond instructions and knowledge: the project's
// conversations, its context files (GET/POST /v1/projects/:id/context — the project-context receptor), what was read recently
// («Read: <file>» evidence), the outputs (Artifacts) and the Elan organs that work in it. An organ belongs to the project when the
// receptor recorded it reading the project's context — the same evidence the screen shows, never a name match.
// Pure helpers + typed fetches; app/project/page.tsx renders. User-facing text is English.
import { inEnglish, type Words } from './screen-words';
import { bytesToBase64 } from './project-knowledge';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface ContextFileView { readonly file: string; readonly kind: 'instructions' | 'context' | 'pinned'; readonly bytes: number }
export interface ContextReadView { readonly at: string; readonly by: 'chat' | 'organ'; readonly ref: string; readonly files: readonly string[]; readonly evidence: readonly string[] }
export interface ProjectContextView {
  readonly folder: string;
  readonly contextFolder: string;
  readonly instructionFiles: readonly string[];
  readonly files: readonly ContextFileView[];
  readonly reads: readonly ContextReadView[];
}

/** Null = this daemon has no context API yet (an older install) — the screen hides the context parts instead of failing. */
export async function loadProjectContext(fetcher: Fetcher, projectId: string): Promise<ProjectContextView | null> {
  const res = await fetcher(`/v1/projects/${encodeURIComponent(projectId)}/context`);
  if (res.status === 404) return null;
  const body = await res.json().catch(() => null) as (ProjectContextView & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? 'Could not read the project context.');
  return body;
}

/** A dropped (or chosen) file goes into the project's context folder. */
export async function addContextFile(fetcher: Fetcher, projectId: string, file: { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }, maxBytes: number, maxLabel: string): Promise<ProjectContextView> {
  if (file.size > maxBytes) throw new Error(`${file.name} is larger than ${maxLabel}.`);
  const contentBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  const res = await fetcher(`/v1/projects/${encodeURIComponent(projectId)}/context/files`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: file.name, contentBase64 }),
  });
  const body = await res.json().catch(() => null) as (ProjectContextView & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? `Could not add ${file.name}.`);
  return body;
}

export const CONTEXT_KIND_LABEL: Readonly<Record<ContextFileView['kind'], string>> = { instructions: 'Instructions', context: 'Context', pinned: 'Pinned' };

/** The project's conversations, newest first. */
export function projectConversations<S extends { readonly id: string; readonly projectId?: string; readonly updatedAt: string }>(sessions: readonly S[], projectId: string): S[] {
  return sessions.filter((s) => s.projectId === projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

/** One «Read recently» row: who read (a conversation's title · an organ's title) and the evidence lines. */
export function readRows(reads: readonly ContextReadView[], chatTitle: (id: string) => string | null, organTitle: (id: string) => string | null, say: Words = inEnglish): Array<{ key: string; who: string; at: string; evidence: readonly string[] }> {
  return reads.map((r, i) => ({
    key: `${r.at}-${r.ref}-${i}`,
    who: r.by === 'chat' ? `${say('Chat')} · ${chatTitle(r.ref) ?? say('a conversation')}` : `${say('Organ')} · ${organTitle(r.ref) ?? r.ref}`,
    at: r.at,
    evidence: r.evidence,
  }));
}

export type OrganState = 'running' | 'finished' | 'unknown';
export interface OrganRow { readonly organ: string; readonly title: string; readonly state: OrganState; readonly lastAt: string | null }
export const ORGAN_STATE_LABEL: Readonly<Record<OrganState, string>> = { running: 'Running', finished: 'Finished', unknown: 'Status unknown' };

/**
 * The organs that read this project's context (receptor evidence), with their live state: running first, then finished, then
 * unknown. `organs` = null when the organ list could not be read — every state is then «unknown» (reading alone says nothing
 * about whether an organ ended), as is an organ the list does not name.
 */
export function projectOrgans(reads: readonly ContextReadView[], organs: ReadonlyArray<{ organ: string; title: string | null; dissolved: boolean; lastAt: string | null }> | null): OrganRow[] {
  const ids = [...new Set(reads.filter((r) => r.by === 'organ').map((r) => r.ref))];
  const rank: Record<OrganState, number> = { running: 0, finished: 1, unknown: 2 };
  return ids.map((id): OrganRow => {
    const o = organs?.find((x) => x.organ === id);
    return { organ: id, title: o?.title ?? id, state: o ? (o.dissolved ? 'finished' : 'running') : 'unknown', lastAt: o?.lastAt ?? null };
  }).sort((a, b) => rank[a.state] - rank[b.state] || (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
}

/** Add files one by one; stop at the first refusal. Answers what was added and the refusal (the caller re-reads the server either way). */
export async function addContextFiles<F extends { name: string }>(files: readonly F[], add: (file: F) => Promise<unknown>): Promise<{ added: string[]; failed: { name: string; message: string } | null }> {
  const added: string[] = [];
  for (const file of files) {
    try { await add(file); added.push(file.name); }
    catch (error) { return { added, failed: { name: file.name, message: error instanceof Error ? error.message : `Could not add ${file.name}.` } }; }
  }
  return { added, failed: null };
}

/** The one line the screen says after adding files (partial success included). */
export function addFilesLine(r: { added: readonly string[]; failed: { name: string; message: string } | null }, say: Words = inEnglish): { kind: 'info' | 'error'; text: string } {
  const done = r.added.length === 0 ? '' : r.added.length === 1 ? say('Added {name} to the context folder.', { name: r.added[0]! }) : say('Added {count} files to the context folder.', { count: r.added.length });
  if (!r.failed) return { kind: 'info', text: done };
  return { kind: 'error', text: done ? `${done} ${r.failed.message}` : r.failed.message };
}

/** Read a JSON list endpoint: the value, or an error line naming what could not be read (never an empty list in disguise). */
export async function readList<T>(fetcher: Fetcher, path: string, what: string, say: Words = inEnglish): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    const res = await fetcher(path);
    if (!res.ok) return { ok: false, error: say('Could not read {what} ({status}).', { what: say(what), status: res.status }) };
    return { ok: true, value: await res.json() as T };
  } catch {
    return { ok: false, error: say('Could not read {what}. Check the connection to Elanous.', { what: say(what) }) };
  }
}

/** The outputs of those organs, newest first, each once. */
export function projectOutputs<A extends { readonly id: string; readonly at: string }>(lists: ReadonlyArray<readonly A[]>): A[] {
  const seen = new Set<string>();
  return lists.flat().filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true))).sort((a, b) => b.at.localeCompare(a.at));
}

/** The Project screen's address for a project (the side menu's «Project details»). */
export const projectScreenRoute = (projectId: string): string => `/app/project/?id=${encodeURIComponent(projectId)}`;
