// STYLE-KIT-BY-USE — the shared, workspace-local choices read by Design and Atelier.
// A use selects the complete starting style; content entry must not require a second style form.
export type StyleKitUse = 'newsletter' | 'thumbnail';

export interface UseStyleKit {
  readonly use: StyleKitUse;
  readonly tokens: Readonly<Record<string, string>>;
}

const KITS: Readonly<Record<StyleKitUse, UseStyleKit>> = {
  newsletter: {
    use: 'newsletter',
    tokens: {
      '--accent': '#365cff',
      '--bg': '#f4f1ea',
      '--highlight': '#d95d39',
      '--font-display': 'Georgia, serif',
      '--font-body': 'Inter, sans-serif',
    },
  },
  thumbnail: {
    use: 'thumbnail',
    tokens: {
      '--accent': '#ff5a36',
      '--bg': '#101114',
      '--highlight': '#ffd166',
      '--font-display': 'Inter, sans-serif',
      '--font-body': 'Inter, sans-serif',
    },
  },
};

export const STYLE_KIT_USES: readonly StyleKitUse[] = ['newsletter', 'thumbnail'];

export function styleKitForUse(use: StyleKitUse): UseStyleKit {
  return KITS[use];
}

export function isStyleKitUse(value: unknown): value is StyleKitUse {
  return typeof value === 'string' && STYLE_KIT_USES.includes(value as StyleKitUse);
}

export function styleTokensForUse(use: StyleKitUse): Readonly<Record<string, string>> {
  return styleKitForUse(use).tokens;
}

export function applyStyleKitToTokens(use: StyleKitUse, tokens: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  return { ...tokens, ...styleTokensForUse(use) };
}
