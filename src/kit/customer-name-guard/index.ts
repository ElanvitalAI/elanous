// kit/customer-name-guard — no customer name lands on main (CUSTOMER-NAME-SCRUB).
// S: a squash landing used the branch's commit messages, and two lines naming a customer are now in main's history for good (no
//    history rewrite). More customer-related PRs wait in the queue.
// C: the names themselves must not be in git (the list is a customer list), and only the land train sees every car before merge.
// Q: can main's message never carry a branch's commit text, and the train hold just the car whose PR title · added diff lines name a
//    customer — from a list kept outside git — and say why without repeating the name?
// A: the denylist is a plain file outside the repo (`<stateRoot>/land-graph/customer-names.txt` · source of truth = the customer
//    artifacts bucket · `#` comments) · `scanForNames` matches case-insensitively (Latin names on word boundaries, Hangul names keep
//    their particles) and reports «customer #k» (the list index), never the name · `cachedNameGuard` = the land veto port, one scan
//    per head (cache on disk) · vetoFor → «customer-name: …» → the car waits; the fix = rename the title / a new commit that drops the
//    added line (no history rewrite). Main's squash message is written by the train (squash-message.ts), never the branch commits.
// 세 얼굴: 관측 = the hold reason on the car (where · customer #k) ⊕ the cache file per head / 판단 근거 = the out-of-git list ⊕ what
//          lands (title · added lines · the train-written message) / 수복과 인계 = the author renames the title or pushes a new commit
//          (never a force push); an absent list holds nothing (configured or not is the operator's call, never a stop of every car).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type NameHit = { readonly where: 'title' | 'diff'; readonly label: string };

export function parseDenylist(text: string): string[] {
  return text.split(/\r?\n/u).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
function matcher(name: string): RegExp {
  const body = name.split(/\s+/u).map(escape).join('\\s+');
  const latinEnd = /[\p{Script=Latin}\p{N}]$/u.test(name);
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}${latinEnd ? '(?![\\p{L}\\p{N}])' : ''}`, 'iu');
}

/** Where each listed name appears (first place per name: PR title → added lines). Labels are list indexes. Branch commit messages
 *  are not scanned: the train writes main's squash message itself (squash-message.ts), so they never land. */
export function scanForNames(text: { title: string; added: readonly string[] }, names: readonly string[]): NameHit[] {
  const hits: NameHit[] = [];
  const added = text.added.filter(l => l.startsWith('+') && !l.startsWith('+++')).join('\n');
  names.forEach((name, i) => {
    const re = matcher(name);
    const where = re.test(text.title) ? 'title' : re.test(added) ? 'diff' : null;
    if (where) hits.push({ where, label: `customer #${i + 1}` });
  });
  return hits;
}

/** The text with every listed name replaced by its label (`customer #k`): for text that leaves HQ. */
export function maskNames(text: string, names: readonly string[]): string {
  return names.reduce((out, name, i) => out.replace(new RegExp(matcher(name), 'giu'), `[customer #${i + 1}]`), text);
}

type Car = { number: number; head: string; title: string };
/** The land veto port: null = clean (or no list) · else the hold reason. `read` = the car's squash message and added diff lines. */
export function cachedNameGuard(o: { listPath: string; cacheDir: string; read: (pr: Car) => { added: readonly string[] } | null }) {
  return (pr: Car): string | null => {
    if (!existsSync(o.listPath)) return null;
    const names = parseDenylist(readFileSync(o.listPath, 'utf8'));
    if (!names.length) return null;
    const file = join(o.cacheDir, `${pr.number}-${pr.head}.json`);
    let hits: NameHit[] | null = null;
    try { hits = JSON.parse(readFileSync(file, 'utf8')) as NameHit[]; } catch { /* not scanned yet */ }
    if (!hits) {
      const body = o.read(pr);
      if (!body) return null; // unreadable head: the next tick scans again (never cached)
      hits = scanForNames({ title: pr.title, added: body.added }, names);
      try { mkdirSync(o.cacheDir, { recursive: true }); writeFileSync(file, JSON.stringify(hits)); } catch { /* cache is an optimisation */ }
    }
    return hits.length ? `customer-name: ${hits.map(h => `${h.where} ${h.label}`).join(' · ')} — rename the PR title / drop the name from the added lines (a new commit · no history rewrite)` : null;
  };
}
