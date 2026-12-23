import { createBrowser, type BrowserTransport } from '../../packages/elanous-browser/index.js';
import { DESKTOP_BROWSER_RUNTIMES } from '../tool-runtime/desktop-browser-runtimes.js';
import { loadCodexStrictValidatePolicy, validateAndNormalizeToolArgs } from '../tool-runtime/codex-strict-arg-validate.js';
import { browserRunContext } from '../browser-world/receipts.js';
import type { ToolRuntimeContext } from '../tool-runtime/types.js';

/** Local adapter for graph code nodes. Uses the same schema, consent and bridge as CLI/MCP. */
export function localBrowserTransport(context: ToolRuntimeContext = { surface: 'tui' }): BrowserTransport {
  const validation = loadCodexStrictValidatePolicy();
  return async (tool, args) => {
    const runtime = DESKTOP_BROWSER_RUNTIMES.find(rt => rt.id === tool);
    if (!runtime) return { ok: false, code: 'unknown-verb' };
    const checked = validateAndNormalizeToolArgs(runtime.spec, args, validation);
    if (!checked.ok || !checked.normalizedArgs) return { ok: false, code: 'bad-request' };
    const input = checked.normalizedArgs;
    if ((input.runId !== undefined || input.actorId !== undefined) && !browserRunContext(input))
      return { ok: false, code: 'bad-request' };
    const result = await runtime.run(input, context);
    return { ...result, ok: 'ok' in result && result.ok === true };
  };
}

export const createLocalBrowser = (context?: ToolRuntimeContext) => createBrowser(localBrowserTransport(context));
