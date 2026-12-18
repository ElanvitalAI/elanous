import { join } from 'node:path';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { createBrowserLedger } from '../../../nexus/worker-registry/browser-providers.js';
import { simWorldScenarios as browser } from '../browser-world/browser-coevolve.js';
import { simWorldScenarios as desktop } from '../desktop/browser-coevolve-feedback.js';
import type { SimWorldScenario } from '../types.js';

function missingFeedback(root: string) {
  const ledger = createBrowserLedger(join(root, 'browser-workers'));
  const runs = ledger.readRuns();
  const missing: string[] = [];
  if (!runs.some(r => r.ok && r.provider === 'aside' && r.session?.isolation === 'human'
    && r.session.profile === 'research-fixture' && r.textHead === 'Source findings' && r.screenshotBytes > 0)) {
    missing.push('Aside research with a selected profile');
  }
  if (!runs.some(r => r.ok && r.provider === 'ego-lite' && r.session?.isolation === 'machine'
    && r.session.ownership === 'agent' && r.session.foreignTabs === 0 && r.screenshotBytes > 0
    && r.attempts[0]?.code === 'read-failed' && r.attempts[1]?.ok)) {
    missing.push('Isolated ego lite screenshot after retry');
  }
  if (!ledger.readFriction().some(f => f.provider === 'ego-lite' && f.kind === 'failed' && f.recovered)) {
    missing.push('Persisted ego lite recovery feedback');
  }
  return missing;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-COEVOLVE-FEEDBACK-1',
  title: 'Check browser-world repair against the desktop provider feedback contract',
  async run(ctx) {
    const repair = browser.find(s => s.id === 'BROWSER-COEVOLVE')!;
    const feedback = desktop.find(s => s.id === 'BROWSER-COEVOLVE-FEEDBACK')!;
    const result = await repair.run({ ...ctx, world: 'browser-world', scenarioId: repair.id });
    if (!result.ok) return result;

    const steps = new StepLedger(ctx.universeRoot, parseWorldPolicy());
    const receipt = (run: string) => steps.list({ run })[0];
    if (receipt('first')?.status !== 'failed' || receipt('next')?.status !== 'ok'
      || ['other-before', 'other-after'].some(run => {
        const row = receipt(run);
        return row?.status !== 'failed' || row.input !== '#export-orders' || row.result !== 'Unknown orders page';
      })) return { ok: false, diff: 'Expected selector repair only on the orders origin' };

    // Check the same requirements on a positive control so a broken reader cannot prove absence.
    const missing = missingFeedback(ctx.universeRoot);
    const control = await feedback.run({ ...ctx, world: 'desktop', scenarioId: feedback.id });
    if (!control.ok) return control;
    const desktopMissing = missingFeedback(join(ctx.universeRoot, 'browser-coevolve-feedback'));
    ctx.recorder.event('browser.feedback-coverage', {
      scene: repair.id, satisfies: missing.length === 0, missing, control: feedback.id, desktopMissing,
    });
    if (missing.length !== 3 || desktopMissing.length !== 0) {
      return { ok: false, diff: JSON.stringify({ missing, desktopMissing }) };
    }
    return { ok: true };
  },
}];
