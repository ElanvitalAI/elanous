// «Google로 계속», «네이버로 시작», «카카오로 로그인»: what the button looks like, what the provider's page says, and the next move.
// The page is only read: which way it goes follows from the policy, never from what a page tells somebody to do.
import policy from '../../graphs/policies/browser-provider-sign-in.yaml';
import interaction from '../../graphs/policies/browser-page-interaction.yaml';
import { accountPageExpression } from './sign-up-seen.js';

export type ProviderId = 'google' | 'naver' | 'kakao';
export type SignInWay = ProviderId | 'mail';
interface Provider { name: { en: string; ko: string }; words: string[]; hosts: string[]; basic_paths: string[]; button_frame?: string; scopes: string[]; needs_scope: boolean }
export const providerRules = policy as unknown as {
  order: SignInWay[]; run_ms: number; look_ms: number; back_looks: number; providers: Record<ProviderId, Provider>;
  start_words: string[]; start_chars: number; approve_buttons: string[]; more_words: string[]; refused_words: string[]; check_words: string[]; signed_out_buttons: string[];
};

/** The person's own order when it names every way once, else the policy's. */
export const signInOrder = (kept: unknown): readonly SignInWay[] =>
  Array.isArray(kept) && kept.length === providerRules.order.length && providerRules.order.every(way => kept.includes(way)) ? kept as SignInWay[] : providerRules.order;

/** The provider's own page: exact host, https. */
export function onProvider(id: ProviderId, url: string): boolean {
  try { const at = new URL(url); return at.protocol === 'https:' && providerRules.providers[id].hosts.includes(at.host); } catch { return false; }
}

const SHOWN = `const shown = el => { const r = el.getBoundingClientRect(), s = (el.ownerDocument.defaultView || window).getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0'; };
  const label = el => [el.innerText ?? el.textContent, el.getAttribute('aria-label'), el.value, el.title, ...Array.from(el.querySelectorAll?.('img[alt]') ?? []).map(img => img.alt)].find(text => text && String(text).trim()) || '';
  const plain = text => String(text).replace(/\\s+/g, ' ').trim();`;

/** Expression on the site's page → for each provider offered exactly once, where its button is. */
export const PROVIDER_BUTTONS = `(() => {
  ${SHOWN}
  const providers = ${JSON.stringify(Object.fromEntries(Object.entries(providerRules.providers).map(([id, one]) => [id, { words: one.words, frame: one.button_frame }])))};
  const start = ${JSON.stringify(providerRules.start_words)}, out = {};
  const buttons = Array.from(document.querySelectorAll('button, a, [role=button], input[type=submit], input[type=button]')).filter(el => shown(el) && !el.disabled);
  for (const [id, one] of Object.entries(providers)) {
    const frames = one.frame ? Array.from(document.querySelectorAll('iframe')).filter(el => shown(el) && (el.src === one.frame || el.src.startsWith(one.frame + '?'))) : [];
    const own = buttons.filter(el => { const text = plain(label(el)).toLowerCase(); return text.length <= ${providerRules.start_chars} && one.words.some(word => text.includes(word)) && start.some(word => text.includes(word)); });
    const hits = own.filter(el => !own.some(other => other !== el && other.contains(el)));
    const target = hits.length === 1 ? hits[0] : hits.length ? null : frames.length === 1 ? frames[0] : null;
    if (!target) continue;
    target.scrollIntoView?.({ block: 'center' });
    const r = target.getBoundingClientRect();
    out[id] = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return out;
})()`;

/** Expression on the site after the provider: «in» · «more» = joined, but the site still wants something agreed to · «out». */
export const BACK_ON_SITE = `(() => {
  ${SHOWN}
  const agree = ${JSON.stringify((interaction as { sign_up: { agree_words: string[] } }).sign_up.agree_words)};
  const boxes = Array.from(document.querySelectorAll('input[type=checkbox], [role=checkbox]')).map(el => [...Array.from(el.labels || []).map(one => one.textContent), label(el), el.parentElement?.textContent].join(' ').toLowerCase());
  if (Array.from(document.querySelectorAll('button, a, [role=button]')).some(el => shown(el) && ${JSON.stringify(providerRules.signed_out_buttons)}.includes(plain(label(el)).toLowerCase()))) return 'out';
  if (Object.keys(${PROVIDER_BUTTONS}).length) return 'out';
  if (Array.from(document.querySelectorAll('input[type=password]')).some(shown)) return 'out';
  if (boxes.some(text => agree.some(word => text.includes(word)))) return 'more';
  return ${accountPageExpression('sign-in')} ? 'in' : 'out';
})()`;

