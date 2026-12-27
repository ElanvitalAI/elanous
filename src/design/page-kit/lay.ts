// PAGE-KIT — a page written with the kit's blocks becomes a whole page: sheet, colors, font names and pictures are laid in. Everything
// goes INTO the file, so the same page looks the same in the chat, saved, and published. A page without the mark is returned as it was.
import { pageArt } from './art.js';
import { PAGE_KIT_CSS } from './css.js';

export type PageTheme = Readonly<Record<string, string>>;
/** `<html data-kit="plum">`: the theme's name. */
const MARK = /<html\b[^>]*\bdata-kit\s*=\s*["']([\w-]+)["'][^>]*>/i;
/** How the picture of the first screen is cut, by the page's own number. */
const CUTS = ['arch', 'soft', 'leaf', 'flat'] as const;
const CUT = / data-cut="\w*"/;
/** A picture the model drew itself stays as it is; it is painted in the theme too, because it names the theme's colors. */
const OWN = 'own';
const SAFE_VALUE = /^[#\w\s.,()%"'/-]+$/;

export const pageKitTheme = (html: string): string | null => MARK.exec(html)?.[1] ?? null;

const LAID = /<(style|script) data-kit-part="[\w-]+">[\s\S]*?<\/\1>/g;
const PICTURE = /<(figure|div|span)\b([^>]*\bdata-art\s*=\s*["']([\w-]+)["'][^>]*)>\s*(?:<svg\b[\s\S]*?<\/svg>)?\s*<\/\1>/gi;

/** The page as the model wrote it, without what was laid in. */
export function pageSource(html: string): string {
  return pageKitTheme(html) === null ? html : html.replace(LAID, '').replace(CUT, '').replace(PICTURE, (all, tag: string, attrs: string, kind: string) => kind === OWN ? all : `<${tag}${attrs}></${tag}>`);
}

function rootCss(theme: PageTheme, font: string): string {
  const rows = Object.entries({ ...theme, font }).filter(([name, value]) => /^[\w-]+$/.test(name) && SAFE_VALUE.test(value));
  return `:root{${rows.map(([name, value]) => `--${name}:${value}`).join(';')}}`;
}

/** A form of a page nobody has connected yet keeps nothing, and says so. The one place that connects it replaces this script. */
const FORMS = `<script data-kit-part="forms">addEventListener('submit',function(e){var f=e.target;if(!f.matches||!f.matches('form[data-form]'))return;e.preventDefault();var p=f.querySelector('[role=status]')||f.appendChild(document.createElement('p'));p.setAttribute('role','status');p.textContent=/^ko/.test(document.documentElement.lang)?'미리 보기라서 아직 저장되지 않습니다.':'This is a preview: nothing is saved yet.'})</script>`;

/** Laying it twice, or with another theme, gives one sheet: the old parts are taken out first. */
export function layPageKit(html: string, themes: Readonly<Record<string, PageTheme>>, font: string, choose?: string): string {
  const mark = MARK.exec(html);
  if (!mark) return html;
  const id = choose && Object.hasOwn(themes, choose) ? choose : Object.hasOwn(themes, mark[1]!) ? mark[1]! : Object.keys(themes)[0]!;
  const page = Number(/\bdata-seed\s*=\s*["']?(\d{1,6})/i.exec(mark[0])?.[1] ?? 0);
  let out = html.replace(LAID, '')
    .replace(mark[0], mark[0].replace(/(\bdata-kit\s*=\s*["'])[\w-]+/i, `$1${id}`).replace(CUT, '').replace(/>$/, ` data-cut="${CUTS[page % CUTS.length]}">`));
  let count = 0;
  out = out.replace(PICTURE, (all, tag: string, attrs: string, kind: string) => {
    if (kind === OWN && /<svg\b/i.test(all)) return all;
    count += 1;
    const seed = Number(/\bdata-seed\s*=\s*["']?(\d{1,6})/i.exec(attrs)?.[1] ?? count);
    return `<${tag}${attrs}>${pageArt(kind, page * 31 + seed)}</${tag}>`;
  });
  const parts = `<style data-kit-part="theme">${rootCss(themes[id]!, font)}</style><style data-kit-part="sheet">${PAGE_KIT_CSS}</style>`;
  // Before the page's own <style>, so that what the model added for this one request still counts.
  const head = /<head\b[^>]*>/i.exec(out);
  out = head ? out.slice(0, head.index + head[0].length) + parts + out.slice(head.index + head[0].length) : out.replace(MARK, (tag) => `${tag}<head>${parts}</head>`);
  return /<\/body\s*>/i.test(out) ? out.replace(/<\/body\s*>/i, `${FORMS}</body>`) : out + FORMS;
}
