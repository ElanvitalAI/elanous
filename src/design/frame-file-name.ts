// A frame's id is made from its name, in any language. In a file name (and as the name of a part inside an SVG) it keeps its letters, numbers and
// pictures; everything else becomes «-», so it is never a path, a hidden file or a name that Mac or Windows refuses.
import { createHash } from 'node:crypto';

const MOST_BYTES = 100; // not-policy: with a board id of 128, a mark, «-999» and «.html» still under the 255 bytes one file name may have

/** One id, one name: an id that had to be changed carries a mark of the whole id, so two different ids never meet. */
export function frameFilePart(id: string): string {
  let part = '', bytes = 0;
  for (const sign of id.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\p{Extended_Pictographic}_-]+/gu, '-')) {
    bytes += Buffer.byteLength(sign);
    if (bytes > MOST_BYTES) break;
    part += sign;
  }
  return part === id ? part : `${part.replace(/^-+|-+$/gu, '') || 'frame'}-${createHash('sha256').update(JSON.stringify(id)).digest('hex').slice(0, 10)}`; // not-policy: length of the mark
}
