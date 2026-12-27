// BROWSER-OAUTH-ADAPTER (대표 12-06 20:2x «이제 엘라누스 브라우저가 있으니 데스크톱에서는 자체 브라우저로») — the pure rules of one
// OAuth approval driven in a browser: what the request carries, how a page is read (a small in-page script that returns facts
// only), what to do next (account · consent button · a person · wait), and when the loopback callback was reached.
// One door for every caller (body login · a remote MCP's OAuth · a compute grant «Accept»): the desktop's built-in browser
// runs it in a hidden tab (bridge action `oauth`, daemon tool desktop_browser_oauth); Aside and «send the URL to the person»
// are the fallbacks (src/kit/body-login). Passwords are never typed: a password / 2FA page is the person's.

/** One approval to drive. */
export interface OAuthRequest {
  /** Internal browser space selected by the verified caller; never model-facing. */
  readonly spaceMember?: string;
  readonly remoteHost?: string;
  /** Internal cancellation; never accepted from bridge arguments. */
  readonly signal?: AbortSignal;
  /** The provider's sign-in / consent URL (https). */
  readonly url: string;
  /** The callback is any http URL on these hosts (a loopback the caller replays); reaching it ends the run. */
  readonly callbackHosts: readonly string[];
  /** Pick this account on an account chooser (email) — null = the chooser is a person's choice. */
  readonly account: string | null;
  /** Buttons that may be pressed, in order of preference (consent / authorize pages only). */
  readonly approveButtons: readonly string[];
  /** Text that means «a person must act here» (password · 2-step verification). */
  readonly signedOutMarkers?: readonly string[];
  readonly humanMarkers: readonly string[];
  /** Steps (clicks) at most before the run gives the page to the person. */
  readonly maxSteps: number;
  /** Pages the run may press buttons on (the provider's sign-in hosts). Any other page = the person's. Empty = no page. */
  readonly autoHosts: readonly string[];
  /** What the person sees in the progress line («Signing in to agy on build-host»). */
  readonly label: string;
}

export type OAuthVerdict =
  | { kind: 'callback'; url: string }
  | { kind: 'human'; detail: string }
  | { kind: 'ambiguous'; detail: string }
  | { kind: 'unavailable'; detail: string };

/** Read a request from tool / bridge arguments; a malformed one is refused with a reason. */
export function parseOAuthRequest(args: Record<string, unknown>, defaults: { maxSteps: number }): OAuthRequest | { refused: string } {
  if (args.remoteHost !== undefined && (typeof args.remoteHost !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(args.remoteHost)))
    return { refused: 'remoteHost must be a host alias from world facts' };
  const url = typeof args.url === 'string' ? args.url : '';
  try { if (new URL(url).protocol !== 'https:') return { refused: 'the sign-in URL must be https' }; } catch { return { refused: 'url must be a sign-in URL' }; }
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 40) : []);
  const callbackHosts = list(args.callbackHosts);
  if (callbackHosts.length === 0) return { refused: 'callbackHosts must name the loopback host(s) the sign-in comes back to' };
  const steps = typeof args.maxSteps === 'number' && Number.isFinite(args.maxSteps) ? Math.max(1, Math.min(40, Math.floor(args.maxSteps))) : defaults.maxSteps;
  return {
    ...(typeof args.spaceMember === 'string' && args.spaceMember ? { spaceMember: args.spaceMember } : {}),
    url,
    remoteHost: typeof args.remoteHost === 'string' ? args.remoteHost : undefined,
    callbackHosts,
    account: typeof args.account === 'string' && args.account.trim() ? args.account.trim() : null,
    approveButtons: list(args.approveButtons),
    signedOutMarkers: list(args.signedOutMarkers),
    humanMarkers: list(args.humanMarkers),
    maxSteps: steps,
    autoHosts: list(args.autoHosts).map((h) => h.toLowerCase()),
    label: typeof args.label === 'string' && args.label.trim() ? args.label.trim().slice(0, 80) : 'Signing in',
  };
}

/** Is `target` the callback (http(s) on one of the callback hosts)? */
export function isOAuthCallback(target: string, callbackHosts: readonly string[]): boolean {
  try {
    const u = new URL(target);
    return (u.protocol === 'http:' || u.protocol === 'https:') && callbackHosts.includes(u.hostname);
  } catch { return false; }
}

/** What the in-page script reports (facts only — nothing secret leaves the page). */
export interface OAuthPageFacts {
  readonly title: string;
  /** Visible text of the page, cut (markers and the account chooser are read from it). */
  readonly text: string;
  /** Visible button / link labels. */
  readonly buttons: readonly string[];
  /** Visible account rows on a chooser (an email in their text). */
  readonly accounts: readonly string[];
  readonly challenge?: boolean;
  readonly signedOut?: boolean;
  readonly chooser: boolean;
}

