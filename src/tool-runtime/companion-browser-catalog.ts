/** ELANOUS-BROWSER-EXT-COMPANION — names and catalog rows of the companion_browser_* tools: the tabs the person shared from
 *  their own Chrome / Edge / Whale through the Elanous extension (signed-in sessions used in place). Runtimes live in
 *  companion-browser-runtimes.ts; this file stays import-light because native-tool-catalog.ts spreads it.
 *  Listed only while the companion hub's discovery file exists (the probe below). */
export const COMPANION_BROWSER_TOOL_NAMES = [
  'companion_browser_state',
  'companion_browser_tabs',
  'companion_browser_snapshot',
  'companion_browser_screenshot',
  'companion_browser_click',
  'companion_browser_type',
  'companion_browser_scroll',
  'companion_browser_navigate',
  'companion_browser_fill_credential',
] as const;

export type CompanionBrowserToolName = (typeof COMPANION_BROWSER_TOOL_NAMES)[number];

const READ_ONLY = new Set<CompanionBrowserToolName>(['companion_browser_state', 'companion_browser_tabs', 'companion_browser_snapshot', 'companion_browser_screenshot']);

export const COMPANION_BROWSER_MCP_CATALOG_ENTRIES = COMPANION_BROWSER_TOOL_NAMES.map((name) => ({
  id: name,
  kind: 'web',
  aliases: [name] as [typeof name],
  displayName: name,
  description: "Drive a tab the person shared from their own browser (Chrome · Edge · Whale) through the Elanous extension — their sign-ins, in place. Requires the companion hub (`elanous work browser companion serve`).",
  promptSummary: `\`${name}\` (the person's own browser · shared tabs)`,
  host: ['tui', 'mcp'] as ['tui', 'mcp'],
  safety: READ_ONLY.has(name) ? ['read-only'] as ['read-only'] : ['network'] as ['network'],
  supportsParallel: READ_ONLY.has(name),
  defaultEnabled: true,
  intentScope: 'browse',
  alwaysLoad: false,
  shouldDefer: true,
  probe: {
    kind: 'custom',
    custom: companionHubProbe,
    onFail: 'hide',
  },
} as const));

function companionHubProbe(): boolean {
  return (require('./companion-browser-runtimes.js') as typeof import('./companion-browser-runtimes.js')).companionHubPresent();
}
