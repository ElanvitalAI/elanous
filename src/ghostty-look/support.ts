// Which keys of a Ghostty config (1.4) the terminals of the app take over. One table for the reader, the settings screen and the table in
// 내부 문서 `TERMINAL-LOOK` (a test compares the two).
import type { LeftOutWhy } from './look.js';

export type KeySupport = 'yes' | Extract<LeftOutWhy, 'partly' | 'not-yet' | 'starts-programs' | 'clipboard' | 'own-app'>;
const KEYS: Readonly<Record<KeySupport, string>> = {
  yes: `theme config-file background foreground palette selection-foreground selection-background cursor-color cursor-text cursor-opacity cursor-style
    minimum-contrast faint-opacity bold-color font-family font-size adjust-cell-height adjust-cell-width window-padding-x window-padding-y
    background-opacity background-opacity-cells background-blur background-blur-radius cursor-invert-fg-bg selection-invert-fg-bg bold-is-bright`,
  partly: 'font-feature',
  'not-yet': `cursor-style-blink palette-generate palette-harmonious font-family-bold font-family-italic font-family-bold-italic font-style font-style-bold
    font-style-italic font-style-bold-italic font-synthetic-style font-variation font-variation-bold font-variation-italic font-variation-bold-italic
    font-codepoint-map font-thicken font-thicken-strength font-shaping-break alpha-blending adjust-font-baseline adjust-underline-position
    adjust-underline-thickness adjust-strikethrough-position adjust-strikethrough-thickness adjust-overline-position adjust-overline-thickness
    adjust-cursor-thickness adjust-cursor-height adjust-box-thickness adjust-icon-height grapheme-width-method background-image background-image-opacity
    background-image-position background-image-fit background-image-repeat window-padding-balance window-padding-color unfocused-split-opacity
    unfocused-split-fill split-divider-color search-foreground search-background search-selected-foreground search-selected-background
    selection-clear-on-typing selection-word-chars cursor-click-to-move mouse-hide-while-typing scroll-to-bottom mouse-shift-capture mouse-reporting
    mouse-scroll-multiplier scrollback-limit scrollback-limit-bytes scrollback-limit-lines scrollbar link-url link-osc8 link-previews keybind key-remap
    macos-option-as-alt custom-shader-animation bell-features bell-audio-volume image-storage-limit click-repeat-interval osc-color-report-format`,
  'starts-programs': `command initial-command env input term custom-shader bell-audio-path notify-on-command-finish notify-on-command-finish-action
    notify-on-command-finish-after wait-after-command abnormal-command-exit-runtime working-directory shell-integration shell-integration-features link
    command-palette-entry enquiry-response title-report vt-kam-allowed vt-window-resize-allowed vt-xt-checksum-report vt-xt-checksum-extension`,
  clipboard: `clipboard-read clipboard-write clipboard-write-limit-bytes clipboard-trim-trailing-spaces clipboard-paste-protection
    clipboard-paste-bracketed-safe clipboard-codepoint-map copy-on-select selection-clear-on-copy right-click-action middle-click-action`,
  'own-app': `language title class x11-instance-name maximize fullscreen initial-window config-default-files confirm-close-surface undo-timeout
    quit-after-last-window-closed quit-after-last-window-closed-delay focus-follows-mouse split-preserve-zoom drag-handle resize-overlay
    resize-overlay-position resize-overlay-duration scrollback-compression freetype-load-flags async-backend auto-update auto-update-channel
    app-notifications desktop-notifications progress-style tab-inherit-working-directory split-inherit-working-directory`,
};
/** Everything with these beginnings is about Ghostty's own windows, whatever a later version adds. */
const OWN_APP = /^(window|macos|gtk|adw|linux|quick-terminal)-/;

const table = new Map<string, KeySupport>();
for (const [support, keys] of Object.entries(KEYS)) for (const key of keys.split(/\s+/)) if (key) table.set(key, support as KeySupport);

export const keysThatAre = (support: KeySupport): readonly string[] => [...table].filter(([, value]) => value === support).map(([key]) => key);
export function keySupport(key: string): KeySupport | 'unknown' {
  return table.get(key) ?? (OWN_APP.test(key) ? 'own-app' : 'unknown');
}
