import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../../../graphs/policies/desktop-browser-policy.js';
import base from '../../../../graphs/policies/desktop-browser.yaml';
import oauth from '../../../../graphs/policies/desktop-browser-oauth.yaml';
import extensions from '../../../../graphs/policies/desktop-browser-extensions.yaml';
import { parseDesktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-DESKTOP-BROWSER-3BE8FD',
  title: 'Browser policy split preserves the shipped policy and validation',
  async run(ctx) {
    // Exercise the actual policy parser with a cloned synthetic pack in the isolated universe.
    mkdirSync(ctx.universeRoot, { recursive: true });
    const path = join(ctx.universeRoot, 'browser-policy-event.json');
    writeFileSync(path, JSON.stringify(policy));
    const event = JSON.parse(readFileSync(path, 'utf8'));
    const parsed = parseDesktopBrowserPolicy(event);
    // The split's lasting promise (the day-of-split hash pin went stale as the pack grew): the shipped policy is exactly the
    // disjoint union of its three parts — no key in two parts, none lost.
    const parts = [base, oauth, extensions] as Array<Record<string, unknown>>;
    const keys = parts.flatMap((part) => Object.keys(part));
    const unchanged = new Set(keys).size === keys.length && Object.keys(event).length === keys.length &&
      parts.every((part) => Object.entries(part).every(([key, value]) => JSON.stringify(event[key]) === JSON.stringify(value)));
    event.oauth.request_timeout_ms = event.oauth.run_timeout_ms;
    let rejected = false;
    try { parseDesktopBrowserPolicy(event); } catch { rejected = true; }
    const ok = unchanged && rejected && parsed.oauth.maxSteps === policy.oauth.max_steps;
    ctx.recorder.event('browser.policy.split', { unchanged, rejected, ok });
    return ok ? { ok: true } : { ok: false, diff: 'policy changed or invalid input was accepted' };
  },
}];
