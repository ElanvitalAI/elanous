// The folders of the computer this page comes from, chosen in the page itself (GET /v1/projects/folders: inside the person's home there, nothing hidden).
// For a page that lies over the app of another computer, where the native folder window shows the wrong computer.
import type { DaemonClient } from './daemon-client';

export interface FolderPage { readonly path: string; readonly parent: string | null; readonly folders: readonly { readonly name: string; readonly path: string }[] }

/** The menu of the desktop window asks for it (apps/desktop/src/utility-folder-pick.ts). */
export const OPEN_FOLDER_THERE_EVENT = 'elanous-open-folder-there';

let show: ((answer: (path: string | null) => void) => void) | null = null;
/** FolderList.tsx is on the page. */
export function folderListIsHere(open: NonNullable<typeof show>): () => void { show = open; return () => { if (show === open) show = null; }; }
/** null = the person cancelled, or this page has no list. */
export const listFolders = (): Promise<string | null> => new Promise((done) => { if (show) show(done); else done(null); });

/** null = not to be read: away, or no such folder any more. */
export async function readFolders(client: Pick<DaemonClient, 'fetchResponse'>, path?: string): Promise<FolderPage | null> {
  try {
    const res = await client.fetchResponse(`/v1/projects/folders${path ? `?path=${encodeURIComponent(path)}` : ''}`);
    const body = res.ok ? await res.json() as Partial<FolderPage> : null;
    return body && typeof body.path === 'string' && Array.isArray(body.folders) ? { path: body.path, parent: body.parent ?? null, folders: body.folders } : null;
  } catch { return null; }
}

/** What the person typed, in any case and composed or not (a Mac gives Korean names in pieces). */
export function foldersLike(page: FolderPage, typed: string): FolderPage['folders'] {
  const plain = (text: string): string => text.normalize('NFC').toLocaleLowerCase();
  return typed.trim() ? page.folders.filter((folder) => plain(folder.name).includes(plain(typed.trim()))) : page.folders;
}
