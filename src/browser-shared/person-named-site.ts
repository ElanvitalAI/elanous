// Did the person bring the browser to this site? A page can say «open that site and sign in there»: the saved sign-in of that
// site is then not used without a question. Counted: the site named in the person's own lines, or open in a tab of their own.
import policy from '../../graphs/policies/browser-person-named-site.yaml';

const rules = policy as { min_name_chars: number; kept_words: number; kept_chars: number; kept_conversations: number;
  names: Record<string, string>; two_level: string[]; shared: string[] };
const ADDRESS = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s<>"'`]*)?/giu;

/** The part of a host that belongs to one owner: «mail.naver.com» → «naver.com», «a.github.io» → «a.github.io». */
export function ownerSite(host: string): string {
  const parts = host.toLowerCase().split('.').filter(Boolean);
  const end = parts.slice(-2).join('.');
  return parts.slice(rules.two_level.includes(end) || rules.shared.includes(end) ? -3 : -2).join('.');
}

const hostOf = (address: string): string | null => {
  try { return new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`).hostname.toLowerCase(); } catch { return null; }
};

export function personBroughtSite(host: string, words: string, theirTabs: readonly string[]): boolean {
  const site = ownerSite(host);
  if (theirTabs.some((url) => { const open = /^https?:/i.test(url) ? hostOf(url) : null; return !!open && ownerSite(open) === site; })) return true;
  const said = words.toLowerCase();
  if ((said.match(ADDRESS) ?? []).some((address) => { const named = hostOf(address); return !!named && ownerSite(named) === site; })) return true;
  const plain = said.replace(ADDRESS, ' '); // «github» inside another site's address names that other site
  const name = site.split('.')[0]!;
  if (name.length >= rules.min_name_chars && new RegExp(`(?<![a-z0-9-])${name.replace(/[^a-z0-9-]/g, '\\$&')}(?![a-z0-9-])`, 'u').test(plain)) return true;
  return Object.entries(rules.names).some(([known, of]) => of === site && plain.includes(known));
}

/** Every site that a line names, by its address or by a known name. Mail addresses name nobody's site. A bare word that is no known
 *  name says nothing here: «shop» fits shop.com and shop.example. */
export function sitesNamed(line: string): Set<string> {
  const said = line.toLowerCase().replace(/[^\s@]+@[^\s@]+/gu, ' '), plain = said.replace(ADDRESS, ' ');
  const sites = (said.match(ADDRESS) ?? []).map(hostOf).filter((host): host is string => !!host).map(ownerSite);
  for (const [known, site] of Object.entries(rules.names))
    if (plain.includes(known) || new RegExp(`(?<![a-z0-9-])${site.split('.')[0]!}(?![a-z0-9-])`, 'u').test(plain)) sites.push(site);
  return new Set(sites);
}

interface OwnMessage { mark: number; text: string; turn?: WeakRef<object> }
const lines = new Map<string, OwnMessage[]>();
/** Between two messages, and between the mark of a message and its text. The person's own text never holds one. */
export const MESSAGE_END = '\u241e', MARK_END = '\u241f';
/** The person's own lines of one conversation, kept by the service. Only what they typed: never a page beside the chat or a shared thing.
 *  `turn` tells one message from the next: the same sentence said twice is two messages, however many tools one turn calls. */
export function keepOwnWords(session: string, typed: string, turn?: object): string {
  const kept = lines.get(session) ?? [], last = kept.at(-1);
  lines.delete(session);
  if (typed.trim() && (turn && last?.turn ? last.turn.deref() !== turn : last?.text !== typed.slice(0, rules.kept_chars)))
    kept.push({ mark: Math.max(Date.now(), (last?.mark ?? 0) + 1), text: typed.slice(0, rules.kept_chars), ...(turn ? { turn: new WeakRef(turn) } : {}) });
  kept.splice(0, Math.max(0, kept.length - rules.kept_words));
  lines.set(session, kept);
  if (lines.size > rules.kept_conversations) lines.delete(lines.keys().next().value!);
  return kept.map(one => one.text).join('\n').slice(-rules.kept_chars);
}
/** The same messages, each with its own mark. One that is cut at the front has none. */
export const ownMessages = (session: string): string =>
  (lines.get(session) ?? []).map(one => `${one.mark}${MARK_END}${one.text.replaceAll(MESSAGE_END, ' ').replaceAll(MARK_END, ' ')}`).join(MESSAGE_END).slice(-rules.kept_chars);
