import studio from '../../../../graphs/policies/studio-mcp.yaml';
import pack from '../../../../graphs/policies/booth-studio-panel-graphic.yaml';
import { isStyleKitUse, styleTokensForUse } from '../../../../src/design/style-kit-by-use.js';
import { listConfirmedStyleGuides } from '../../../../src/design/style-guide-store.js';
import type { PanelKind } from './booth-model.js';
import { panelTextPolicy } from './panel-text.js';

interface BrandPolicy {
  readonly highlight: string;
  readonly logoMime: Readonly<Record<string, string>>;
  readonly maxLogoBytes: number;
  readonly projectFile: string;
}

interface GraphicPolicy {
  readonly print: { dpi: number; bleedMm: number; maxPixels: number; maxEdgePx: number };
  readonly previewLongPx: number;
  readonly safeRatio: number;
  readonly wallTopClearM: number;
  readonly safeDashPx: number[];
  readonly logoHeightRatio: number;
  readonly textHeightWeights: { title: number; subtitle: number; body: number };
  readonly veilOpacity: number;
  readonly panelKinds: readonly PanelKind[];
  readonly bannerSizeM: readonly [number, number];
  readonly theme: { accent: string; secondary: string };
  readonly brand: BrandPolicy;
  readonly backgroundPrompt: string;
  readonly fontProbe: { sizePx: number; widthPx: number; heightPx: number; sample: string; fallbackFamilies: readonly string[] };
}

export const graphicPolicy = { ...pack, panelKinds: studio.app_bridge.panels } as GraphicPolicy;

export interface BrandKit {
  logoPath: string | null;
  /** Explicit provenance; absent in older kits whose logo origin is unknown. */
  logoSource?: 'brand' | 'previous-work';
  /** Design tokens may remain after its imported image is replaced or removed. */
  previousWorkUsed?: true;
  primary: string;
  secondary: string;
  highlight: string;
  titleFont: string;
  bodyFont: string;
  /** Set only while a panel wears the one colour of a chosen concept; never written to a kit file. */
  flat?: true;
}

export const brandPolicy = graphicPolicy.brand;

export function defaultBrandKit(): BrandKit {
  const { accent, secondary } = graphicPolicy.theme;
  return { logoPath: null, primary: accent, secondary, highlight: brandPolicy.highlight, titleFont: '', bodyFont: '' };
}

