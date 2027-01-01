// BROWSER-SITE-QUESTION-ON-THE-PHONE — the words and the shape both sides of the question share. Names of sites only: never a full
// address, a page title, typed text, a password or a code.
import { browserApprovalWords } from './browser-approval-words.js';

export const OWNER_QUESTION_PATH = '/v1/browser/owner-question';
/** Who raised the card. Only the owner sees it in the list and only the owner can answer it (decisions-route.ts). */
export const OWNER_QUESTION_CARD_AGENT = 'elanous-browser';
export const OWNER_QUESTION_EXPIRED = 'This question has expired and can no longer be answered.';
/** One question a run needs has at most this many sites in it; the rest is left out of the text. */
const SITES_SHOWN = 5; // not-policy: the length of one sentence, not an operating value

export interface OwnerQuestion { readonly host: string; readonly sites: readonly string[]; readonly locale: string; readonly choices?: readonly { id: string; label: string }[]; readonly reason?: string; readonly allowAlways?: boolean; readonly kind?: 'site-open' | 'handoff' | 'account-choice' | 'tab-choice' }
/** wait = nobody pressed yet · sent = the card is really in a phone channel. */
export interface OwnerAnswer { readonly answer: 'wait' | 'allow' | 'allow-always' | 'deny' | string; readonly sent: boolean }

/** A host as `URL.host` writes it. Anything with a path, a query, a user or a space is no host. */
export function plainHost(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > 260) return null;
  try { const url = new URL(`https://${raw}`); return url.host === raw || `${url.host}:443` === raw ? raw : null; } catch { return null; }
}

export function parseOwnerQuestion(raw: unknown): OwnerQuestion | null {
  const q = raw as { host?: unknown; sites?: unknown; locale?: unknown; choices?: unknown; reason?: unknown; allowAlways?: unknown; kind?: unknown } | null;
  const host = plainHost(q?.host);
  if (!host || !Array.isArray(q!.sites)) return null;
  const sites = q!.sites.map(plainHost);
  if (sites.includes(null)) return null;
  const choices = Array.isArray(q?.choices) ? q.choices.flatMap((item) => {
    const row = item as { id?: unknown; label?: unknown };
    return typeof row.id === 'string' && /^[a-z0-9_-]{1,40}$/u.test(row.id) && typeof row.label === 'string' && row.label.trim() ? [{ id: row.id, label: row.label.trim().slice(0, 80) }] : [];
  }).slice(0, 8) : [];
  return { host, sites: (sites as string[]).slice(0, SITES_SHOWN), locale: q!.locale === 'ko' ? 'ko' : 'en', ...(choices.length ? { choices } : {}), ...(typeof q!.reason === 'string' && q!.reason ? { reason: q!.reason.slice(0, 80) } : {}), allowAlways: q!.allowAlways !== false, ...(q?.kind === 'handoff' || q?.kind === 'account-choice' || q?.kind === 'tab-choice' ? { kind: q.kind } : {}) };
}

export function ownerQuestionText(q: OwnerQuestion): { title: string; detail: string; note: string; open: string; always: string; no: string } {
  const words = (s: string) => browserApprovalWords(s, q.locale);
  if (q.kind === 'handoff') return {
    title: words('Finish sign-in in the Elanous browser'),
    detail: q.reason ?? words('Finish the sign-in in the Elanous browser, then press Done.'),
    note: words('The job waits here and continues once the browser shows that sign-in is complete.'),
    open: words('I finished and pressed Done'), always: '', no: words('Not now'),
  };
  if (q.kind === 'tab-choice') return {
    title: words('All tabs of the AI are in use. Which one may be closed?'),
    detail: words('It wants to open {host}. The tab you pick is closed; its address is kept.').replace('{host}', () => q.host),
    note: words('Nothing opens until you answer. The same question is on the computer; one answer is enough.'),
    open: '', always: '', no: words('Not now'),
  };
  if (q.kind === 'account-choice') return {
    title: words('Which saved sign-in should Elanous use for {host}?').replace('{host}', () => q.host),
    detail: words('The AI sees neither the names of the accounts nor the passwords.'),
    note: words('Nothing is filled in until you answer. The same question is on the computer; one answer is enough.'),
    open: '', always: '', no: words('Not now'),
  };
  return {
    title: words(q.choices?.length ? 'Which browser box should sign in to {host}?' : 'Let Elanous open {host}?').replace('{host}', () => q.host),
    detail: `${words('It is working on {sites} and asked for another site.').replace('{sites}', () => q.sites.join(', '))}${q.reason ? ` ${q.reason}` : ''}`,
    note: words(q.choices?.length ? 'Nothing opens until you answer. The same question is on the computer; one answer is enough.'
      : 'Nothing opens until you answer, here or on the computer. A yes also counts for reading and choosing on this site during this job.'),
    open: words('Open this site'), always: words('Always for this site'), no: words('Not now'),
  };
}
