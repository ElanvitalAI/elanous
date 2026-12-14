import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../../../graphs/policies/desktop-browser-policy.js';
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
    const unchanged = new Bun.CryptoHasher('sha256').update(JSON.stringify(event)).digest('hex') ===
      '77ae457c8eb77fe15c1edcd3547c75f4aaba4c1d012f41adb83484b99e88e739';
    event.oauth.request_timeout_ms = event.oauth.run_timeout_ms;
    let rejected = false;
    try { parseDesktopBrowserPolicy(event); } catch { rejected = true; }
    const ok = unchanged && rejected && parsed.oauth.maxSteps === policy.oauth.max_steps;
    ctx.recorder.event('browser.policy.split', { unchanged, rejected, ok });
    return ok ? { ok: true } : { ok: false, diff: 'policy changed or invalid input was accepted' };
  },
}];
