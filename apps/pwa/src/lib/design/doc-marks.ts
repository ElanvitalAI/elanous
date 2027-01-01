// DESIGN-DOC-CANVAS — the small cards of a map follow their documents. All cards in sight ask in one question, and only for a mark of each
// document (its version); a card reads the document when its mark is another one. Nothing is asked while the page is hidden.
import { parse } from 'yaml';
import raw from '../../../../../graphs/policies/design-sync.yaml';
import { list, type DocsClient } from './design-docs-client';
import { versions } from './design-docs-versions-client';

export const cardLooks = ((typeof raw === 'string' ? parse(raw) : raw) as { cards: { look_ms: number; look_only_ms: number; paths_most: number } }).cards;
/** The mark of the document now; undefined: the question had no answer. */
type Tell = (mark: string | undefined) => void;
interface Follower { add(path: string, tell: Tell): () => void }
const hidden = (): boolean => document.visibilityState === 'hidden';

function follower(client: DocsClient): Follower {
  const cards = new Map<string, Set<Tell>>(), fresh = new Set<string>();
  const every = client.lookOnly ? cardLooks.look_only_ms : cardLooks.look_ms;
  let timer: ReturnType<typeof setTimeout> | undefined, asking = false;
  let listed: { readonly at: number; readonly marks: Map<string, string> } | undefined;

  const marksOf = async (paths: readonly string[], whole: boolean): Promise<Map<string, string>> => {
    if (client.lookOnly) { // a link that only looks may ask for the list, and for no versions
      if (whole || !listed || Date.now() - listed.at >= every) listed = { at: Date.now(), marks: new Map((await list(client)).files.map((file) => [file.path, `${file.changedAt} ${file.bytes}`])) };
      return listed.marks;
    }
    const marks = new Map<string, string>();
    for (let from = 0; from < paths.length; from += cardLooks.paths_most) {
      for (const one of await versions(client, paths.slice(from, from + cardLooks.paths_most))) marks.set(one.path, 'version' in one ? one.version : one.reason);
    }
    return marks;
  };
  const after = (ms: number): void => {
    clearTimeout(timer);
    timer = cards.size && !hidden() ? setTimeout(() => void look(), ms) : undefined; // wait-reason: nobody tells the page about a document changed elsewhere
  };
  const look = async (): Promise<void> => {
    if (asking || !cards.size || hidden()) return;
    asking = true;
    const whole = fresh.size === 0, paths = [...(whole ? cards.keys() : fresh)];
    fresh.clear();
    const marks = await marksOf(paths, whole).catch(() => null);
    asking = false;
    for (const path of paths) for (const tell of cards.get(path) ?? []) tell(marks ? marks.get(path) ?? '' : undefined);
    after(fresh.size ? 0 : every);
  };
  const seen = (): void => { if (hidden()) clearTimeout(timer); else after(0); };

  return { add(path, tell) {
    if (!cards.size) document.addEventListener('visibilitychange', seen);
    cards.set(path, (cards.get(path) ?? new Set<Tell>()).add(tell));
    fresh.add(path);
    after(0); // the cards that come into sight together ask together
    return () => {
      const tells = cards.get(path);
      tells?.delete(tell);
      if (!tells?.size) { cards.delete(path); fresh.delete(path); }
      if (!cards.size) { clearTimeout(timer); document.removeEventListener('visibilitychange', seen); }
    };
  } };
}

const followers = new WeakMap<DocsClient, Follower>();
/** Tells the mark of a document at once and then at every look, until the returned function is called. */
export function followDoc(client: DocsClient, path: string, tell: Tell): () => void {
  const one = followers.get(client) ?? follower(client);
  followers.set(client, one);
  return one.add(path, tell);
}
