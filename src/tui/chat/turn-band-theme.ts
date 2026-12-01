// NEXT-TUI-USER-TURN-COLOR: the person's turn band. 대표 11-18 05:4x toned the first band (xterm 24 blue) down to a
// neutral grey just off the terminal background; 대표 12-01 09:5x: on the live OP seat that grey band left the person's
// lines indistinguishable from model output and tool rows. PERSON-UTTERANCE-COLOR: the band stays a quiet neutral
// grey, one step more visible, and the person's TEXT takes its own tinted foreground (dark: light sky · light: deep
// blue) — no other row on the screen is painted with it. Text reads at WCAG ≥ 4.5:1 on the band in both themes.
// The tokens live here only; log-view.ts (band) and queue-panel.ts (waiting rows: foreground only) paint with them.
// NO_COLOR is decided by the caller (unchanged).
import { detectTerminalBgLightness } from '../../code-edit/diff-render.js';

export type TurnBandTheme = 'dark' | 'light';

/** xterm-256 colours. 출처: xterm 256-colour cube (16–231) and grey ramp (232–255 = 8 + 10·(n−232) per channel). */
export const TURN_BAND_TOKENS: Readonly<Record<TurnBandTheme, { readonly bg: number; readonly fg: number }>> = {
  // 236 = #303030 on a black terminal (≈ 1.6:1 against black); 153 = #afd7ff (light sky) → ≈ 8.8:1 on the band.
  dark: { bg: 236, fg: 153 },
  // 254 = #e4e4e4 on a white terminal (≈ 1.3:1 against white); 25 = #005faf (deep blue) → ≈ 5.1:1 on the band.
  light: { bg: 254, fg: 25 },
};

/** Light only when the terminal says so (COLORFGBG); anything unknown is dark, as before. */
export function turnBandTheme(env: NodeJS.ProcessEnv = process.env): TurnBandTheme {
  return detectTerminalBgLightness(env) === true ? 'light' : 'dark';
}

/** The SGR parameters of the person's turn band for this terminal. */
export function userTurnBandSgr(env: NodeJS.ProcessEnv = process.env): string {
  const token = TURN_BAND_TOKENS[turnBandTheme(env)];
  return `48;5;${token.bg};38;5;${token.fg}`;
}

/** The SGR parameters of the person's text colour alone (a waiting line: the person's colour without the band). */
export function userTurnFgSgr(env: NodeJS.ProcessEnv = process.env): string {
  return `38;5;${TURN_BAND_TOKENS[turnBandTheme(env)].fg}`;
}
