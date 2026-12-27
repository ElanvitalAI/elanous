/** DESKTOP-BROWSER-AGENT-TOOLS — the names of the desktop in-app browser tools and their catalog rows. The runtimes live in
 *  desktop-browser-runtimes.ts; this file stays import-light because native-tool-catalog.ts spreads it.
 *  Surfaces: `mcp` (any brain attached to the elanous MCP server — codex · Claude Code · agy · grok) and `tui`, which is
 *  how the daemon's own chat turn (desktop app / PWA chat → /v1/prompt) joins them (boot/daemon-tools daemonMcpRuntimes).
 *  DESKTOP-BROWSER-CHAT-TOOLS: on that chat turn they are deferred (name-only until a `browse` intent warm-preloads them or
 *  ToolSearch hydrates them) and listed only while the desktop app's bridge file exists (the `probe` below). */
export const DESKTOP_BROWSER_TOOL_NAMES = [
  'desktop_browser_steps',
  'desktop_browser_fill_form',
  'desktop_browser_open',
  'desktop_browser_close_tab',
  'desktop_browser_back', 'desktop_browser_forward', 'desktop_browser_reload', 'desktop_browser_tabs',
  'desktop_browser_downloads',
  'desktop_browser_state',
  'desktop_browser_snapshot',
  'desktop_browser_screenshot',
  'desktop_browser_print_pdf',
  'desktop_browser_credential_recipe',
  'desktop_browser_recipe',
  'desktop_browser_click', 'desktop_browser_drag',
  'desktop_browser_press_key',
  'desktop_browser_hover',
  'desktop_browser_select_option',
  'desktop_browser_upload',
  'desktop_browser_wait',
  'desktop_browser_type',
  'desktop_browser_scroll',
  'desktop_browser_evaluate',
  'desktop_browser_pick',
  // DESKTOP-BROWSER-SPACES-HANDOFF (0.4.5)
  'desktop_browser_handoff',
  'desktop_browser_takeover',
  // BROWSER-SECRET-INJECT (0.4.5)
  'desktop_browser_fill_credential', 'desktop_browser_capture_secret',
  // ELANOUS-BROWSER-SESSION-IMPORT (0.4.6)
  'desktop_browser_import_session',
  // ELANOUS-BROWSER-OTP-AUTOFILL (0.4.6)
  'desktop_browser_fill_otp',
  // BROWSER-OAUTH-ADAPTER (0.4.7)
  'desktop_browser_oauth',
] as const;

export type DesktopBrowserToolName = (typeof DESKTOP_BROWSER_TOOL_NAMES)[number];

const READ_ONLY = new Set<DesktopBrowserToolName>([
  'desktop_browser_downloads',
  'desktop_browser_state',
  'desktop_browser_snapshot',
  'desktop_browser_screenshot',
  'desktop_browser_evaluate',
  'desktop_browser_pick',
]);

export const DESKTOP_BROWSER_MCP_CATALOG_ENTRIES = DESKTOP_BROWSER_TOOL_NAMES.map((name) => ({
  id: name,
  kind: 'web',
  aliases: [name] as [typeof name],
  displayName: name,
  description: 'Drive the browser pane inside the Elanous desktop app (the page the person sees). Requires the desktop app to be running.',
  promptSummary: `\`${name}\` (Elanous desktop in-app browser)`,
  host: ['tui', 'mcp'] as ['tui', 'mcp'],
  safety: READ_ONLY.has(name) ? ['read-only'] as ['read-only'] : ['network'] as ['network'],
  supportsParallel: READ_ONLY.has(name),
  defaultEnabled: true,
  intentScope: 'browse',
  alwaysLoad: false,
  shouldDefer: true,
  // Lazy require keeps this file import-light; the bridge file name lives in graphs/policies/desktop-browser.yaml.
  probe: {
    kind: 'custom',
    custom: desktopBrowserBridgeProbe,
    onFail: 'hide',
  },
} as const));

/** True while the Elanous desktop app's browser bridge file is present and readable (the app is running). */
function desktopBrowserBridgeProbe(): boolean {
  return (require('./desktop-browser-runtimes.js') as typeof import('./desktop-browser-runtimes.js')).desktopBrowserBridgePresent();
}
