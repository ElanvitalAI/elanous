// What a chat from outside the headquarters may read: the files attached to this chat and, when the chat belongs to a project, that project's own folder.
// A list of what is allowed. The folder of the service itself is not on it: at a headquarters that is the state folder, with its keys and ledgers.
// 세 얼굴: 관측 = `acp.approval nobody-to-ask` / 판단 근거 = the folders below, with every link followed / 인계 = the sentence NOT_READ_FROM_OUTSIDE.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, sep } from 'node:path';
import { resolveReadPathArg } from '../../agent/read-args.js';
import { conversationAttachment } from '../../browser-shared/browser-file-authority.js';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import { attachedFilePath } from '../attachment-store.js';

const real = (path: string): string | null => { try { return realpathSync.native(path); } catch { return null; } };
const within = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** The project's folder with its links followed. Null when it is, holds or lies in the state folder, or is or holds the home folder. */
export function projectFolderOutside(folder: string | undefined, state = getElanousConfigDir(), home = homedir()): string | null {
  const own = folder ? real(folder) : null, kept = real(state), house = real(home);
  return own && kept && house && !within(kept, own) && !within(own, kept) && !within(house, own) ? own : null;
}

/** Whether this call of Read or Grep stays inside what is allowed. Read and Grep look at their own rules after this. */
export function readsFromOutside(sessionId: string, projectFolder: string | undefined): (tool: string, args: Record<string, unknown>) => boolean {
  const folder = projectFolderOutside(projectFolder);
  return (tool, args) => {
    const named = tool === 'Read' ? resolveReadPathArg(args) : typeof args.path === 'string' ? args.path : '';
    if (tool === 'Read' && named && attachedFilePath(named)) return !!conversationAttachment(sessionId, resolve(named));
    if (!folder || !projectFolder || (tool === 'Read' && !named)) return false;
    const target = real(resolve(projectFolder, named));
    return !!target && within(target, folder);
  };
}
