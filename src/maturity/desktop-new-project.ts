// DESKTOP-NEW-PROJECT (대표 12-06 16:5x «채팅에서 쉽게 프로젝트를 만들 수 없는 구조 — 이것부터 고쳐야» ·
// 내부 문서 `DESKTOP-SHELL-REDESIGN` §5g) — the rules of «+ New project» (chat sidebar · first screen) and «Move to
// project» (a chat's ⋯ menu). Pure: no Node, no React. The daemon (src/nexus/api/projects-route.ts) makes the folder with
// these rules; the page (apps/pwa/src/components/chat/NewProjectButton.tsx · ChatConversationList.tsx) asks with them.
// Numbers and the folder = graphs/policies/desktop-new-project.yaml.

export interface DesktopNewProjectPolicy {
  /** Sub-folder (relative) of the daemon's first project folder root where a folder typed by name is made. */
  readonly parent: string;
  readonly nameMax: number;
}

const fail = (field: string, why: string): never => { throw new Error(`desktop-new-project policy: ${field} ${why}`); };
const map = (value: unknown, field: string): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(field, 'must be a mapping');

/** A relative folder made of plain names (no absolute path, no `..`, no dot-folders). */
function relativeParent(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') return fail(field, 'must be a non-empty string');
  if (value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value) || value.startsWith('~')) return fail(field, 'must be relative');
  const parts = value.split(/[\\/]/);
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part.startsWith('.'))) return fail(field, 'must be plain folder names');
  return parts.join('/');
}

/** The pack as a bundler or `yaml.parse` hands it over (already an object). */
export function parseDesktopNewProjectPolicy(raw: unknown): DesktopNewProjectPolicy {
  const doc = map(raw, 'document');
  if (doc.version !== 1) fail('version', 'must be 1');
  const folder = map(doc.new_folder, 'new_folder');
  const nameMax = folder.name_max;
  if (typeof nameMax !== 'number' || !Number.isSafeInteger(nameMax) || nameMax < 1 || nameMax > 80) fail('new_folder.name_max', 'must be an integer 1..80');
  return { parent: relativeParent(folder.parent, 'new_folder.parent'), nameMax: nameMax as number };
}

export type FolderNameCheck =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly error: 'invalid_name'; readonly message: string };

/**
 * A name typed for a new project → the folder's name (the same text). One folder level only: no slash, no dot-folder,
 * no control characters, nothing a file system refuses on macOS / Windows / Linux.
 */
export function checkFolderName(typed: string, policy: DesktopNewProjectPolicy): FolderNameCheck {
  const name = typed.trim();
  const bad = (message: string): FolderNameCheck => ({ ok: false, error: 'invalid_name', message });
  if (!name) return bad('Type a name for the project.');
  if (name.length > policy.nameMax) return bad(`Use at most ${policy.nameMax} characters.`);
  if (/[\\/:*?"<>|]/.test(name) || /[\x00-\x1f\x7f]/.test(name)) return bad('A project name cannot contain / \\ : * ? " < > |.');
  if (name.startsWith('.') || name.endsWith('.')) return bad('A project name cannot start or end with a dot.');
  return { ok: true, name };
}

/** The project already registered for `folder` (the same folder twice = the same project), or null. */
export function projectForExactFolder<P extends { readonly id: string; readonly primaryFolder?: string }>(projects: readonly P[], folder: string): P | null {
  const norm = (path: string): string => path.replace(/[\\/]+$/, '');
  return projects.find((p) => typeof p.primaryFolder === 'string' && norm(p.primaryFolder) === norm(folder)) ?? null;
}

/** The folder's last name (the project's name when a folder is opened). */
export function folderDisplayName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;
}

/** The address a new chat in `projectId` opens at: the project's chat page (it binds a fresh conversation to it). */
export function newProjectChatRoute(projectId: string): string {
  return `/app/chat/?project=${encodeURIComponent(projectId)}`;
}

/** «Move to project» choices for a chat now in `currentProjectId` (null/undefined = no project): every other project, then «No project». */
export function moveTargets<P extends { readonly id: string; readonly name: string }>(
  projects: readonly P[],
  currentProjectId: string | null | undefined,
): Array<{ readonly projectId: string | null; readonly label: string }> {
  const others = projects.filter((p) => p.id !== currentProjectId).map((p) => ({ projectId: p.id as string | null, label: p.name }));
  return currentProjectId ? [...others, { projectId: null, label: 'No project' }] : others;
}

/** The English line a daemon refusal of POST /v1/projects becomes (the person can act on each). */
export function newProjectErrorLine(error: string | undefined, name: string): string {
  switch (error) {
    case 'folder_exists': return `A folder named «${name}» already exists. Open it instead, or pick another name.`;
    case 'invalid_name': return 'That name cannot be a folder name. Try letters, numbers, spaces or dashes.';
    case 'outside_allowed_roots': return 'Elanous cannot use that folder. Pick a folder inside your home folder.';
    case 'folder_unavailable': return 'That folder cannot be reached. Pick another folder.';
    default: return 'The project could not be created. Try again.';
  }
}
