// BROWSER-AGENT-PLAYTEST P1 — the bug card model of the exploratory playtest lane. An explorer (later: the agent driving
// the Elanous browser) proposes «I did these steps, I expected this, I saw that». A card is filed only when the steps,
// replayed from scratch, break the expectation again — otherwise it is marked «unreproducible» (no invented bugs). The
// steps + expectation are the card's recipe: after a fix the same recipe re-checks it (fixed / still open).
// Scope (fail closed): steps may only open the allowed origins (our app · the local preview), within a step cap — the caller
// passes the policy values. Exploration results never feed deterministic PASS/FAIL scenario verdicts.
// The page is reached through a PlaytestDriver. Filing a reproduced bug also registers its repair cell.
// P2: a driver may refuse a step itself (PlaytestRefusal) — the run's bound is reached («상한 도달»: the card is filed as
// «cap-reached», never as a verdict), or the page left the allowed origins / the step would submit, pay or send.
import { createHash } from 'node:crypto';
import { redactSecretText } from '../debug/secret-redaction.js';

export type PlaytestStep =
  | { readonly kind: 'open'; readonly url: string }
  | { readonly kind: 'click'; readonly selector: string }
  | { readonly kind: 'type'; readonly selector: string; readonly text: string };

/** Declarative, so a card can be saved and replayed: what must hold on the page after the steps. */
export type PlaytestExpect =
  | { readonly kind: 'text-includes'; readonly value: string }
  | { readonly kind: 'text-excludes'; readonly value: string }
  | { readonly kind: 'title-is'; readonly value: string }
  | { readonly kind: 'url-is'; readonly value: string };

export interface PlaytestView { readonly url: string; readonly title: string; readonly text: string }

export interface PlaytestDriver<View extends PlaytestView = PlaytestView> {
  /** A fresh session (no state from an earlier run): every replay starts here. */
  reset(): Promise<void>;
  step(step: PlaytestStep): Promise<void>;
  view(): Promise<View>;
}

export interface PlaytestScope { readonly origins: readonly string[]; readonly maxSteps: number }

/** open · unreproducible (no invented bugs) · fixed · cap-reached (the run's bound stopped the replay: no verdict). */
export type BugCardStatus = 'open' | 'unreproducible' | 'fixed' | 'cap-reached';

/** The card's mark when the run's bound stopped its replay. */
export const CAP_REACHED_MARK = '상한 도달';

/** A driver's own refusal of a step: `cap` = the run's bound is reached · `scope` = outside the allowed origins ·
 *  `action` = the step would submit, pay or send (needs a person). Nothing past it runs. */
export class PlaytestRefusal extends Error {
  constructor(readonly kind: 'cap' | 'scope' | 'action', message: string) { super(message); }
}

export interface BugCard {
  readonly id: string;
  readonly title: string;
  readonly steps: readonly PlaytestStep[];
  readonly expect: PlaytestExpect;
  /** What the replay saw (bounded) — the «actual» of the card. */
  readonly actual: string;
  readonly status: BugCardStatus;
}

const MAX_TEXT = 2000; // not-policy: a step or expectation value is a short UI string
const MAX_ACTUAL = 500; // not-policy: card display bound

export function expectationHolds(expect: PlaytestExpect, view: PlaytestView): boolean {
  switch (expect.kind) {
    case 'text-includes': return view.text.includes(expect.value);
    case 'text-excludes': return !view.text.includes(expect.value);
    case 'title-is': return view.title === expect.value;
    case 'url-is': return view.url === expect.value;
  }
}


const shortText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_TEXT && !/[\u0000-\u001f]/u.test(v);

/** Selectors that name a credential field (password · one-time code · PIN · card · token · secret). */
const CREDENTIAL_FIELD = /pass|pwd|secret|token|otp|one-time|\bpin\b|cvv|cvc|card-?number|\bcc-/i;

/** The http(s) origin of an absolute address (scheme + host + port), or '' when it is unreadable, credentialed or not web. */
export function webOrigin(url: string): string {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password ? u.origin : '';
  } catch { return ''; }
}

/** Why the steps are out of scope, or null when they may run. Fail closed: no steps, an unparsable or foreign URL, a secret.
 *  Too many steps is not «out of scope»: it is the run's bound (stepCapRefusal → a «상한 도달» card). */
