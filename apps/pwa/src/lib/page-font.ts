// PAGE-KIT — a page made with the kit is written for Pretendard. The page's frame is closed (it may ask for nothing) and a saved file has no
// app beside it, so the font goes into the page: of the app's own pieces (app/fonts/pretendard-pieces.css, SIL OFL 1.1) those whose letters
// stand in the page. The whole file would add 2.7 MB to every page, and does not come through the relay.
import { pageKitTheme } from '../../../../src/design/page-kit/lay';

const FAMILY = 'Pretendard Variable';
export interface FontPiece { readonly url: string; readonly range: string }

/** The pieces this page of the app has in its own style sheets. */
function ownPieces(): FontPiece[] {
  // A page without the app's style sheets (a drawing outside a browser) has no pieces: the page is shown without them.
  return [...(document.styleSheets ?? [])].flatMap((sheet) => {
    let rules: CSSRule[];
    try { rules = [...sheet.cssRules]; } catch { return []; } // a sheet of another place cannot be read
    return rules.flatMap((rule) => {
      const style = rule.cssText.startsWith('@font-face') ? (rule as CSSFontFaceRule).style : null;
      if (style?.getPropertyValue('font-family').replace(/["']/g, '').trim() !== FAMILY) return [];
      const url = /url\(["']?([^"')]+)["']?\)/.exec(style.getPropertyValue('src'))?.[1];
      return url ? [{ url: new URL(url, sheet.href ?? document.baseURI).href, range: style.getPropertyValue('unicode-range') }] : [];
    });
  });
}

function holds(range: string, letters: ReadonlySet<number>): boolean {
  return range.split(',').some((part) => {
    const [from, to] = part.trim().slice(2).split('-').map((hex) => Number.parseInt(hex!, 16));
    for (let letter = from!; letter <= (to ?? from!); letter++) if (letters.has(letter)) return true;
    return false;
  });
}

const faces = new Map<string, Promise<string>>();
async function readFace({ url, range }: FontPiece, read: typeof fetch): Promise<string> {
  const response = await read(url);
  if (!response.ok) throw new Error(String(response.status));
  const bytes = new Uint8Array(await response.arrayBuffer());
  let raw = '';
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `@font-face{font-family:"${FAMILY}";font-weight:45 920;font-display:swap;src:url(data:font/woff2;base64,${btoa(raw)}) format("woff2");unicode-range:${range}}`;
}

/** Any other page stays as it is. Letters whose piece cannot be read fall back to the computer's own Korean font. */
export async function withPageFont(html: string, read: typeof fetch = fetch, pieces: () => readonly FontPiece[] = ownPieces): Promise<string> {
  if (pageKitTheme(html) === null || html.includes('data-kit-part="font"')) return html;
  const letters = new Set([...html].map((letter) => letter.codePointAt(0)!));
  const found = await Promise.all(pieces().filter((piece) => holds(piece.range, letters)).map((piece) => {
    const face = faces.get(piece.url) ?? readFace(piece, read);
    faces.set(piece.url, face);
    return face.catch(() => { faces.delete(piece.url); return ''; });
  }));
  const style = found.join('');
  return style ? html.replace(/<\/head\s*>/i, () => `<style data-kit-part="font">${style}</style></head>`) : html;
}
