// Where Ghostty's files lie on this computer, and the one way they are opened: to be read, by the app itself, plain files of a sane size only.
// Nothing here writes, watches or logs; a caller that logs says how many files it read, not which.
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { GhosttyPlaces, ReadFile } from './read.js';

const FILE_MAX_BYTES = 1_000_000; // not-policy: a config or theme is a few KB

export interface Computer { readonly platform: string; readonly home: string; readonly env: Readonly<Record<string, string | undefined>> }
export const thisComputer = (): Computer => ({ platform: process.platform, home: homedir(), env: process.env });

/** Ghostty's own places: src/config/file_load.zig, src/config/theme.zig, src/os/xdg.zig. */
export function ghosttyPlaces({ platform, home, env }: Computer): GhosttyPlaces {
  const xdg = env.XDG_CONFIG_HOME || (platform === 'win32' ? env.LOCALAPPDATA : undefined) || join(home, '.config');
  const own = join(xdg, 'ghostty'), support = join(home, 'Library', 'Application Support', 'com.mitchellh.ghostty');
  const app = join('Ghostty.app', 'Contents', 'Resources', 'ghostty', 'themes');
  return {
    home,
    configs: [join(own, 'config'), join(own, 'config.ghostty'), ...(platform === 'darwin' ? [join(support, 'config'), join(support, 'config.ghostty')] : [])],
    themes: [join(own, 'themes'), ...(env.GHOSTTY_RESOURCES_DIR ? [join(env.GHOSTTY_RESOURCES_DIR, 'themes')] : []),
      ...(platform === 'darwin' ? [join('/Applications', app), join(home, 'Applications', app)]
        : platform === 'linux' ? [join(home, '.local/share/ghostty/themes'), '/usr/local/share/ghostty/themes', '/usr/share/ghostty/themes'] : [])],
    fontSize: platform === 'darwin' ? 13 : 12, // not-policy: Ghostty's own defaults
  };
}

/** Opened without waiting (a pipe would never answer) and looked at once it is open, so that it cannot be another file by then. */
export const readPlainFile: ReadFile = (path) => {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)); } catch (error) { return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') ? null : 'refused'; }
  try {
    const stat = fstatSync(fd);
    return stat.isFile() && stat.size <= FILE_MAX_BYTES ? readFileSync(fd, 'utf8') : 'refused';
  } catch { return 'refused'; } finally { closeSync(fd); }
};
