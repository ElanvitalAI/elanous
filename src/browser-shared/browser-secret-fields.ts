// A password stays a password when the page shows it as plain text («show the password»), and when it stands in the page's own markup.
// The AI is told that such a field is filled or empty. Its text is in no answer, no approval card and no picture.
import formFill from '../../graphs/policies/form-fill.yaml';
import policy from '../../graphs/policies/browser-page-interaction.yaml';

const NO_TEXT = ['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color', 'search'];

/** In-page function: is this an input that holds a password, whatever its type is now? */
export const SECRET_FIELD = `(el => {
  if (!el || el.tagName !== 'INPUT') return false;
  if (el.type === 'password') return true;
  if (${JSON.stringify(NO_TEXT)}.includes(el.type)) return false;
  const said = name => el.getAttribute(name) || '';
  if (/(^|\\s)(current|new)-password(\\s|$)/i.test(said('autocomplete'))) return true;
  const words = [said('name'), said('id'), said('placeholder'), said('aria-label'), ...Array.from(el.labels || []).map(label => label.textContent || '')].join(' ');
  return new RegExp(${JSON.stringify(policy.secret_field_words)}, 'i').test(words);
})`;

/** Statement: \`seen\` = every password field this world has met on the page. One the page turned into plain text later is still in it. */
export const REMEMBER_SECRETS = `
  const secretField = ${SECRET_FIELD};
  const seen = globalThis.__elanousSecrets ||= new WeakSet();
  const secrets = [];
  const roots = [document];
  for (let i = 0; i < roots.length && i < 200; i++) {
    for (const el of roots[i].querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') { try { if (el.contentDocument) roots.push(el.contentDocument); } catch {} }
      if (el.tagName === 'INPUT' && (seen.has(el) || secretField(el))) { seen.add(el); secrets.push(el); }
    }
  }
`;

/** What those fields hold now. For the app only: it takes these words out of what it hands on. Never run it in the AI's own world. */
export const SECRET_VALUES = `(() => { ${REMEMBER_SECRETS}
  return [...new Set(secrets.flatMap(el => [el.value, el.getAttribute('value') || '']).filter(Boolean))];
})()`;

// Always the same dots: a filled field looks filled and an empty one empty, and nobody can count the letters.
// They are painted, not loaded, so the page's own rules for pictures do not take them away.
const DOTS = Array.from({ length: 8 }, (_, at) => at * 10);
const COVER_LOOK = [
  ['transition', 'none'], ['animation', 'none'], ['-webkit-text-security', 'disc'], ['-webkit-text-fill-color', 'transparent'], ['text-shadow', 'none'],
  ['caret-color', 'transparent'], ['text-indent', '-9999px'], // no cursor and no marked text that ends where the password ends
  ['background-image', DOTS.map(() => 'radial-gradient(circle, currentColor 2.5px, transparent 3px)').join(', ')],
  ['background-position', DOTS.map(x => `${x}px 50%`).join(', ')],
  ['background-size', '8px 8px'], ['background-repeat', 'no-repeat'], ['background-origin', 'content-box'], ['background-clip', 'border-box'], ['background-attachment', 'scroll'],
];

/** Takes the text of every password field out of the picture. Answers whether there was anything to take out. */
export const COVER_SECRETS = `(() => { ${REMEMBER_SECRETS}
  const covered = globalThis.__elanousCovered ||= [];
  for (const el of secrets) {
    if (!el.value) continue;
    covered.push([el, el.getAttribute('style')]);
    for (const [name, value] of ${JSON.stringify(COVER_LOOK)}) el.style.setProperty(name, value, 'important');
  }
  return covered.length > 0;
})()`;
export const UNCOVER_SECRETS = `(() => {
  for (const [el, style] of (globalThis.__elanousCovered || []).splice(0).reverse()) { el.setAttribute('style', style ?? ''); if (style === null) el.removeAttribute('style'); }
})()`;

const { mask_in_text_min_chars: minChars, mask_in_text_min_digits: minDigits } = formFill.limits;

/** The answer without those words. Pictures are left as they are: they are covered before they are taken. */
export function withoutSecrets<T>(answer: T, values: readonly string[]): T {
  if (values.length === 0) return answer;
  const long = [...values].sort((a, b) => b.length - a.length);
  // Quotes and line ends look different inside JSON or markup.
  const looks = (value: string): string[] => [value, JSON.stringify(value).slice(1, -1), value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')];
  const clean = (text: string): string => {
    if (values.includes(text.trim())) return '[password]';
    for (const value of long) {
      // A few letters or digits stand in many other words and numbers of the page.
      if ([...value].length < (/^\d+$/.test(value) ? minDigits : minChars)) continue;
      for (const look of looks(value)) text = text.split(look).join('[password]');
    }
    return text;
  };
  const walk = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') return key === 'dataB64' ? value : clean(value);
    if (Array.isArray(value)) return value.map(item => walk(item));
    if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name)]));
    return value;
  };
  return walk(answer) as T;
}
