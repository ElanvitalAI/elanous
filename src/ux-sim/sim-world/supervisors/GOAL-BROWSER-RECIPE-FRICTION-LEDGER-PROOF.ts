import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../../../graphs/policies/browser-friction.yaml';
import { browserBridgeAction } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import { BrowserActionError } from '../../../browser-shared/browser-agent-actions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const recipe = JSON.stringify({ name: 'synthetic-recipe', description: 'private-note',
  questions: { ready: { type: 'noul' } }, steps: [{ layer: 'dom', target: { 'data-el': 'send' } }] });
const cases = ['fallback', 'driver-loss', 'concurrent-runs', 'ledger-unavailable'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(mode => ({
  id: mode === 'fallback' ? 'GOAL-BROWSER-RECIPE-FRICTION-LEDGER-PROOF'
    : `GOAL-BROWSER-RECIPE-FRICTION-LEDGER-PROOF-${mode.toUpperCase()}`,
  title: `Recipe friction creates an evidence-linked repair candidate: ${mode}`,
  async run(ctx) {
    const root = join(ctx.universeRoot, mode);
    mkdirSync(root, { recursive: true });
    if (mode === 'ledger-unavailable') mkdirSync(join(root, policy.recipe_ledger));
    let calls = 0;
    const pane = { async agentAction() {
      calls++;
      if (mode === 'driver-loss') throw new Error('private driver diagnostic');
      throw new BrowserActionError('not-found', 'private missing control');
    } };
    const deps = { ledgerRoot: root, hand: {
      allowedApps: ['Fixture'],
      async capture() { return { app: 'Fixture', width: 1, height: 1, pixels: new Uint8Array(4), regions: [] }; },
      async perform() { return 'done' as const; },
    } };
    const run = (runId: string) => browserBridgeAction(pane, 'recipe', { runId, recipe }, deps);
    const results = mode === 'concurrent-runs' ? await Promise.all([run('first'), run('second')]) : [await run('first')];
    if (calls !== results.length || results.some(r => r.outcome !== (mode === 'driver-loss' ? 'failed' : 'done')))
      return simWorldFailure('The ledger changed the browser outcome or repeated an action.');
    if (mode === 'ledger-unavailable') {
      const friction = results[0]!.friction as { error?: string; candidate?: unknown } | undefined;
      return friction?.error && !friction.candidate ? { ok: true } : simWorldFailure('Missing explicit persistence failure.');
    }
    let text: string;
    try { text = readFileSync(join(root, policy.recipe_ledger), 'utf8'); }
    catch { return simWorldFailure('No friction row was written by the live recipe entry.'); }
    const rows = text.trim().split('\n').map(line => JSON.parse(line));
    if (rows.length !== results.length || text.includes('private') || text.includes('synthetic-recipe'))
      return simWorldFailure('Missing observations or leaked recipe/driver text.');
    const reason = mode === 'driver-loss' ? 'recipe-failed' : 'dom-missing';
    // Concurrent runs may write in either order: every result must own exactly one row.
    const reported = results.map(r => JSON.stringify(r.friction));
    for (const row of rows) {
      const own = reported.indexOf(JSON.stringify(row));
      if (own >= 0) reported.splice(own, 1);
      if (row.reason !== reason || !row.candidate?.id.startsWith('BROWSER-REPAIR-')
        || !row.candidate.done.includes('confirmation and credential boundaries')
        || !row.candidate.source.includes(row.recipe)
        || own < 0)
        return simWorldFailure('Friction did not expose one evidence-linked candidate.');
    }
    if (new Set(rows.map(row => row.candidate.id)).size !== 1)
      return simWorldFailure('Repeated friction produced different candidate identities.');
    ctx.recorder.event('recipe-friction', { mode, reason, rows: rows.length, candidates: 1 });
    return { ok: true };
  },
}));
