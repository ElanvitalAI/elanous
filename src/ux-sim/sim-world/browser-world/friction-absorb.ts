import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { absorbBrowserFriction } from '../../../nexus/worker-registry/friction-absorb.js';
import { createBrowserLedger, type FrictionRow } from '../../../nexus/worker-registry/browser-providers.js';
import { parseChecklistBulkFile } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export async function runFrictionScene(root: string, event: (name: string) => void = () => {}) {
  const at = '2026-12-07T00:00:00.000Z';
  const workers = createBrowserLedger(join(root, 'browser-workers'));
  const rows: Array<Pick<FrictionRow, 'provider' | 'kind' | 'detail'>> = [
    { provider: 'aside', kind: 'missing-feature', detail: 'aside CLI has no profile selection (update Aside): private diagnostic' },
    { provider: 'aside', kind: 'missing-feature', detail: 'aside CLI has no profile selection (update Aside): another diagnostic' },
    { provider: 'aside', kind: 'missing-feature', detail: 'aside CLI has no profile selection (update Aside): third diagnostic' },
    { provider: 'ego-lite', kind: 'timeout', detail: 'private diagnostic' },
    { provider: 'desktop', kind: 'failed', detail: 'private diagnostic' },
    { provider: 'cloud', kind: 'overflow', detail: 'private diagnostic' },
  ];
  rows.forEach((row, i) => {
    workers.appendFriction({ ...row, at, runId: `run-${i}`, recovered: false });
    event('friction.worker');
  });
  const contract = join(root, 'browser-contract/friction.jsonl');
  mkdirSync(dirname(contract), { recursive: true });
  for (const [body, action, code] of [
    ['desktop', 'load-extension', 'unsupported-extension'],
    ['desktop', 'load-extension', 'unsupported-extension'],
    ['desktop', 'load-extension', 'unsupported-extension'],
    ['ego-lite', 'visit', 'unavailable'],
    ['ego-lite', 'snapshot', 'missing-feature'],
    ['ego-lite', 'snapshot', 'missing-feature'],
    ['ego-lite', 'click', 'missing-feature'],
  ]) {
    appendFileSync(contract, JSON.stringify({ at, body, action, code, detail: 'private diagnostic' }) + '\n');
    event('friction.contract');
  }
  appendFileSync(contract, 'null\n{"partial":');
  appendFileSync(contract, JSON.stringify({ at, body: 'desktop', action: 'visit', code: 'timeout' }) + '\n');
  event('friction.contract');
  let prompt = '';
  const result = await absorbBrowserFriction(root, async text => {
    prompt = text;
    event('friction.model');
    return 'Please review profile selection in Aside and extension compatibility in the desktop browser.';
  });
  const report = readFileSync(result.reportPath, 'utf8');
  const drafts = parseChecklistBulkFile(readFileSync(result.draftsPath, 'utf8'), 'jsonl');
  event('friction.verified');
  return { ...result, report, drafts, prompt, rosterWritten: existsSync(join(root, 'release', 'features.sqlite')) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-FRICTION-ABSORB',
  title: 'Browser friction is grouped and recurring feature gaps become reviewable checklist drafts',
  async run(ctx) {
    const result = await runFrictionScene(ctx.universeRoot, name => ctx.recorder.event(name, {}));
    const passed = result.summary.includes('ego-lite | slowness | 1')
      && result.prompt.includes('cloud | overflow | 1')
      && result.report.includes('cloud | overflow | 1')
      && result.prompt.includes('desktop | slowness | 1')
      && result.report.includes('desktop | slowness | 1')
      && result.summary.includes('ego-lite | failure | 1')
      && result.summary.includes('desktop | missing-feature | 3')
      && result.report.includes('Please review profile selection')
      && result.drafts.length === 2
      && result.drafts.some(row => row.doneCriterion?.includes('CLI profile selection on aside'))
      && result.drafts.some(row => row.doneCriterion?.includes('extension compatibility on desktop'))
      && !result.rosterWritten;
    return passed ? { ok: true } : { ok: false, diff: JSON.stringify(result.groups), reason: 'missing-report-or-drafts' };
  },
}];
