// The themes a person can choose without Ghostty, and the ones found when a config names them and no theme file lies on this computer.
// Texts = the theme files of iTerm2-Color-Schemes (MIT, https://github.com/mbadolato/iTerm2-Color-Schemes), as Ghostty ships them. The colours
// come from Catppuccin, Dracula, Nord, Gruvbox, Rosé Pine, Solarized, One Half and Tokyo Night (all MIT or Apache-2.0).
import type { Hex, TerminalLook } from './look.js';

/** name | background foreground cursor cursor-text selection-background selection-foreground | palette 0-15 */
const THEMES = `
Catppuccin Mocha|1e1e2e cdd6f4 f5e0dc 1e1e2e f5e0dc 1e1e2e|45475a f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 bac2de 585b70 f7aec2 c2ecbf fcd682 aeccfc f398da b1eae1 a6adc8
Catppuccin Latte|eff1f5 4c4f69 dc8a78 eff1f5 dc8a78 eff1f5|bcc0cc d20f39 40a02b df8e1d 1e66f5 ea76cb 179299 5c5f77 acb0be e7103f 46b02f e49931 3878f6 ef95d7 19a1a8 6c6f85
Dracula|282a36 f8f8f2 f8f8f2 282a36 44475a ffffff|21222c ff5555 50fa7b f1fa8c bd93f9 ff79c6 8be9fd f8f8f2 6272a4 ff6e6e 69ff94 ffffa5 d6acff ff92df a4ffff ffffff
Nord|2e3440 d8dee9 eceff4 282828 eceff4 4c566a|3b4252 bf616a a3be8c ebcb8b 81a1c1 b48ead 88c0d0 e5e9f0 596377 bf616a a3be8c ebcb8b 81a1c1 b48ead 8fbcbb eceff4
Gruvbox Dark|282828 ebdbb2 ebdbb2 282828 665c54 ebdbb2|282828 cc241d 98971a d79921 458588 b16286 689d6a a89984 928374 fb4934 b8bb26 fabd2f 83a598 d3869b 8ec07c ebdbb2
Rose Pine|191724 e0def4 e0def4 191724 403d52 e0def4|26233a eb6f92 31748f f6c177 9ccfd8 c4a7e7 ebbcba e0def4 6e6a86 eb6f92 31748f f6c177 9ccfd8 c4a7e7 ebbcba e0def4
TokyoNight|1a1b26 c0caf5 c0caf5 15161e 33467c c0caf5|15161e f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff a9b1d6 414868 f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff c0caf5
iTerm2 Solarized Dark|002b36 839496 839496 073642 073642 93a1a1|073642 dc322f 859900 b58900 268bd2 d33682 2aa198 eee8d5 335e69 cb4b16 586e75 657b83 839496 6c71c4 93a1a1 fdf6e3
iTerm2 Solarized Light|fdf6e3 657b83 657b83 eee8d5 eee8d5 586e75|073642 dc322f 859900 b58900 268bd2 d33682 2aa198 bbb5a2 002b36 cb4b16 586e75 657b83 839496 6c71c4 93a1a1 fdf6e3
One Half Light|fafafa 383a42 a5b4e5 383a42 bfceff 383a42|383a42 e45649 50a14f c18401 0184bc a626a4 0997b3 bababa 4f525e e06c75 98c379 d8b36e 61afef c678dd 56b6c2 ffffff
`;
const ORDER = ['background', 'foreground', 'cursor-color', 'cursor-text', 'selection-background', 'selection-foreground'] as const;
const rows = THEMES.trim().split('\n').map((row) => row.split('|') as [string, string, string]);
export const THEME_NAMES: readonly string[] = rows.map(([name]) => name);

/** The theme as a Ghostty theme file. */
export function bundledTheme(name: string): string | null {
  const row = rows.find(([one]) => one === name);
  if (!row) return null;
  return [...row[1].split(' ').map((hex, i) => `${ORDER[i]} = #${hex}`), ...row[2].split(' ').map((hex, i) => `palette = ${i}=#${hex}`)].join('\n');
}

/** `look` with the colours of a theme of the list, everything else as it was. */
export function withTheme(look: TerminalLook, name: string): TerminalLook {
  const row = rows.find(([one]) => one === name);
  if (!row) return look;
  const [background, foreground, cursorColor, cursorText, selectionBackground, selectionForeground] = row[1].split(' ').map((hex) => `#${hex}` as Hex);
  return { ...look, theme: name, background: background!, foreground: foreground!, cursorColor: cursorColor!, cursorText: cursorText!, selectionBackground: selectionBackground!, selectionForeground: selectionForeground!,
    palette: Object.fromEntries(row[2].split(' ').map((hex, i) => [i, `#${hex}` as Hex])) };
}
