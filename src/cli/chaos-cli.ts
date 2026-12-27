// ── `eln chaos list|run|report` (CHAOS-ARMY-HARNESS · ELAN-AUTONOMY-DRILLS) ──
// The Simian Army drill runner. `run <monkey|incident|all|stage1>` injects through the ONE shared executor, ticks the real healer,
// rolls the injection back and writes the drill ledger (<state>/chaos/drills.jsonl). Universes:
//   sim  = a fresh temp universe per drill (the verdict rows are copied into this universe's ledger for the daily report)
//   test = this isolated test universe's state root (`bun bin/elanous.mjs --config-dir <dir> chaos run … --universe test`)
//   live = refused unless a declared window (graphs/policies/chaos-monkeys.yaml policy.live.windows) covers now and names the monkey
// 종료 코드: 0 = every drill PASS · 1 = a drill FAIL (the gap list) · 2 = argument / guard / catalogue error.
import type { Command } from 'commander';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { loadChaosCatalog, type ChaosUniverse } from '../kit/chaos-drill/catalog.js';
import { chaosReport, drillLedgerPath, readDrillLedger, runDrill, runIncident, type DrillResult } from '../kit/chaos-drill/executor.js';

const UNIVERSES = new Set<ChaosUniverse>(['sim', 'test', 'live']);

function row(r: DrillResult): string {
  const re = r.reinject ? `${r.reinject.mttrMin ?? '-'}m(${r.reinject.deltaMin === null ? '-' : (r.reinject.deltaMin > 0 ? '+' : '') + r.reinject.deltaMin})` : '-';
  return [r.incident ?? r.monkey, r.verdict, r.detectTruthful ? 'yes' : 'no', r.reason ?? '', r.detectedBy ?? '-', r.healedBy ?? '-', r.mttrMin === null ? '-' : `${r.mttrMin}m`,
    r.memoryUpdated || r.reinject?.memoryUpdated ? 'yes' : 'no', re].join(' | ');
}

export function registerChaosCommands(program: Command): void {
  const chaos = program.command('chaos').description('Chaos army — inject org/trigger/host faults and measure who heals and how fast (CHAOS-ARMY-HARNESS)');

  chaos.command('list').option('--json', 'JSON').description('Monkeys and incidents in the catalogue').action((o: { json?: boolean }) => {
    const c = loadChaosCatalog();
    if (o.json) { console.log(JSON.stringify({ monkeys: c.monkeys, incidents: c.incidents }, null, 2)); return; }
    for (const m of c.monkeys) console.log(`${m.id.padEnd(36)} ${m.family.padEnd(18)} door=${m.door.padEnd(17)} heal=${m.expect.healBy.join('/')} · ${m.universes.join(',')}${m.gap ? ' · GAP' : ''}`);
    console.log(`incidents ${c.incidents.length} (replayable ${c.incidents.filter(i => i.replay).length})`);
  });

  chaos.command('run <target>')
    .description('Run a monkey id · an incident id (inc-…) · all · stage1 · stage2')
    .option('--universe <u>', 'sim | test | live', 'sim')
    .option('--window <id>', 'declared live window id (live only)')
    .option('--json', 'JSON results')
    .action(async (target: string, o: { universe: string; window?: string; json?: boolean }) => {
      const universe = o.universe as ChaosUniverse;
      if (!UNIVERSES.has(universe)) { console.error(`--universe must be sim | test | live (got ${o.universe})`); process.exitCode = 2; return; }
      let catalog;
      try { catalog = loadChaosCatalog(); } catch (e) { console.error(String(e)); process.exitCode = 2; return; }
      const state = elanousStateRoot();
      const ids = target === 'all' ? catalog.monkeys.map(m => m.id)
        : target === 'stage1' || target === 'stage2' ? catalog.monkeys.filter(m => m.stage === (target === 'stage1' ? 1 : 2)).map(m => m.id)
        : [target];
      const results: DrillResult[] = []; const misses: string[] = [];
      for (const id of ids) {
        const root = universe === 'sim' ? mkdtempSync(join(tmpdir(), 'eln-chaos-')) : state;
        try {
          const now = new Date();
          const r = id.startsWith('inc-') ? await runIncident(catalog, id, { universe, root, now, window: o.window ?? null })
            : await runDrill(catalog, id, { universe, root, now, window: o.window ?? null });
          if ('drill' in r) {
            results.push(r);
            if (universe === 'sim') {
              // keep the sim drill's ledger rows in this universe's ledger (the daily report reads one ledger)
              const into = drillLedgerPath(state, catalog);
              mkdirSync(dirname(into), { recursive: true });
              for (const l of readDrillLedger(drillLedgerPath(root, catalog))) appendFileSync(into, `${JSON.stringify(l)}\n`);
            }
          } else misses.push(`${r.incident}: no replay monkey — needs ${r.needs}`);
        } catch (e) {
          console.error(String(e instanceof Error ? e.message : e)); process.exitCode = 2;
        } finally { if (universe === 'sim') rmSync(root, { recursive: true, force: true }); }
      }
      if (o.json) console.log(JSON.stringify({ results, misses }, null, 2));
      else {
        console.log('monkey | verdict | truthful | red reason | detected by | healed by | MTTR | memory | reinject MTTR(Δ)');
        for (const r of results) console.log(row(r));
        for (const m of misses) console.log(m);
        const gaps = results.filter(r => r.gap).map(r => `- ${r.monkey}: ${r.gap}`);
        if (gaps.length) console.log(`gaps (${gaps.length}):\n${gaps.join('\n')}`);
      }
      if (process.exitCode !== 2 && (results.some(r => r.verdict === 'FAIL') || misses.length)) process.exitCode = 1;
    });

  chaos.command('report')
    .description('Daily drill report — self-heal % and MTTR per monkey from the drill ledger')
    .option('--since-h <h>', 'window in hours', '24')
    .option('--json', 'JSON')
    .action((o: { sinceH: string; json?: boolean }) => {
      const catalog = loadChaosCatalog();
      const rows = readDrillLedger(drillLedgerPath(elanousStateRoot(), catalog));
      const rep = chaosReport(rows, Date.now() - Number(o.sinceH) * 3_600_000);
      if (o.json) { console.log(JSON.stringify(rep, null, 2)); return; }
      console.log(`chaos drills ${rep.drills} · self-heal ${rep.selfHealPct}% · detect-truthful ${rep.detectTruthfulPct}% (last ${o.sinceH}h)`);
      for (const r of rep.rows) console.log(`${r.monkey.padEnd(36)} ${r.pass}/${r.drills} self-heal ${String(r.selfHealPct).padStart(3)}% · detect-truthful ${String(r.detectTruthfulPct).padStart(3)}% · MTTR p50 ${r.mttrP50Min ?? '-'}m · healers ${r.healers}${r.lastReason ? ` · ${r.lastReason}` : ''}`);
    });
}
