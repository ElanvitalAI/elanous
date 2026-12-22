import { BROWSER_CONTRACT_TOOL_NAMES } from '../tool-runtime/browser-contract-catalog.js';
import { COMPANION_BROWSER_TOOL_NAMES } from '../tool-runtime/companion-browser-catalog.js';
import { DESKTOP_BROWSER_TOOL_NAMES } from '../tool-runtime/desktop-browser-catalog.js';

// Exact membership only. A proxy with a similar prefix must never become a browser operation.
export const browserNames = new Set<string>([
  ...BROWSER_CONTRACT_TOOL_NAMES, ...DESKTOP_BROWSER_TOOL_NAMES, ...COMPANION_BROWSER_TOOL_NAMES,
]);

// Stateless disclosure also works for clients that cache tools/list for the entire session.
export const browserGroup = {
  name: 'browser',
  description: 'Browse the web. Call with {} to discover tools, then pass tool and args. Prefer browser_act for automatic browser selection.',
  inputSchema: {
    type: 'object',
    properties: {
      tool: { type: 'string', description: 'Discovered browser tool name' },
      args: { type: 'object', description: 'Arguments for that tool' },
    },
    additionalProperties: false,
  },
};

// Harness children operate the same visible desktop pane as their parent.
export const harnessBrowserGroup = {
  ...browserGroup,
  description: 'Use the shared desktop browser. Call with {} to discover desktop_browser_* tools, then pass tool and args. If the desktop is unavailable, report the error and ask for recovery.',
};
export const desktopBrowserNames = new Set<string>(DESKTOP_BROWSER_TOOL_NAMES);
