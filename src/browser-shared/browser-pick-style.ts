// BROWSER-PICK-STYLE-INSPECT (0.4.14 · «What did the pick actually capture») — what the picked element's computed
// styles say in the person's language, and the two copy actions the contract asks for: «Copy as CSS» and «Copy as
// tokens», where tokens are the active design system's tokens (the board's themeTokens — the same map
// DESIGN-BROWSER-ELEMENT-PICK maps layer colours to): nearest by ΔE for colours, exact for font family, font size and
// border radius. A value with no matching token stays the raw value — no new palette is invented.
// Pure module: the only input is the pick's computed styles (the pane already read them with PICK_STYLES_FUNCTION);
// the clipboard and the menu wiring live in browser-pane.ts.
import { deltaE, parseRgb } from '../webclone/color-perception.js';
import { isInvisibleColor } from '../design/token-adherence.js';

/** One row of the panel's style table. `token` null = no matching token — the raw value shows as is. */
export interface PickStyleRow {
  readonly property: string;
  readonly value: string;
  /** Nearest/exact token of the active design system (`--name`), null = none matched → the raw value shows. */
  readonly token: string | null;
  /** CIE76 ΔE for a colour match · 0 for an exact non-colour match. Absent when `token` is null. */
  readonly deltaE?: number;
}

/** The board's active design-system tokens (`themeTokens`), as browser-pick-to-layer receives them. */
export type ThemeTokens = Readonly<Record<string, string>>;

/** What the panel shows of the picked element (the contract's colour · type · spacing · corners). */
const PANEL_PROPS = [
  'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing',
  'text-align', 'padding', 'margin', 'gap', 'border-radius',
] as const;

/** Colour rows are ΔE-snapped, with the same role hints as browser-pick-to-layer (white text → `--accent-on`). */
const COLOR_ROLE: Readonly<Record<string, string>> = { color: 'foreground', 'background-color': 'fill' };

/** Non-colour rows are matched exactly — the same properties as the layer's tokenRefs. */
const EXACT_PROPS: readonly string[] = ['font-family', 'font-size', 'border-radius'];

/** Same role hints as browser-pick-to-layer: on a ΔE tie the token named for the role wins. */
const ROLE_HINT: Readonly<Record<string, RegExp>> = {
  fill: /^(?!.*-on$).*(?:^|-)(?:bg|surface|fill|background|accent)(?:-|$)/iu,
  foreground: /(?:^|-)(?:fg|text|ink|on|foreground)(?:-|$)/iu,
};

const normFont = (v: string): string => (v.split(',')[0] ?? '').trim().replace(/^["']|["']$/gu, '').toLowerCase();
const normLen = (v: string): string => v.trim().toLowerCase().replace(/\s+/gu, ' ');

/** The colour token nearest to `value` (CIE76 ΔE) — the same table and tie-break as browser-pick-to-layer. */
function nearestColorToken(value: string, themeTokens: ThemeTokens, role: string): { token: string; deltaE: number } | null {
  if (!value || isInvisibleColor(value) || !parseRgb(value)) return null;
  const hint = ROLE_HINT[role];
  const hinted = (token: string): boolean => Boolean(hint && hint.test(token.replace(/^--/u, '')));
  let best: { token: string; deltaE: number } | null = null;
  for (const [token, tokenValue] of Object.entries(themeTokens)) {
    const rgb = parseRgb(tokenValue);
    if (!rgb || rgb.a === 0) continue;
    const raw = deltaE(value, tokenValue);
    if (raw === null) continue;
    const d = Math.round(raw * 100) / 100;
    if (!best || d < best.deltaE || (d === best.deltaE && hinted(token) && !hinted(best.token))) best = { token, deltaE: d };
  }
  return best;
}

/** An exact token match for a non-colour value — font family by first family, lengths by literal value. */
function exactToken(property: string, value: string, themeTokens: ThemeTokens): string | null {
  if (!EXACT_PROPS.includes(property) || !value.trim()) return null;
  const want = property === 'font-family' ? normFont(value) : normLen(value);
  if (!want) return null;
  for (const [token, tokenValue] of Object.entries(themeTokens)) {
    if (property === 'font-family' ? !/font/iu.test(token) : false) continue;
    if (property === 'font-size' && !/text|font-size/iu.test(token)) continue;
    if (property === 'border-radius' && !/radius/iu.test(token)) continue;
    const have = property === 'font-family' ? normFont(tokenValue) : normLen(tokenValue);
    if (have === want) return token;
  }
  return null;
}

/** The panel's rows for the picked styles: colours ΔE-snapped, type/radius exact, the rest raw. */
export function pickStyleRows(styles: Readonly<Record<string, string>> | null | undefined, themeTokens: ThemeTokens): PickStyleRow[] {
  const rows: PickStyleRow[] = [];
  for (const property of PANEL_PROPS) {
    const value = styles?.[property];
    if (!value || !value.trim()) continue;
    const role = COLOR_ROLE[property];
    if (role) {
      const hit = nearestColorToken(value, themeTokens, role);
      rows.push(hit ? { property, value, token: hit.token, deltaE: hit.deltaE } : { property, value, token: null });
    } else if (EXACT_PROPS.includes(property)) {
      const token = exactToken(property, value, themeTokens);
      rows.push(token ? { property, value, token, deltaE: 0 } : { property, value, token: null });
    } else {
      rows.push({ property, value, token: null });
    }
  }
  return rows;
}

/** A copy line for `property`, skipping the noise the pane's copies skip (invisible colours · «normal» · «0px»). */
function copyLine(property: string, styles: Readonly<Record<string, string>>): string | null {
  const value = styles[property];
  if (!value || isInvisibleColor(value) || value === 'normal' || value === '0px') return null;
  return `${property}: ${value};`;
}

function copyBlock(props: readonly string[], styles: Readonly<Record<string, string>>): string[] {
  const lines: string[] = [];
  for (const property of props) { const line = copyLine(property, styles); if (line) lines.push(line); }
  return lines;
}

/** «Copy as CSS»: the panel's picked styles as CSS declarations. */
export function pickCssText(styles: Readonly<Record<string, string>> | null | undefined): string {
  if (!styles) return '';
  return copyBlock(PANEL_PROPS, styles).join('\n');
}

/**
 * «Copy as tokens»: the same values through the active design system — `prop: var(--token);` when a token matched,
 * the raw declaration when none did. Named design paths are annotated alongside the raw declaration.
 */
export function pickTokensText(styles: Readonly<Record<string, string>> | null | undefined, themeTokens: ThemeTokens): string {
  if (!styles) return '';
  const lines: string[] = [];
  for (const { property, token } of pickStyleRows(styles, themeTokens)) {
    const raw = copyLine(property, styles);
    if (!raw) continue;
    if (!token) lines.push(raw);
    else if (/^--[\w-]+$/u.test(token)) lines.push(`${property}: var(${token});`);
    else lines.push(`${raw} /* ${JSON.stringify(token).replace(/\*\//gu, '* /')} */`);
  }
  return lines.join('\n');
}