export function scopeRefusal(steps: readonly PlaytestStep[], scope: PlaytestScope): string | null {
  if (!Number.isInteger(scope.maxSteps) || scope.maxSteps < 1 || !Array.isArray(scope.origins) || !scope.origins.length) return 'no playtest scope';
  if (!steps.length) return 'no steps';
  if (steps[0]!.kind !== 'open') return 'the first step must open a page';
  for (const s of steps) {
    const refused = stepRefusal(s, scope.origins);
    if (refused) return refused;
  }
  return null;
}

/** The policy's recipe-step bound: a recipe longer than it is capped before the driver runs any of it (no step runs). */
export function stepCapRefusal(steps: readonly PlaytestStep[], scope: PlaytestScope): string | null {
  if (steps.length <= scope.maxSteps) return null;
  return `${CAP_REACHED_MARK} · step ${scope.maxSteps + 1}/${steps.length} and the ${steps.length - scope.maxSteps - 1} after it refused · the recipe holds more than ${scope.maxSteps} steps; none run`;
}

/** Why one step may not run (a recipe's or an explorer's), or null. Shared by the recipe check and the agent-drive driver. */
export function stepRefusal(s: PlaytestStep, origins: readonly string[]): string | null {
  // A recipe is stored and replayed: a typed value that reads as a credential never enters one.
  if (s.kind === 'type' && redactSecretText(s.text) !== s.text) return 'a typed value looks like a secret; recipes never store one';
  // A short secret is below any redactor's minimum: typing into a credential-looking field is refused by the field itself.
  if (s.kind === 'type' && CREDENTIAL_FIELD.test(s.selector)) return 'recipes never type into a credential field';
  if (s.kind !== 'open') return null;
  const origin = webOrigin(s.url);
  if (!origin || !origins.includes(origin)) return `outside the playtest scope: ${origin || 'unreadable address'}`;
  // A recipe addresses pages by path. A query or fragment can carry a session, a token or an API key (the redactor does not
  // know every name), and the recipe is stored — so neither is accepted (fail closed; an allow-list of params is a follow-up).
  const u = new URL(s.url);
  if (u.search || u.hash) return 'a recipe opens pages by path only: no query or fragment';
  return null;
}

/** A saved card → a card, or null when anything is malformed (a recipe that cannot be trusted is not replayed). */
export function parseBugCard(value: unknown): BugCard | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== 'string' || !shortText(v.title) || typeof v.actual !== 'string' || v.actual.length > MAX_ACTUAL + 1) return null;
  if (v.status !== 'open' && v.status !== 'unreproducible' && v.status !== 'fixed' && v.status !== 'cap-reached') return null;
  if (!Array.isArray(v.steps) || !v.steps.length) return null;
  const steps: PlaytestStep[] = [];
  for (const raw of v.steps) {
    const s = raw as Record<string, unknown> | null;
    if (!s || typeof s !== 'object') return null;
    if (s.kind === 'open' && shortText(s.url)) steps.push({ kind: 'open', url: s.url });
    else if (s.kind === 'click' && shortText(s.selector)) steps.push({ kind: 'click', selector: s.selector });
    else if (s.kind === 'type' && shortText(s.selector) && typeof s.text === 'string' && s.text.length <= MAX_TEXT) steps.push({ kind: 'type', selector: s.selector, text: s.text });
    else return null;
  }
  const e = v.expect as Record<string, unknown> | null;
  if (!e || typeof e !== 'object' || !['text-includes', 'text-excludes', 'title-is', 'url-is'].includes(String(e.kind)) || !shortText(e.value)) return null;
  const expect = { kind: e.kind, value: e.value } as PlaytestExpect;
  if (v.id !== bugCardId(steps, expect)) return null;
  return { id: v.id, title: v.title, steps, expect, actual: v.actual, status: v.status };
}

/** Canonical: fixed field order per step kind, so a saved card re-hashes to the same id whatever its key order was.
 *  The board stores this recipe identity too; a saved card with a different recipe hash is refused. */
export function bugCardId(steps: readonly PlaytestStep[], expect: PlaytestExpect): string {
  const canonical = [
    steps.map((s) => (s.kind === 'open' ? ['open', s.url] : s.kind === 'click' ? ['click', s.selector] : ['type', s.selector, s.text])),
    [expect.kind, expect.value],
  ];
  return `bug-${createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 12)}`;
}

