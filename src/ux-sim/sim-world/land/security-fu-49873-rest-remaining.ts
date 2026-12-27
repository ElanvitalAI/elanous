// Exercise the real password-rotation entry point with an incapable synthetic vault,
// then preserve the previously delivered real companion-tool scenarios.
import { rotatePassword } from '../../../browser-companion/password-rotation.js';
import { simWorldScenarios as prior } from './goal-security-fu-49873-proof.js';
import { simWorldScenarios as browser } from '../browser/password-rotation.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SECURITY-FU-49873-REST-REMAINING',
  title: 'Password rotation refuses a vault without rotation support',
  async run(ctx) {
    let browserCalls = 0, consentCalls = 0;
    const vault = { has: async () => ({ username: false, password: true }), read: async () => ({ password: 'synthetic-secret' }) };
    let failure = '';
    try {
      await rotatePassword(async () => { browserCalls++; return {}; }, 'example.test', vault,
        async () => { consentCalls++; return true; }, true);
      failure = 'no error';
    } catch (error) { failure = error instanceof Error ? error.message : 'unknown'; }
    const got = { failure, browserCalls, consentCalls };
    const expected = { failure: 'This vault cannot rotate passwords.', browserCalls: 0, consentCalls: 0 };
    ctx.recorder.event('unsupported-vault', got);
    if (JSON.stringify(got) !== JSON.stringify(expected)) return { ok: false, diff: `unsupported vault: ${JSON.stringify(got)}` };
    for (const id of ['BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE-REJECTED', 'BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE-UNSUBMITTED', 'BROWSER-AUTOFILL-NEW-PASSWORD-ROTATE-NO-RESPONSE']) {
      const root = join(ctx.universeRoot, id); mkdirSync(root, { recursive: true });
      const scenario = browser.find(row => row.id === id);
      if (!scenario) return { ok: false, diff: `Missing risk scenario ${id}` };
      const result = await scenario.run({ ...ctx, universeRoot: root });
      if (!result.ok) return result;
    }
    const root = join(ctx.universeRoot, 'prior'); mkdirSync(root, { recursive: true });
    return prior[0]!.run({ ...ctx, universeRoot: root });
  },
}];
