import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson } from '../../../kit/homeostasis/ledger.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-64966-PROOF',
  title: 'New PRs receive hourly triage during stalled inventory',
  async run(ctx) {
    const root = ctx.universeRoot;
    const start = Date.parse('2026-12-30T10:00:00Z');
    // source: graphs/policies/director-catch.yaml (hourly inventory wake)
    const hour = 3_600_000;
    const db = openTriggerRegistry(root);
    try { registerTrigger(db, readTriggerDecl('graphs/triggers/pr-triage.yaml', process.cwd()), { now: new Date(start - hour) }); }
    finally { db.close(); }
    const pr = (number: number) => ({ number, headRefOid: 'a'.repeat(40), updatedAt: '2026-12-29T00:00:00Z' });
    let prs = [pr(1), pr(2)];
    const tick = (at: number) => catchTick(root, at, {
      git: () => ({ status: 1, stdout: '', stderr: 'unavailable' }), hosts: () => null, decisions: [],
      snapshot: { at, count: prs.length, prs }, door: () => ({ rc: 0, out: '' }),
    });
    const wakes = () => {
      const registry = openTriggerRegistry(root);
      try { return (registry.query("SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = 'pr-triage' AND reason = 'RECOVERY inventory breach'").get() as { n: number }).n; }
      finally { registry.close(); }
    };
    const finish = () => {
      const registry = openTriggerRegistry(root);
      try { registry.query("UPDATE graph_trigger_fires SET status = 'done' WHERE graph_id = 'pr-triage'").run(); }
      finally { registry.close(); }
    };
    tick(start); finish();
    tick(start + hour); finish();
    tick(start + 2 * hour);
    if (wakes() !== 2) return simWorldFailure(`stalled inventory: expected 2 wakes, got ${wakes()}`, 'stalled hold');
    const before = readJson<{ numbers: Record<string, number> }>(join(root, 'loop-agents/fed-auditor/catch/numbers.json'))?.numbers;
    prs = [pr(2), pr(3)];
    tick(start + 3 * hour);
    const after = readJson<{ numbers: Record<string, number> }>(join(root, 'loop-agents/fed-auditor/catch/numbers.json'))?.numbers;
    for (const key of ['open_prs', 'idle_2h_prs', 'new_untriaged_prs']) {
      if (before?.[key] !== 2 || after?.[key] !== 2) return simWorldFailure(`${key}: expected 2 before and after replacement`, 'unchanged counts');
    }
    if (wakes() !== 3) return simWorldFailure(`replacement: expected 3 wakes, got ${wakes()}`, 'replacement wake');
    tick(start + 3 * hour);
    if (wakes() !== 3) return simWorldFailure('repeat tick duplicated wake', 'repeat wake');
    ctx.recorder.event('replacement', { wakes: wakes() });
    return { ok: true };
  },
}];
