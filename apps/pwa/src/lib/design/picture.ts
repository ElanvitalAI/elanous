/**
 * DESIGN-DEVICE-FRAMES — a drawing as a PNG, made in the page itself: the same letters the person sees, on a phone as on a Mac, and nothing is left
 * on the computer that keeps the drawing. A picture made of an SVG cannot reach the page's own fonts, so the faces it uses travel inside it.
 */
export const PICTURE_SCALES = [1, 2, 3] as const;
export type PictureScale = (typeof PICTURE_SCALES)[number];
const MOST = 16_000_000; // 출처: the largest canvas Safari on an iPhone draws, 16.7 million points
export const fitsPicture = (width: number, height: number, scale: number): boolean => width * height * scale * scale <= MOST * (typeof navigator !== 'undefined' && /iPhone|iPad/u.test(navigator.userAgent) ? 1 : 6); // not-policy: other browsers draw far more

const kept = new Map<string, Promise<string>>();
function inside(url: string): Promise<string> {
  const had = kept.get(url);
  if (had) return had;
  const made = fetch(url).then(async (answer) => {
    if (!answer.ok) throw new Error('font');
    const blob = await answer.blob();
    return new Promise<string>((done, fail) => { const reader = new FileReader(); reader.onload = () => done(String(reader.result)); reader.onerror = () => fail(reader.error); reader.readAsDataURL(blob); });
  });
  kept.set(url, made); made.catch(() => kept.delete(url));
  return made;
}

/** The faces of this page a drawing names, as rules it can carry. */
async function faces(svg: string): Promise<string> {
  const rules: Promise<string>[] = [];
  for (const sheet of [...document.styleSheets]) {
    let list: CSSRule[];
    try { list = [...sheet.cssRules]; } catch { continue; } // a sheet of another address keeps its rules to itself
    for (const rule of list) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const family = rule.style.getPropertyValue('font-family').replace(/["']/gu, '').trim(), url = /url\(["']?([^"')]+)/u.exec(rule.style.getPropertyValue('src'))?.[1];
      // A code face is large: it goes along only where the drawing asks for it first.
      if (!url || !family || !new RegExp(`font-family="(?:&quot;JetBrains Mono&quot;, )?&quot;${family.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u').test(svg)) continue;
      const weight = rule.style.getPropertyValue('font-weight') || '400', slant = rule.style.getPropertyValue('font-style') || 'normal';
      if (slant !== 'normal' && !svg.includes('font-style="italic"')) continue;
      rules.push(inside(new URL(url, sheet.href ?? document.baseURI).href).then((data) => `@font-face{font-family:"${family}";src:url(${data});font-weight:${weight};font-style:${slant}}`, () => ''));
    }
  }
  return (await Promise.all(rules)).join('');
}

export async function pictureOf(svg: string, width: number, height: number, scale: number): Promise<Blob> {
  const style = await faces(svg), whole = style ? svg.replace(/^(<svg[^>]*>)/u, (head) => `${head}<style>${style}</style>`) : svg;
  const url = URL.createObjectURL(new Blob([whole], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.width = width; image.height = height;
    await new Promise<void>((done, fail) => { image.onload = () => done(); image.onerror = () => fail(new Error('picture')); image.src = url; });
    const canvas = document.createElement('canvas'), draw = (): void => { const pen = canvas.getContext('2d')!; pen.clearRect(0, 0, canvas.width, canvas.height); pen.drawImage(image, 0, 0, canvas.width, canvas.height); };
    canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
    draw();
    // Safari draws the first time before the letters inside the picture are ready.
    if (style) { await new Promise((next) => { requestAnimationFrame(() => requestAnimationFrame(next)); }); draw(); }
    return await new Promise<Blob>((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error('picture'))), 'image/png'));
  } finally { URL.revokeObjectURL(url); }
}

export function savePicture(blob: Blob, name: string): void {
  const link = document.createElement('a'), url = URL.createObjectURL(blob);
  link.href = url; link.download = `${name.replace(/[\\/:*?"<>|\n]+/gu, ' ').trim().slice(0, 80) || 'design'}.png`; // not-policy: a file name every system takes
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000); // wait-reason: the browser reads the file after the click · not-policy: long enough for a large one
}