/** The in-page script (an expression): visible text, button labels and account rows. */
export const OAUTH_FACTS_EXPRESSION = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const label = (el) => (el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\\s+/g, ' ').trim();
  const clickables = Array.from(document.querySelectorAll('button, a, [role=button], [role=link], input[type=submit], input[type=button], li[data-identifier], div[data-identifier]')).filter(vis);
  const text = (document.body ? document.body.innerText : '').slice(0, 6000);
  const emails = /[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+/;
  return {
    title: document.title || '',
    text,
    buttons: clickables.map(label).filter((t) => t && t.length <= 60).slice(0, 40),
    accounts: clickables.map(label).filter((t) => emails.test(t)).slice(0, 20),
    challenge: Array.from(document.querySelectorAll('input[type=password],input[autocomplete=one-time-code],iframe[src*="captcha" i],iframe[title*="captcha" i]')).some(vis),
    signedOut: Array.from(document.querySelectorAll('input[autocomplete=username],input[type=email]')).some(vis),
    chooser: /Choose an account|계정 선택|Use another account|다른 계정 사용/.test(text),
  };
})()`;

/** An in-page function body: click the first visible clickable whose label equals (or, for accounts, contains) `text`. */
export function oauthClickExpression(text: string, contains: boolean): string {
  return `(() => {
  const want = ${JSON.stringify(text)};
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const label = (el) => (el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\\s+/g, ' ').trim();
  const all = Array.from(document.querySelectorAll('button, a, [role=button], [role=link], input[type=submit], input[type=button], li[data-identifier], div[data-identifier]')).filter(vis);
  const hit = all.find((el) => ${contains ? 'label(el).toLowerCase().includes(want.toLowerCase())' : 'label(el) === want'});
  if (!hit) return false;
  hit.click();
  return true;
})()`;
}

export type OAuthStep =
  | { do: 'no-session' }
  | { do: 'click'; text: string; contains: boolean }
  | { do: 'human'; detail: string }
  | { do: 'ambiguous'; detail: string }
  | { do: 'wait' };

/** Is `pageUrl` on one of the provider hosts the run may act on (or a subdomain)? No list = any https page. */
export function onAutoHost(pageUrl: string, autoHosts: readonly string[]): boolean {
  try {
    const u = new URL(pageUrl);
    if (u.protocol !== 'https:') return false;
    // No provider hosts given = no page is known to be a sign-in page → nothing is pressed (the person's).
    if (autoHosts.length === 0) return false;
    const h = u.hostname.toLowerCase();
    return autoHosts.some((a) => h === a || h.endsWith(`.${a}`));
  } catch { return false; }
}

/** The next move on a page: a person's page first, a page off the provider's hosts is the person's too, then the account
 *  chooser, then a consent button; otherwise wait. */
export function oauthNextStep(facts: OAuthPageFacts, req: Pick<OAuthRequest, 'account' | 'approveButtons' | 'humanMarkers' | 'signedOutMarkers'> & { autoHosts?: readonly string[] }, pageUrl?: string): OAuthStep {
  const marker = req.humanMarkers.find((m) => facts.text.toLowerCase().includes(m.toLowerCase()));
  if (marker) return { do: 'human', detail: marker };
  if (pageUrl !== undefined && !onAutoHost(pageUrl, req.autoHosts ?? [])) return { do: 'human', detail: `a page outside the sign-in (${(() => { try { return new URL(pageUrl).hostname; } catch { return pageUrl.slice(0, 40); } })()})` };
  if (facts.challenge) return { do: 'human', detail: 'Verification required' };
  if (req.signedOutMarkers?.length && !facts.chooser &&
      (facts.signedOut || req.signedOutMarkers.some(m => facts.text.includes(m)))) return { do: 'no-session' };
  if (facts.chooser) {
    const want = req.account?.toLowerCase() ?? null;
    const hits = want ? facts.accounts.filter((a) => a.toLowerCase().includes(want)) : [];
    if (hits.length !== 1 || !want || !hits[0]!.toLowerCase().match(/[\w.+-]+@[\w.-]+/g)?.includes(want)) return { do: 'ambiguous', detail: req.account ?? '(no account given)' };
    return { do: 'click', text: req.account!, contains: true };
  }
  if (req.account && facts.text.toLowerCase().match(/[\w.+-]+@[\w.-]+/g)?.some(email => email !== req.account!.toLowerCase())) {
    return { do: 'ambiguous', detail: 'Check the signed-in account' };
  }
  for (const b of req.approveButtons) if (facts.buttons.includes(b)) return { do: 'click', text: b, contains: false };
  return { do: 'wait' };
}
