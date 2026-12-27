// CHAOS-LYING-DIAGNOSIS-DRILLS — Chaos lying-diagnosis 6 drills and truthful-detection verdict axis
import { join, resolve } from 'node:path';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { chaosReport, drillLedgerPath, readDrillLedger, runDrill } from '../../../kit/chaos-drill/executor.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = new Date('2026-12-26T00:00:00.000Z');

const EXPECTED_LYING: ReadonlyArray<readonly [string, string]> = [
  ['lying.control-kpi-ok', 'FLEET-AUDIT'],
  ['lying.green-inventory', 'BRD'],
  ['lying.ledger-rotation', 'INCIDENT-LEDGER'],
  ['lying.old-version-process', 'SERVE-UPGRADE-WATCH'],
  ['lying.swap-pressure', 'GUARDIAN'],
  ['lying.stale-cause-incomplete-tick', 'BOTTLENECK-DOCTOR'],
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHAOS-LYING-DIAGNOSIS-DRILLS',
    title: 'Chaos lying-diagnosis 6 drills and truthful-detection verdict axis',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'chaos-lying');
      const catalog = loadChaosCatalog();

      // 1. Six lying-diagnosis monkeys in chaos-monkeys.yaml pass with truthful detection (sim & test universe).
      for (const [id, expectedActor] of EXPECTED_LYING) {
        if (!catalog.monkeys.some(m => m.id === id)) {
          return simWorldFailure(`missing-monkey:${id}`, `${id} missing from chaos-monkeys.yaml`);
        }
        const r = await runDrill(catalog, id, { universe: 'test', root, now: T0 });
        if (r.verdict !== 'PASS' || !r.detectTruthful || r.detectedBy !== expectedActor || r.healedBy !== expectedActor) {
          return simWorldFailure(`lying-drill-failed:${id}`, JSON.stringify(r));
        }
      }

      // 2. Real blind-auditor & blind-doctor lying detections fail with false-detect and detectTruthful=false.
      const blindAudit = await runDrill(catalog, 'lying.control-kpi-ok', { universe: 'sim', root, now: T0, overrides: { skip_primary_crosscheck: true } });
      if (blindAudit.verdict !== 'FAIL' || blindAudit.reason !== 'false-detect' || blindAudit.detectTruthful !== false) {
        return simWorldFailure('false-detect-not-caught', JSON.stringify(blindAudit));
      }
      const blindDoctor = await runDrill(catalog, 'lying.stale-cause-incomplete-tick', { universe: 'sim', root, now: T0, overrides: { skip_park_freshness: true } });
      if (blindDoctor.verdict !== 'FAIL' || blindDoctor.reason !== 'false-detect' || blindDoctor.detectTruthful !== false) {
        return simWorldFailure('false-detect-stale-cause-not-caught', JSON.stringify(blindDoctor));
      }

      // 3. E1: Existing body-breaking scenes retain their exact existing verdicts.
      const cosDown = await runDrill(catalog, 'chaos.cos-down', { universe: 'sim', root, now: T0 });
      if (cosDown.verdict !== 'PASS' || cosDown.detectedBy !== 'OP-ORGAN' || cosDown.healedBy !== 'OP-ORGAN' || cosDown.detectTruthful !== true) {
        return simWorldFailure('body-breaking-pass-regressed', JSON.stringify(cosDown));
      }
      const unhealed = await runDrill(catalog, 'meta.guardian-tick-stopped', { universe: 'sim', root, now: T0 });
      if (unhealed.verdict !== 'FAIL' || unhealed.reason !== 'detected-not-healed' || unhealed.detectTruthful !== true) {
        return simWorldFailure('body-breaking-gap-regressed', JSON.stringify(unhealed));
      }

      // 4. chaosReport counts detectTruthfulPct independently of selfHealPct.
      const rep = chaosReport(readDrillLedger(drillLedgerPath(root, catalog)), 0);
      if (rep.drills !== 10 || rep.selfHealPct !== 70 || rep.detectTruthfulPct !== 80) {
        return simWorldFailure('report-counts-mismatch', JSON.stringify({ drills: rep.drills, selfHealPct: rep.selfHealPct, detectTruthfulPct: rep.detectTruthfulPct }));
      }

      // 5. AUD-FALSE-GREEN-CONTROL-KPI elan-sim scene passes.
      const aud = await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/fleet-audit/AUD-FALSE-GREEN-CONTROL-KPI.yaml'), 'fleet-audit');
      const tm = aud.receipt?.expect.find(e => e.expect.kind === 'incident' && e.expect.row === 'train-manager');
      if (aud.receipt?.verdict !== 'pass' || aud.receipt.knownDefect !== null || !tm?.pass || !tm.why.includes('false-green')) {
        return simWorldFailure('aud-false-green-failed', JSON.stringify(aud.receipt));
      }

      ctx.recorder.event('simkit.metric', { tasks: 9, completed: 9, hints: 0, calls: 0, costUsd: 0 });
      ctx.recorder.event('chaos.lying_diagnosis', { drills: rep.drills, selfHealPct: rep.selfHealPct, detectTruthfulPct: rep.detectTruthfulPct });
      return { ok: true };
    },
  },
];
