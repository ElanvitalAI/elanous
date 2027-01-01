// A page that shows that an account really exists: the page after a sign-up, or the site after a sign-in. Its words are only looked at,
// never followed; the worst a false one can do is take the mark «가입 확인 안 됨» off a sign-in.
import policy from '../../graphs/policies/browser-new-password.yaml';

const rules = policy as { sign_up_done_words: string[]; not_done_words: string[] };

/** Expression → true when the page shows it. No password or code field is left, and nothing on it speaks of a mistake or a step to do. */
export const accountPageExpression = (after: 'sign-up' | 'sign-in'): string => `(() => {
  try {
    const shown = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
    if (Array.from(document.querySelectorAll('input[type=password], input[autocomplete~="one-time-code"], input[autocomplete~="username"]')).some(shown)) return false;
    const text = String(document.body.innerText ?? document.body.textContent ?? '').replace(/\\s+/g, ' ').trim().toLowerCase();
    if (!text || ${JSON.stringify(rules.not_done_words)}.some(word => text.includes(word))) return false;
    return ${after === 'sign-in'} || ${JSON.stringify(rules.sign_up_done_words)}.some(word => text.includes(word));
  } catch { return false; }
})()`;
