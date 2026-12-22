// CHAOS-ARMY-HARNESS — the shared executor as a graph node kind (`kit:chaos-drill`): a graph (or a daily trigger) runs drills
// and reads the report through this one entry · actions: run (target = monkey id · incident id · stage1 · stage2 · all) · report.
// Sim only from a graph node: test and live drills go through `eln chaos run` so the operator's universe flag is explicit.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadChaosCatalog } from './catalog.js';
import { chaosReport, drillLedgerPath, readDrillLedger, runDrill, runIncident, type DrillResult } from './executor.js';

export async function runChaosKit(action: string, inputs: Readonly<Record<string, unknown>>, defaultRoot: string) {
  const root = typeof inputs.stateRoot === 'string' ? inputs.stateRoot : defaultRoot;
  const catalog = loadChaosCatalog();
  if (action === 'daily') {
    const { runDailyLadder } = await import('./daily.js');
    return runDailyLadder(catalog, root);
  }
  if (action === 'report') {
    const since = typeof inputs.sinceH === 'number' ? inputs.sinceH : 24;
    return { ok: true, outcome: 'ok', result: chaosReport(readDrillLedger(drillLedgerPath(root, catalog)), Date.now() - since * 3_600_000) };
  }
  if (action !== 'run' || typeof inputs.target !== 'string') return { ok: false, outcome: 'fail', error: 'kit:chaos-drill needs action run with a target, or action report' };
  const t = inputs.target;
  const ids = t === 'all' ? catalog.monkeys.map(m => m.id) : t === 'stage1' || t === 'stage2' ? catalog.monkeys.filter(m => m.stage === (t === 'stage1' ? 1 : 2)).map(m => m.id) : [t];
  const results: DrillResult[] = [];
  for (const id of ids) {
    const u = mkdtempSync(join(tmpdir(), 'chaos-node-'));
    try {
      const r = id.startsWith('inc-') ? await runIncident(catalog, id, { universe: 'sim', root: u, now: new Date() }) : await runDrill(catalog, id, { universe: 'sim', root: u, now: new Date() });
      if ('drill' in r) results.push(r);
    } finally { rmSync(u, { recursive: true, force: true }); }
  }
  return { ok: true, outcome: results.every(r => r.verdict === 'PASS') ? 'ok' : 'gaps', result: { results, gaps: results.filter(r => r.gap).map(r => ({ monkey: r.monkey, reason: r.reason, gap: r.gap })) } };
}