export interface ProviderPage { text: string; buttons: string[]; accounts: string[]; signedOut: boolean; check: boolean }
/** Expression on the provider's page → what is on it. The account names stay in the app. */
export const PROVIDER_PAGE = `(() => {
  ${SHOWN}
  const buttons = Array.from(document.querySelectorAll('button, a, [role=button], [role=link], input[type=submit], input[type=button], [data-identifier]')).filter(el => shown(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
  const mail = /[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+/;
  return {
    text: plain(document.body?.innerText ?? document.body?.textContent ?? '').slice(0, 8000).toLowerCase(),
    buttons: buttons.map(el => plain(label(el))).filter(text => text && text.length <= 60),
    accounts: [...new Set(buttons.map(el => el.getAttribute('data-identifier') || (mail.exec(plain(label(el))) || [])[0]).filter(Boolean))],
    signedOut: Array.from(document.querySelectorAll('input[type=password], input[type=email], input[autocomplete~="username"]')).some(shown),
    check: Array.from(document.querySelectorAll('input[autocomplete="one-time-code"], iframe[src*="captcha" i], iframe[title*="captcha" i]')).some(shown),
  };
})()`;

/** Expression that presses the one button with exactly this name, or the row of this account. True when it was there once. */
export const pressOnProvider = (what: { button: string } | { account: string }): string => `(() => {
  ${SHOWN}
  const want = ${JSON.stringify(what)};
  const all = Array.from(document.querySelectorAll('button, a, [role=button], [role=link], input[type=submit], input[type=button], [data-identifier]')).filter(el => shown(el) && !el.disabled);
  const hits = all.filter(el => want.button ? plain(label(el)) === want.button : el.getAttribute('data-identifier') === want.account || plain(label(el)).split(/[\\s()]+/).includes(want.account));
  const one = hits.filter(el => !hits.some(other => other !== el && other.contains(el)));
  if (one.length !== 1) return false;
  one[0].click();
  return true;
})()`;

/** The rights named in an address, Google with spaces, Kakao with commas. */
export function scopesIn(url: string): string[] {
  try { return (new URL(url).searchParams.get('scope') ?? '').split(/[\s,+]+/).filter(Boolean); } catch { return []; }
}

export type ProviderMove =
  | { do: 'press'; button: string }
  | { do: 'choose'; accounts: string[] }
  /** signed-out and refused: the next way. check and more: the person. */
  | { do: 'stop'; why: 'signed-out' | 'refused' | 'check' | 'more' }
  | { do: 'wait' };

export function providerMove(id: ProviderId, page: ProviderPage, url: string, scopes: readonly string[]): ProviderMove {
  const rules = providerRules.providers[id], has = (words: readonly string[]) => words.some(word => page.text.includes(word.toLowerCase()));
  if (has(providerRules.refused_words)) return { do: 'stop', why: 'refused' };
  if (page.check || has(providerRules.check_words)) return { do: 'stop', why: 'check' };
  if (page.signedOut) return { do: 'stop', why: 'signed-out' };
  const approve = providerRules.approve_buttons.find(name => page.buttons.includes(name));
  if (approve) {
    const basic = rules.basic_paths.some(path => new URL(url).pathname.startsWith(path));
    const more = has(providerRules.more_words) || scopes.some(scope => !rules.scopes.includes(scope)) || (rules.needs_scope && !scopes.length && !basic);
    return more ? { do: 'stop', why: 'more' } : { do: 'press', button: approve };
  }
  return page.accounts.length ? { do: 'choose', accounts: page.accounts } : { do: 'wait' };
}
