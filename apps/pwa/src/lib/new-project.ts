// DESKTOP-NEW-PROJECT (대표 12-06 16:5x «채팅에서 쉽게 프로젝트를 만들 수 없는 구조 — 이것부터 고쳐야» · DESKTOP-SHELL-REDESIGN §5g) —
// the page side of «+ New project» and «Move to project». Rules = src/maturity/desktop-new-project.ts; the folder for a
// name-only project is made by the daemon (POST /v1/projects { name, newFolder: true } · projects-route.ts) under the
// folder graphs/policies/desktop-new-project.yaml names. An existing folder comes from the desktop shell's native picker
// (elanous://pick-folder · utility-folder-pick.ts) and is registered once (the same folder twice = the same project).
// ⛔ Nothing here reads `window` during render (static export · hydration).

import { parse } from 'yaml';
import newProjectPack from '../../../../graphs/policies/desktop-new-project.yaml';
import {
  checkFolderName,
  folderDisplayName,
  newProjectChatRoute,
  newProjectErrorLine,
  parseDesktopNewProjectPolicy,
  projectForExactFolder,
  type DesktopNewProjectPolicy,
} from '../../../../src/maturity/desktop-new-project';
import type { DaemonClient } from './daemon-client';
import { NEW_CHAT_QUERY } from './desktop-space';
import type { Words } from './screen-words';
import { chatSwitchFor } from './project-chat-list';

export function loadDesktopNewProjectPolicy(raw: unknown): DesktopNewProjectPolicy {
  return parseDesktopNewProjectPolicy(typeof raw === 'string' ? parse(raw) : raw);
}

export const DESKTOP_NEW_PROJECT: DesktopNewProjectPolicy = loadDesktopNewProjectPolicy(newProjectPack);

/** The key the page asks the desktop shell's folder picker with (elanous://pick-folder?key=…). */
export const NEW_PROJECT_FOLDER_KEY = 'new-project';

export interface NewProjectRecord { readonly id: string; readonly name: string; readonly primaryFolder?: string }

export type NewProjectOutcome =
  | { readonly ok: true; readonly project: NewProjectRecord; readonly created: boolean }
  | { readonly ok: false; readonly error: string; readonly message: string; readonly existingPath?: string };

/** Why there is no project, in the language of the screen. Two of the sentences carry a value of their own. */
export function sayNoProject(t: Words, why: Pick<Extract<NewProjectOutcome, { ok: false }>, 'message' | 'existingPath'>): string {
  const most = /^Use at most (\d+) characters\.$/.exec(why.message), there = /^A folder named «(.*)» already exists\. /.exec(why.message);
  if (most) return t('Use at most {count} characters.', { count: most[1]! });
  if (there) return t('A folder named «{name}» already exists. Open it instead, or pick another name.', { name: there[1]! });
  return t(why.message);
}

type Client = Pick<DaemonClient, 'fetchResponse'>;

async function call(client: Client, path: string, init?: { method: 'POST' | 'PATCH'; body: unknown }): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const res = await client.fetchResponse(path, init ? { method: init.method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) } : undefined);
  let body: Record<string, unknown> | null = null;
  try { body = await res.json() as Record<string, unknown>; } catch { body = null; }
  return { status: res.status, body };
}

function projectOf(body: Record<string, unknown> | null): NewProjectRecord | null {
  const project = body?.project as Partial<NewProjectRecord> | undefined;
  return project && typeof project.id === 'string' && typeof project.name === 'string' ? project as NewProjectRecord : null;
}

/** A new project with only a name: the daemon makes the folder. An existing folder of that name comes back with its path. */
export async function createProjectByName(client: Client, typed: string, policy: DesktopNewProjectPolicy = DESKTOP_NEW_PROJECT): Promise<NewProjectOutcome> {
  const checked = checkFolderName(typed, policy);
  if (!checked.ok) return { ok: false, error: checked.error, message: checked.message };
  try {
    const { status, body } = await call(client, '/v1/projects', { method: 'POST', body: { name: checked.name, newFolder: true } });
    const project = projectOf(body);
    if (status >= 200 && status < 300 && project) return { ok: true, project, created: true };
    const error = typeof body?.error === 'string' ? body.error : String(status);
    return { ok: false, error, message: newProjectErrorLine(error, checked.name), ...(typeof body?.path === 'string' ? { existingPath: body.path } : {}) };
  } catch {
    return { ok: false, error: 'unreachable', message: newProjectErrorLine(undefined, checked.name) };
  }
}

