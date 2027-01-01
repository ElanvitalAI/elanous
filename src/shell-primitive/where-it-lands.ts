// WRITE-LANDS-INSIDE — the place a path really names. S: a file tool is held to one folder. C: `realpath` says nothing about a file that is not there yet, so
// a link to nothing, or a new file behind a linked folder, looked as if it lay in the folder, and the write went through the link. Q: where would it land?
// A: every link on the way is followed, also one that leads to nothing. One function for all roads that hold a write to a folder.
import { readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const LINKS = 40; // not-policy: as many links in a row as the system itself follows; a ring of links ends here and the write fails by itself

export function whereItLands(path: string, links = LINKS): string {
  const at = resolve(path);
  try { return realpathSync(at); } catch { /* not there, or not to be read */ }
  const above = dirname(at);
  if (above === at) return at;
  const folder = whereItLands(above, links);
  let to: string | null = null;
  if (links > 0) try { to = readlinkSync(join(folder, basename(at))); } catch { /* no link */ }
  return to === null ? join(folder, basename(at)) : whereItLands(resolve(folder, to), links - 1);
}