export function logoMime(name: string): string | undefined {
  if (!name || /[<>:"/\\|?*\x00-\x1f]/u.test(name) || name.startsWith('.')) return;
  const extension = name.split('.').pop()?.toLowerCase();
  if (extension && Object.hasOwn(brandPolicy.logoMime, extension)) {
    return brandPolicy.logoMime[extension];
  }
}

export function applyDesignBrand(kit: BrandKit, name: string, tokens: Readonly<Record<string, string>>): BrandKit {
  const color = (value: string | undefined, fallback: string) => {
    if (value && /^#[a-f\d]{3}$/i.test(value)) return `#${[...value.slice(1)].map(digit => digit + digit).join('')}`;
    return value && /^#[a-f\d]{6}$/i.test(value) ? value : fallback;
  };
  // The panel font picker takes one family, whereas Design tokens may contain
  // a CSS fallback list. Keep the first family and leave missing tokens alone.
  const font = (value: string | undefined, fallback: string) => {
    const match = value?.trim().match(/^(?:"([^"]*)"|'([^']*)'|([^,]*))/u);
    const first = (match?.[1] ?? match?.[2] ?? match?.[3])?.trim();
    return first && !/[\x00-\x1f]/u.test(first) ? first : fallback;
  };
  return { ...kit, logoPath: name, logoSource: 'previous-work', previousWorkUsed: true, primary: color(tokens['--accent'] ?? tokens['--primary'], kit.primary), secondary: color(tokens['--secondary'] ?? tokens['--bg'], kit.secondary), highlight: color(tokens['--highlight'], kit.highlight), titleFont: font(tokens['--font-display'], kit.titleFont), bodyFont: font(tokens['--font-body'], kit.bodyFont) };
}

export function brandColors(kit: BrandKit): readonly [string, string, string] {
  const colors = [kit.primary, kit.secondary, kit.highlight] as const;
  if (!colors.every(value => typeof value === 'string' && /^#[a-f\d]{6}$/iu.test(value))) {
    throw new Error('Invalid brand color');
  }
  return colors;
}

export function writeBrandKit(kit: BrandKit): string {
  const { logoPath, logoSource, previousWorkUsed, primary, secondary, highlight, titleFont, bodyFont } = kit;
  if (logoPath !== null && (typeof logoPath !== 'string' || !logoMime(logoPath))) throw new Error('Invalid logo path');
  if (logoSource !== undefined && (logoPath === null || !['brand', 'previous-work'].includes(logoSource))) throw new Error('Invalid logo source');
  if (previousWorkUsed !== undefined && previousWorkUsed !== true) throw new Error('Invalid previous work provenance');
  brandColors(kit);
  if (![titleFont, bodyFont].every(value => typeof value === 'string' && !/[\x00-\x1f]/u.test(value))) {
    throw new Error('Invalid font family');
  }
  return JSON.stringify({ logoPath, ...(logoSource === undefined ? {} : { logoSource }), ...(previousWorkUsed === undefined ? {} : { previousWorkUsed }), primary, secondary, highlight, titleFont, bodyFont });
}

export function readBrandKit(json: string): BrandKit {
  return JSON.parse(writeBrandKit(JSON.parse(json)));
}

export interface FontProbe {
  available(family: string, weight: string): boolean;
  supportsHangul(family: string, weight: string, sample: string): boolean;
}

export function fontFamilyCss(family: string): string {
  return family === 'sans-serif' ? family : `'${family.replace(/['\\]/gu, '\\$&')}'`;
}

export function resolveBrandFont(requested: string, text: string, weight: string, probe: FontProbe) {
  const sample = [...new Set(text.match(/\p{Script=Hangul}/gu))].join('');
  const usable = (family: string) => probe.available(family, weight) && (!sample || probe.supportsHangul(family, weight, sample));
  const family = [requested, ...panelTextPolicy().fontFamilies].find(name => name && usable(name)) ?? 'sans-serif';
  return { family, fallback: Boolean(requested && family !== requested) };
}

export interface UseKitRequest {
  /** What the graphic is for; every consumer resolving this key gets one kit. */
  use: string;
  /** Design project root holding the style-guide store. */
  repoRoot?: string;
  /** Resolve this exact confirmed version; omit for the latest confirmed one. */
  guideHash?: string;
}

export interface UseKit {
  use: string;
  guideHash: string | null;
  guide: string | null;
  sizeM: readonly [number, number];
  colors: readonly [string, string, string];
  fonts: { titleFont: string; bodyFont: string };
  /** The same resolved tokens that Design and Atelier consume at their entry points. */
  tokens: Readonly<Record<string, string>>;
}

/** One "use" resolves to exactly one kit: the same use gives every consumer —
 * Design and the Atelier booth alike — the same size, colours, fonts and the
 * same confirmed style guide. An unconfirmed or mismatched guide reference
 * resolves to no guide at all. */
export function resolveUseKit(request: UseKitRequest): UseKit {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(request.use)) throw new Error('Invalid guide use');
  const size = graphicPolicy.bannerSizeM as unknown as readonly [number, number];
  const tokens = isStyleKitUse(request.use) ? styleTokensForUse(request.use) : {};
  const defaults = defaultBrandKit();
  const kit = { ...defaults,
    primary: tokens['--accent'] ?? defaults.primary,
    secondary: tokens['--bg'] ?? defaults.secondary,
    highlight: tokens['--highlight'] ?? defaults.highlight,
    titleFont: tokens['--font-display']?.split(',')[0]?.trim() ?? defaults.titleFont,
    bodyFont: tokens['--font-body']?.split(',')[0]?.trim() ?? defaults.bodyFont,
  };
  const guides = request.repoRoot ? listConfirmedStyleGuides(request.repoRoot, request.use) : [];
  const guide = request.guideHash === undefined
    ? guides[guides.length - 1] ?? null
    : guides.find(entry => entry.hash === request.guideHash) ?? null;
  return {
    use: request.use,
    guideHash: guide?.hash ?? null,
    guide: guide?.text ?? null,
    sizeM: size,
    colors: brandColors(kit),
    fonts: { titleFont: kit.titleFont, bodyFont: kit.bodyFont },
    tokens,
  };
}
