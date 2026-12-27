export interface PaletteRow { hex: string; share: number }

/** Merge colours into four-bit RGB buckets and return their share of painted area. */
export function paletteFromCounts(counts: readonly { hex: string; area: number }[]): PaletteRow[] {
  const buckets = new Map<string, number>();
  for (const { hex, area } of counts) {
    const match = /^#([\da-f]{6})$/i.exec(hex);
    if (!match || !Number.isFinite(area) || area <= 0) continue;
    const rgb = match[1];
    const key = `#${rgb[0]}${rgb[0]}${rgb[2]}${rgb[2]}${rgb[4]}${rgb[4]}`.toUpperCase();
    buckets.set(key, (buckets.get(key) ?? 0) + area);
  }
  const total = [...buckets.values()].reduce((a, b) => a + b, 0);
  return [...buckets.entries()]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, 12)
    .map(([hex, area]) => ({ hex, share: area / total }));
}

export async function paletteFromPage(evaluate: (expression: string) => Promise<unknown>): Promise<PaletteRow[]> {
  const result = await evaluate(PAGE_COLOURS_SCRIPT);
  if (!Array.isArray(result) || !result.every(row => row && typeof row.hex === 'string' && typeof row.area === 'number' && Number.isFinite(row.area) && row.area >= 0)) throw new Error('The page did not return colour measurements.');
  return paletteFromCounts(result);
}

export async function paletteFromImage(image: Uint8Array): Promise<PaletteRow[]> {
  const { default: sharp } = await import('sharp');
  const pixels = await sharp(image, { limitInputPixels: 40000000 }).resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true }).ensureAlpha().raw().toBuffer();
  return paletteFromPixels(pixels);
}

export function paletteFromPixels(rgba: Uint8Array): PaletteRow[] {
  const counts = new Map<string, number>();
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue;
    const hex = `#${[rgba[i], rgba[i + 1], rgba[i + 2]].map(n => n.toString(16).padStart(2, '0')).join('')}`;
    counts.set(hex, (counts.get(hex) ?? 0) + rgba[i + 3] / 255);
  }
  return paletteFromCounts([...counts].map(([hex, area]) => ({ hex, area })));
}

/** Evaluate in the page; hidden or unpainted elements do not contribute. */
export const PAGE_COLOURS_SCRIPT = `(() => {
  const counts = new Map();
  for (const element of document.querySelectorAll('*')) {
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) continue;
    const rect = element.getBoundingClientRect();
    const area = Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0)) * Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
    if (!area) continue;
    const colours = [style.backgroundColor];
    const hasText = element.childNodes && typeof element.childNodes[Symbol.iterator] === 'function'
      ? [...element.childNodes].some(node => node && node.nodeType === 3 && /\\S/.test(node.textContent || ''))
      : typeof element.textContent === 'string' && /\\S/.test(element.textContent);
    if (hasText) colours.push(style.color);
    if (parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none' && style.borderTopStyle !== 'hidden') colours.push(style.borderTopColor);
    for (const colour of colours) {
      const m = /^rgba?\\(\\s*(\\d+)[,\\s]+(\\d+)[,\\s]+(\\d+)(?:\\s*[,/]\\s*([\\d.]+))?\\s*\\)$/.exec(colour);
      if (!m || (m[4] !== undefined && Number(m[4]) === 0)) continue;
      const hex = '#' + m.slice(1, 4).map(n => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase();
      counts.set(hex, (counts.get(hex) || 0) + area * (m[4] === undefined ? 1 : Number(m[4])));
    }
  }
  return [...counts].map(([hex, area]) => ({ hex, area }));
})()`;
