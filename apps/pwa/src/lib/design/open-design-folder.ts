// DESIGN-PROJECT-SOURCE-ONE-1213 — the Design home's «폴더 열기». The Design project is the folder the desktop has open: the
// shell's folder picker → the folder as a project (the same folder twice = the same project · new-project.ts) → the daemon's
// active project (/v1/desktop/active-project). Every Design route and the browser's «Send to Canvas» then resolve this folder
// (resolveDesignRepository · apps/desktop/src/features/browser/shown-project.ts designProjectFolder).
// No React and no `window` here: the sim scene drives it with a fake daemon client.

import { markActiveProject, openPickedFolder } from '../new-project';

/** The key the Design home asks the desktop shell's folder picker with (elanous://pick-folder?key=…). */
export const DESIGN_PROJECT_FOLDER_KEY = 'design-project';

export type OpenDesignFolderOutcome =
  | { readonly ok: true; readonly projectId: string }
  | { readonly ok: false; readonly message: string; readonly projectId?: string };

/** Shown when the folder became a project but the daemon did not take it as the open one (the home would not change). */
export const ACTIVATE_FAILED_MESSAGE = 'The folder is a project now, but Elanous could not make it the open project. Press “Open Folder” again.';

/**
 * null = the person cancelled the picker (nothing is asked of the daemon). Done only when the daemon took the folder as the
 * open project — otherwise Design would keep showing the old place, so the person gets a line and can try again.
 */
export async function openDesignProjectFolder(
  client: Parameters<typeof openPickedFolder>[0],
  pick: () => Promise<string | null>,
): Promise<OpenDesignFolderOutcome | null> {
  const outcome = await openPickedFolder(client, pick);
  if (!outcome) return null;
  if (!outcome.ok) return { ok: false, message: outcome.message };
  if (!(await markActiveProject(client, outcome.project.id))) return { ok: false, message: ACTIVATE_FAILED_MESSAGE, projectId: outcome.project.id };
  return { ok: true, projectId: outcome.project.id };
}
