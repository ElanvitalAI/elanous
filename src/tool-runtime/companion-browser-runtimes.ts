// ELANOUS-BROWSER-EXT-COMPANION — daemon/MCP tools over the companion hub (src/browser-companion/hub.ts). Each tool is one
// authenticated POST to 127.0.0.1:<port>/v1/companion/<action>; the hub relays CDP to the tab the person shared in their own
// browser. Three faces: observe = the hub logs `[companion] <action> <code> <ms>` and every result carries tabId/url/title ·
// judge = ok/code (not-paired · not-shared · refused · timeout · hub-not-running) · repair/hand-off = the sentence tells the
// agent what the person must do (start the hub, pair, share the tab, or take the step themselves).

import { pageResult } from '../browser-shared/page-trust.js';
import { HAND_HELD, handHold } from '../browser-shared/hand-hold.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHubDiscovery } from '../browser-companion/discovery.js';
import { parseCompanionPolicy } from '../browser-companion/protocol.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import type { ToolRunResult, ToolRuntime } from './types.js';
import { COMPANION_BROWSER_TOOL_NAMES, type CompanionBrowserToolName } from './companion-browser-catalog.js';

export { COMPANION_BROWSER_TOOL_NAMES, COMPANION_BROWSER_MCP_CATALOG_ENTRIES } from './companion-browser-catalog.js';

export interface CompanionToolDeps {
  home: () => string;
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  screenshotDir: () => string;
  now: () => Date;
}
const defaults: CompanionToolDeps = {
  home: () => homedir(),
  fetchImpl: (url, init) => fetch(url, init),
  screenshotDir: () => join(tmpdir(), 'elanous-companion-browser'),
  now: () => new Date(),
};
let deps = defaults;
/** Test seam. */
export function setCompanionToolDeps(next: Partial<CompanionToolDeps> | null): void { deps = next ? { ...defaults, ...next } : defaults; }

export function companionHubPresent(): boolean { return readHubDiscovery(deps.home()) !== null; }

const NOT_RUNNING = 'The Elanous companion hub is not running. Ask the person to run `elanous work browser companion serve` (it prints the pairing code for the Elanous extension), then retry.';

const ACTION: Record<CompanionBrowserToolName, string> = {
  companion_browser_state: 'state',
  companion_browser_tabs: 'tabs',
  companion_browser_snapshot: 'snapshot',
  companion_browser_screenshot: 'screenshot',
  companion_browser_click: 'click',
  companion_browser_type: 'type',
  companion_browser_scroll: 'scroll',
  companion_browser_navigate: 'navigate',
  companion_browser_fill_credential: 'fill',
};

