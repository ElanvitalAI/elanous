/** DESIGN-READS-ITS-DESIGN-MD: a folder that says how its screens look (DESIGN.md at its top) is asked first; nobody has to paste it. */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE_BYTES_MOST = 400_000; // not-policy: a page of rules, not a book
const SHOWN_CHARS = 16_000; // not-policy: what one question carries beside the drawing

/** The text of the folder's DESIGN.md; null when there is none, when it is a link to somewhere else, or when it cannot be read. */
export function projectDesignMd(root: string): string | null {
  const path = join(root, 'DESIGN.md');
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > FILE_BYTES_MOST) return null;
    const text = readFileSync(path, 'utf8').trim();
    return text ? text.slice(0, SHOWN_CHARS) : null;
  } catch { return null; }
}
