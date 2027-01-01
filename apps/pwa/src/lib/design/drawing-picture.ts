// A drawing of the project as a self-contained SVG picture inside another document, with our Korean font and embedded pictures inlined and no external addresses.
import { readDrawing } from './excalidraw-file';

const ASSETS = '/app/excalidraw-assets/';
const KOREAN_URL = `${ASSETS}korean/Gaegu-Hangul.woff2`;
const LATIN_URL = `${ASSETS}fonts/Excalifont/Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2`;
const KOREAN_RANGE = 'U+1100-11FF, U+3130-318F, U+AC00-D7A3';
const KOREAN_TEXT = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7A3]/u;
const LATIN_TEXT = /[\u0020-\u007E]/u;

const kept = new Map<string, Promise<string>>();

const toDataUrl = (bytes: Uint8Array, mime: string): string => {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(raw)}`;
};

function embedFont(url: string): Promise<string> {
  const had = kept.get(url);
  if (had) return had;
  const made = fetch(url).then(async (answer) => {
    if (!answer.ok) throw new Error(`Could not read font: ${url}`);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (!bytes.length) throw new Error(`Could not read font: ${url}`);
    return toDataUrl(bytes, 'font/woff2');
  });
  kept.set(url, made);
  made.catch(() => kept.delete(url));
  return made;
}

export async function drawingPicture(text: string): Promise<Blob | undefined> {
  const file = text.trim() ? readDrawing(text) : null, shown = file?.elements.filter((one) => one.isDeleted !== true) ?? [];
  if (!file || !shown.length) return undefined;
  const { library } = await import('./excalidraw-package');
  const { exportToSvg, restoreElements } = await library();
  type Export = Parameters<typeof exportToSvg>[0];
  const elements = restoreElements(shown as unknown as Parameters<typeof restoreElements>[0], null)
    .map((one) => (one.link ? { ...one, link: null } : one));
  const safeFiles = Object.fromEntries(
    Object.entries(file.files).filter(([, entry]) => {
      const dataURL = (entry as { dataURL?: unknown } | null)?.dataURL;
      return typeof dataURL === 'string' && dataURL.startsWith('data:');
    }),
  ) as Export['files'];
  const texts = elements.flatMap((one) => ('text' in one && typeof one.text === 'string' ? [one.text] : []));
  const hasKorean = texts.some((one) => KOREAN_TEXT.test(one));
  const hasLatin = texts.some((one) => LATIN_TEXT.test(one));
  const [koreanData, latinData] = await Promise.all([
    hasKorean ? embedFont(KOREAN_URL) : Promise.resolve(''),
    hasLatin ? embedFont(LATIN_URL).catch(() => '') : Promise.resolve(''),
  ]);
  const svg = await exportToSvg({
    elements: elements as Export['elements'],
    files: safeFiles,
    appState: { exportBackground: false, exportWithDarkMode: false },
    exportPadding: 8,
    skipInliningFonts: true,
  });
  const rules: string[] = [];
  if (koreanData) {
    for (const family of ['Xiaolai', 'Excalifont', 'Virgil']) {
      rules.push(`@font-face{font-family:"${family}";src:url(${koreanData}) format("woff2");unicode-range:${KOREAN_RANGE};font-display:swap;}`);
    }
  }
  if (latinData) {
    rules.push(`@font-face{font-family:"Excalifont";src:url(${latinData}) format("woff2");unicode-range:U+20-7E;font-display:swap;}`);
  }
  if (rules.length) {
    const style = svg.querySelector('style.style-fonts') ?? svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = rules.join('');
    if (!style.parentNode) (svg.querySelector('defs') ?? svg).appendChild(style);
  }
  const markup = svg.outerHTML || new XMLSerializer().serializeToString(svg);
  return new Blob([markup], { type: 'image/svg+xml' });
}