export async function callCompanion(name: CompanionBrowserToolName, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const hub = readHubDiscovery(deps.home());
  if (!hub) return { ok: false, code: 'hub-not-running', error: NOT_RUNNING, output: NOT_RUNNING };
  if (name !== 'companion_browser_state' && handHold(effectiveInstanceRoot()).held) return { ok: false, code: 'refused', error: HAND_HELD, output: HAND_HELD };
  const timeoutMs = parseCompanionPolicy().hub.requestTimeoutMs + 2000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // The hub resolves the saved sign-in locally. Keep the relay payload limited to controls.
    const payload = name === 'companion_browser_fill_credential' ? {
      ...(typeof args.tabId === 'number' ? { tabId: args.tabId } : {}),
      ...(typeof args.submit === 'boolean' ? { submit: args.submit } : {}),
      ...(typeof args.rotate === 'boolean' ? { rotate: args.rotate } : {}),
      ...(typeof args.cursorMember === 'string' ? { cursorMember: args.cursorMember } : {}),
    } : args;
    const res = await deps.fetchImpl(`http://127.0.0.1:${hub.port}/v1/companion/${ACTION[name]}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${hub.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({ ok: false, code: 'bad-response', error: `HTTP ${res.status}` })) as Record<string, unknown>;
    if (body.ok !== true && typeof body.output !== 'string') body.output = `${name} failed (${String(body.code ?? res.status)}): ${String(body.error ?? 'unknown error')}`;
    if (body.ok === true && (name === 'companion_browser_snapshot')) return pageResult(body);
    return body;
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    const error = aborted ? `the companion hub did not answer within ${timeoutMs} ms` : NOT_RUNNING;
    return { ok: false, code: aborted ? 'timeout' : 'hub-not-running', error, output: error };
  } finally {
    clearTimeout(timer);
  }
}

function summarize(name: CompanionBrowserToolName, b: Record<string, unknown>): string {
  const where = typeof b.url === 'string' ? ` · tab ${String(b.tabId)} ${b.url}${b.title ? ` «${String(b.title)}»` : ''}` : '';
  const confirmation = b.confirmation as { text?: unknown } | undefined;
  if (typeof confirmation?.text === 'string') return confirmation.text;
  switch (name) {
    case 'companion_browser_state':
      return b.paired ? `the Elanous extension is connected (${String(b.browser)}) · shared tabs: ${Array.isArray(b.shared) ? b.shared.length : 0}` : 'the companion hub runs but no extension is paired — ask the person to open the Elanous side panel and type the code';
    case 'companion_browser_tabs': {
      const tabs = Array.isArray(b.tabs) ? (b.tabs as Array<{ id: number; url: string; title: string; active: boolean }>) : [];
      if (tabs.length === 0) return 'no tab is shared yet — ask the person to press «Share this tab» in the Elanous side panel';
      return `shared tabs:\n${tabs.map((t) => `- ${t.id}${t.active ? ' (active)' : ''} ${t.url} «${t.title}»`).join('\n')}${typeof b.unsharedTabs === 'number' ? `\n(${b.unsharedTabs} other tabs are not shared and cannot be touched)` : ''}`;
    }
    case 'companion_browser_scroll': return `scrolled to ${String(b.scrolled)}${where}`;
    case 'companion_browser_click': return `clicked ${String(b.clicked)}${where}`;
    case 'companion_browser_type': return `typed ${String(b.typed)} chars into ${String(b.into)}${b.submitted ? ' and pressed Enter' : ''}${where}`;
    case 'companion_browser_fill_credential': {
      if (typeof b.notice === 'string') return b.notice;
      const fields = Array.isArray(b.filled) ? (b.filled as string[]) : [];
      return `filled the saved ${fields.join(' and ')} for ${String(b.host)}${b.submitted ? ' and submitted the form' : ''}${where} — you never see the values; take a snapshot to see where the page went${b.pendingRotation ? '. An earlier password change here is not confirmed, so this was the old password: call again with rotate to ask the person whether the site accepted the new one' : ''}`;
    }
    case 'companion_browser_navigate': return `opened ${String(b.url)}${b.title ? ` «${String(b.title)}»` : ''} in shared tab ${String(b.tabId)}`;
    default: return `ok${where}`;
  }
}

async function run(name: CompanionBrowserToolName, args: Record<string, unknown>): Promise<ToolRunResult> {
  const body = await callCompanion(name, args);
  if (body.ok !== true || name === 'companion_browser_snapshot') return body;
  if (name === 'companion_browser_screenshot' && typeof body.dataB64 === 'string') {
    const dir = deps.screenshotDir();
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `companion-${deps.now().toISOString().replace(/[:.]/g, '-')}.png`);
    writeFileSync(path, Buffer.from(body.dataB64, 'base64'));
    const { dataB64: _d, ...rest } = body;
    return { ...rest, path, output: `screenshot saved to ${path}${typeof body.url === 'string' ? ` · ${body.url}` : ''}` };
  }
  return { ...body, output: summarize(name, body) };
}

const tabId = { tabId: { type: 'number', description: 'Shared tab id from companion_browser_tabs (optional when exactly one tab is shared)' } };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required });

const SPECS: Record<CompanionBrowserToolName, LLMToolSpec> = {
  companion_browser_state: { name: 'companion_browser_state', description: "Is the Elanous extension in the person's own browser connected, which browser, and how many tabs they shared. Read-only.", parameters: obj({}) },
  companion_browser_tabs: { name: 'companion_browser_tabs', description: "The tabs the person shared with Elanous from their own browser (id · url · title). Unshared tabs are never visible or touchable. Read-only.", parameters: obj({}) },
  companion_browser_snapshot: { name: 'companion_browser_snapshot', description: 'Accessibility snapshot of a shared tab as «role "name"» lines. Field values are never included. Pass selector for a relevant region in the top document; omit for the full page. Request a screenshot separately only when visual context is needed. Read-only.', parameters: obj({ ...tabId, selector: { type: 'string', description: 'Optional CSS region selector (first match).' } }) },
  companion_browser_screenshot: { name: 'companion_browser_screenshot', description: 'PNG screenshot of a shared tab; returns the saved file path. Read-only.', parameters: obj(tabId) },
  companion_browser_click: { name: 'companion_browser_click', description: "Click the element matching a CSS selector in a shared tab of the person's browser (real mouse events).", parameters: obj({ ...tabId, selector: { type: 'string', description: 'CSS selector' } }, ['selector']) },
  companion_browser_scroll: {
    name: 'companion_browser_scroll',
    description: 'Scroll the element matching a CSS selector into view.',
    parameters: obj({ ...tabId, selector: { type: 'string' } }, ['selector']),
  },
  companion_browser_type: { name: 'companion_browser_type', description: 'Type into a text field (CSS selector) in a shared tab. Password fields are refused — ask the person to type secrets themselves.', parameters: obj({ ...tabId, selector: { type: 'string' }, text: { type: 'string' }, clear: { type: 'boolean' }, submit: { type: 'boolean' } }, ['selector', 'text']) },
  companion_browser_fill_credential: {
    name: 'companion_browser_fill_credential',
    description: "Sign in on a shared tab with the person's saved sign-in from the Elanous vault (site:<host>:username / site:<host>:password). Elanous asks the person in the side panel once per site and fills the page itself — you never see the values and must never type credentials yourself. https only. Refused (with what to tell the person) when the tab is not shared, the site has no saved sign-in, or the person says no.",
    parameters: obj({ ...tabId, rotate: { type: 'boolean', description: 'Generate and fill new-password fields with fresh consent. The saved sign-in keeps the old password until you call again with rotate and the person confirms that the site accepted the new one; the vault keeps both.' }, submit: { type: 'boolean', description: 'Submit the form after filling' } }),
  },
  companion_browser_navigate: { name: 'companion_browser_navigate', description: 'Open an http/https URL in a shared tab (the tab stays shared). Browser-internal and web-store pages are refused.', parameters: obj({ ...tabId, url: { type: 'string' } }, ['url']) },
};

export const COMPANION_BROWSER_RUNTIMES: ToolRuntime[] = COMPANION_BROWSER_TOOL_NAMES.map((name) => ({
  id: name,
  spec: SPECS[name],
  surfaces: ['tui', 'mcp'],
  run: (req, context) => run(name, { ...req, cursorMember: context?.appDeploymentOwner?.memberId ?? context?.verifiedOwner?.id }),
}));
