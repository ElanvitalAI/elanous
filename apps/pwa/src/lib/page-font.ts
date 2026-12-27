// PAGE-KIT — a page made with the kit is written for Pretendard. The page's frame is closed (it may ask for nothing) and a saved file has no
// app beside it, so the font goes into the page. It is the app's own file (SIL OFL 1.1, app/fonts/Pretendard-LICENSE.txt), about 2.7 MB as text.
import { pageKitTheme } from '../../../../src/design/page-kit/lay';

const PRETENDARD = new URL('../app/fonts/PretendardVariable.woff2', import.meta.url).href;
let face: Promise<string> | null = null;

async function readFace(read: typeof fetch): Promise<string> {
  const response = await read(PRETENDARD);
  if (!response.ok) throw new Error(String(response.status));
  const bytes = new Uint8Array(await response.arrayBuffer());
  let raw = '';
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `<style data-kit-part="font">@font-face{font-family:"Pretendard Variable";font-weight:45 920;font-display:swap;src:url(data:font/woff2;base64,${btoa(raw)}) format("woff2")}</style>`;
}

/** Any other page, and a page whose font cannot be read, stays as it is: it falls back to the computer's own Korean font. */
export async function withPageFont(html: string, read: typeof fetch = fetch): Promise<string> {
  if (pageKitTheme(html) === null || html.includes('data-kit-part="font"')) return html;
  face ??= readFace(read);
  try {
    const style = await face;
    return html.replace(/<\/head\s*>/i, () => `${style}</head>`);
  } catch { face = null; return html; }
}