/** Replay the recipe from a fresh session. Out of scope → refused before the driver is touched. */
export async function replayRecipe<View extends PlaytestView>(driver: PlaytestDriver<View>, steps: readonly PlaytestStep[], expect: PlaytestExpect, scope: PlaytestScope): Promise<{ refused: string } | { capped: string } | { holds: boolean; view: View }> {
  // Scope first (a foreign or secret step anywhere refuses the recipe outright), then the step bound — both before the driver.
  const refused = scopeRefusal(steps, scope);
  if (refused) return { refused };
  const capped = stepCapRefusal(steps, scope);
  if (capped) return { capped };
  // A click or a redirect can leave the allowed origins: the page is checked after every step, not only the open strings.
  // The verdict uses the SAME view whose origin was just checked — a second read could land on a page that redirected away.
  let view: View | undefined;
  let i = 0;
  try {
    await driver.reset();
    for (const s of steps) {
      i += 1;
      await driver.step(s);
      view = await driver.view();
      const at = webOrigin(view.url);
      if (!at || !scope.origins.includes(at)) return { refused: `left the playtest scope after step ${i}: ${at || 'unreadable address'}` };
    }
  } catch (err) {
    // The driver's own refusal ends the replay at that step; anything else is a real failure of the run (not a card).
    if (!(err instanceof PlaytestRefusal)) throw err;
    const at = Math.max(i, 1);
    if (err.kind === 'cap') return { capped: `${CAP_REACHED_MARK} · step ${at}/${steps.length} and the ${steps.length - at} after it refused · ${err.message}` };
    return { refused: `step ${at} refused: ${err.message}` };
  }
  return { holds: expectationHolds(expect, view!), view: view! };
}

/** What the card keeps of a page: origin + path (no query, fragment or userinfo), and title + text masked BEFORE the cut. */
const actualOf = (view: PlaytestView): string => {
  let where = '';
  try { const u = new URL(view.url); where = `${u.origin}${u.pathname}`; } catch { where = '(unreadable address)'; }
  const line = redactSecretText(`${where} · «${view.title}» · ${view.text.replace(/\s+/g, ' ').trim()}`);
  return line.length > MAX_ACTUAL ? `${line.slice(0, MAX_ACTUAL)}…` : line;
};

/** An explorer's claim → a card. Filed «open» only if a fresh replay breaks the expectation; else «unreproducible». */
export async function fileBugCard(driver: PlaytestDriver, claim: { title: string; steps: readonly PlaytestStep[]; expect: PlaytestExpect }, scope: PlaytestScope): Promise<BugCard | { refused: string }> {
  if (!shortText(claim.title)) return { refused: 'a card needs a short one-line title' };
  const run = await replayRecipe(driver, claim.steps, claim.expect, scope);
  if ('refused' in run) return run;
  const card = { id: bugCardId(claim.steps, claim.expect), title: claim.title, steps: [...claim.steps], expect: claim.expect };
  // The bound stopped the replay: the card is kept as a recipe for a later run, marked «상한 도달» — never open or unreproducible.
  if ('capped' in run) return { ...card, actual: run.capped, status: 'cap-reached' };
  const result: BugCard = { ...card, actual: actualOf(run.view), status: run.holds ? 'unreproducible' : 'open' };
  if (result.status === 'open') {
    const { registerPlaytestCell } = await import('./browser-playtest-cell.js');
    registerPlaytestCell(result);
  }
  return result;
}

/** After a fix: the same recipe again. Holds → «fixed»; still broken → «open» with the new actual. A «fixed» card replays
 *  too (a regression re-opens it) and a «cap-reached» card gets its verdict now; only «unreproducible» is left as it is. */
export async function recheckBugCard(driver: PlaytestDriver, card: BugCard, scope: PlaytestScope): Promise<BugCard | { refused: string }> {
  if (card.status === 'unreproducible') return card;
  const run = await replayRecipe(driver, card.steps, card.expect, scope);
  if ('refused' in run) return run;
  if ('capped' in run) return { ...card, actual: run.capped, status: 'cap-reached' };
  return { ...card, actual: actualOf(run.view), status: run.holds ? 'fixed' : 'open' };
}
