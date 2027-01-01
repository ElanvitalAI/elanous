/** ELANOUS-BROWSER-ONE-CONTRACT — names and catalog rows of the one browser contract (browser_bodies · browser_act ·
 *  browser_move · browser_steps). Runtimes live in browser-contract-runtimes.ts; this file stays import-light because
 *  native-tool-catalog.ts spreads it. Listed only while at least one body can exist on this machine (the probe below). */
export const BROWSER_CONTRACT_TOOL_NAMES = ['browser_bodies', 'browser_act', 'browser_move', 'browser_steps'] as const;
export type BrowserContractToolName = (typeof BROWSER_CONTRACT_TOOL_NAMES)[number];

export const BROWSER_CONTRACT_MCP_CATALOG_ENTRIES = BROWSER_CONTRACT_TOOL_NAMES.map((name) => ({
  id: name,
  kind: 'web',
  aliases: [name] as [typeof name],
  displayName: name,
  description: "One browser contract: say the action and how it must be done (with the person's sign-in · kept apart · any); Elanous picks the browser (desktop built-in · the person's own browser through the Elanous extension · ego lite · Aside). browser_steps runs a list of known steps in one call.",
  promptSummary: `\`${name}\` (any browser · Elanous picks the body)`,
  host: ['tui', 'mcp'] as ['tui', 'mcp'],
  safety: name === 'browser_bodies' ? ['read-only'] as ['read-only'] : ['network'] as ['network'],
  supportsParallel: name === 'browser_bodies',
  defaultEnabled: true,
  intentScope: 'browse',
  alwaysLoad: false,
  shouldDefer: true,
  probe: {
    kind: 'custom',
    custom: browserContractProbe,
    onFail: 'hide',
  },
} as const));

function browserContractProbe(): boolean {
  return (require('./browser-contract-runtimes.js') as typeof import('./browser-contract-runtimes.js')).anyBrowserBodyPresent();
}