/** A folder name for a request typed in the chat («동네 빵집 홈페이지 만들어 줘» → «동네 빵집 홈페이지»). */
export function projectNameForLine(line: string): string {
  const clean = line.replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const asked = clean.replace(/\s*(?:하나\s*)?(?:좀\s*)?(?:만들어|써|짜|그려|해)\s*(?:줘|주세요|줄래).*$/u, '');
  const words = (asked.length > 1 ? asked : clean).split(' ');
  let name = '';
  for (const word of words) { if (name && name.length + word.length >= 40) break; name = name ? `${name} ${word}` : word; }
  return name.slice(0, 40).replace(/^[.\s]+|[.\s]+$/gu, '') || 'Elanous project';
}

/** No project yet: a new one named after the request. A folder of that name that is already there is left alone («… 2»). */
export async function createProjectForLine(client: Client, line: string): Promise<NewProjectOutcome> {
  const name = projectNameForLine(line);
  let outcome = await createProjectByName(client, name);
  for (let n = 2; n < 20 && !outcome.ok && outcome.existingPath; n += 1) outcome = await createProjectByName(client, `${name} ${n}`);
  return outcome;
}

/** An existing folder as a project: the project already registered for it is reused (never a second one). */
export async function openFolderAsProject(client: Client, folder: string): Promise<NewProjectOutcome> {
  try {
    const list = await call(client, '/v1/projects');
    const projects = Array.isArray(list.body?.projects) ? list.body!.projects as NewProjectRecord[] : [];
    const known = projectForExactFolder(projects, folder);
    if (known) return { ok: true, project: known, created: false };
    const name = folderDisplayName(folder);
    const { status, body } = await call(client, '/v1/projects', { method: 'POST', body: { name, primaryFolder: folder } });
    const project = projectOf(body);
    // The daemon answers the project it already has for the same real folder (a symlink too) with created: false.
    if (status >= 200 && status < 300 && project) return { ok: true, project, created: body?.created !== false };
    const error = typeof body?.error === 'string' ? body.error : String(status);
    return { ok: false, error, message: newProjectErrorLine(error, name) };
  } catch {
    return { ok: false, error: 'unreachable', message: newProjectErrorLine(undefined, folderDisplayName(folder)) };
  }
}

/** «Open a folder…»: the shell's picker, then the folder as a project. null = the person cancelled (nothing is asked of the daemon). */
export async function openPickedFolder(client: Client, pick: () => Promise<string | null>): Promise<NewProjectOutcome | null> {
  const folder = await pick();
  return folder ? openFolderAsProject(client, folder) : null;
}

/**
 * Tell the daemon this is the project the desktop has open (/v1/desktop/active-project) — best effort. Home aims Noticed at
 * it and every Design screen and the browser's «Send to Canvas» resolve the same folder from it (DESIGN-PROJECT-SOURCE-ONE-1213).
 */
export async function markActiveProject(client: Client, projectId: string): Promise<boolean> {
  try {
    const { status } = await call(client, '/v1/desktop/active-project', { method: 'POST', body: { projectId } });
    return status >= 200 && status < 300;
  } catch {
    return false;
  }
}

/**
 * Right after the project exists: tell the daemon it is the active one (best effort), remember a fresh chat for it and
 * load its chat page (the New terminal / agent picker is there). Returns the address loaded.
 */
export async function startInProject(
  client: Client,
  project: NewProjectRecord,
  deps: { readonly storage: Pick<Storage, 'setItem'> | null; readonly newSessionId: () => string; readonly go: (url: string) => void },
): Promise<string> {
  await markActiveProject(client, project.id); // a failure never blocks: the page still opens
  const move = chatSwitchFor(null, project.id, deps.newSessionId());
  const projectUrl = move.kind === 'load' ? move.url : newProjectChatRoute(project.id);
  const url = `${projectUrl}&${NEW_CHAT_QUERY}=`;
  if (move.kind === 'load') { try { deps.storage?.setItem(move.slotKey, move.sessionId); } catch { /* the page opens its remembered chat */ } }
  deps.go(url);
  return url;
}

/** «Move to project»: the conversation's projectId changes (null = No project). */
export async function moveChatToProject(client: Client, sessionId: string, projectId: string | null): Promise<{ ok: boolean; message: string }> {
  try {
    const { status } = await call(client, `/v1/sessions/store/${encodeURIComponent(sessionId)}`, { method: 'PATCH', body: { projectId } });
    if (status >= 200 && status < 300) return { ok: true, message: '' };
    if (status === 404) return { ok: false, message: 'That project or chat no longer exists. The list is refreshed.' };
    return { ok: false, message: 'The chat could not be moved. Try again.' };
  } catch {
    return { ok: false, message: 'The chat could not be moved. Try again.' };
  }
}
