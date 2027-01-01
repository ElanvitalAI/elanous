// Which pictures of the project a document really shows. Read from its text as it is now, by the same reader that draws it on a board; an address
// elsewhere, a step out of the project or a picture only named in words or code is none.
import { posix } from 'node:path';
import { picturesOf } from '../embeds/markdown-still.js';
import { docKind, docPicture } from './doc-kinds.js';

export function picturesShownBy(path: string, text: string): readonly string[] {
  if (docKind(path) !== 'markdown') return [];
  return picturesOf(text).flatMap((url) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu.test(url)) return [];
    let name = url.split(/[?#]/u, 1)[0]!;
    try { name = decodeURIComponent(name); } catch { /* as written */ }
    const at = name.startsWith('/') ? posix.normalize(name.slice(1)) : posix.normalize(posix.join(posix.dirname(path), name));
    return at.startsWith('../') || at.includes('\\') || docPicture(at) === null ? [] : [at];
  });
}
