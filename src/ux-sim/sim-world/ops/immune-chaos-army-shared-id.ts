// IMMUNE-CHAOS-ARMY-SHARED-ID — Chaos-army scenes and antigens share IDs with zero missing antigen IDs
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { chaosCatalogPath, loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { drillLedgerPath, readDrillLedger, runDrill } from '../../../kit/chaos-drill/executor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-CHAOS-ARMY-SHARED-ID',
    title: 'Chaos-army scenes and antigens share IDs with zero missing antigen IDs',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'chaos-metadata-check');
      mkdirSync(root, { recursive: true });
      const catalogFile = join(root, 'chaos-monkeys.yaml');
      const immuneFile = join(root, 'immune.yaml');
      const source = readFileSync(chaosCatalogPath(), 'utf8');
      const immuneSource = readFileSync(join(dirname(chaosCatalogPath()), 'immune.yaml'), 'utf8');

      try {
        writeFileSync(catalogFile, source);
        writeFileSync(immuneFile, immuneSource);

        const catalog = loadChaosCatalog(catalogFile);
        if (catalog.monkeys.length === 0) {
          return simWorldFailure('expected non-empty chaos monkeys catalogue', 'empty-catalogue');
        }
        const missing = catalog.monkeys.filter((m) => !m.antigen.trim()).map((m) => m.id);
        if (missing.length > 0) {
          return simWorldFailure(`chaos scenes missing antigen ID: ${missing.join(', ')}`, 'missing-antigen-id');
        }

        // Independent literal checks for shared IDs between chaos-monkeys.yaml and immune.yaml.
        const staleMarker = catalog.monkeys.find((m) => m.id === 'trigger.stale-marker');
        if (staleMarker?.antigen !== 'loops.trigger-tick.stale') {
          return simWorldFailure(`expected trigger.stale-marker antigen=loops.trigger-tick.stale, got ${staleMarker?.antigen ?? 'none'}`, 'shared-id-mismatch');
        }
        const ghostHost = catalog.monkeys.find((m) => m.id === 'janitor.ghost-host');
        if (ghostHost?.antigen !== 'host.dead-but-ready') {
          return simWorldFailure(`expected janitor.ghost-host antigen=host.dead-but-ready, got ${ghostHost?.antigen ?? 'none'}`, 'shared-id-mismatch');
        }

        // Validation must reject missing or unknown antigen IDs on the real load boundary.
        const parsedCatalog = parse(source) as { monkeys: Array<Record<string, unknown>> };
        const missingIdDoc = structuredClone(parsedCatalog);
        delete missingIdDoc.monkeys[0]!.antigen;
        writeFileSync(catalogFile, stringify(missingIdDoc));
        let rejectedMissing = false;
        try {
          loadChaosCatalog(catalogFile);
        } catch (err) {
          rejectedMissing = err instanceof Error && err.message.includes('antigen');
        }
        if (!rejectedMissing) {
          return simWorldFailure('loadChaosCatalog accepted a monkey with missing antigen ID', 'validation-bypassed');
        }

        const unknownIdDoc = structuredClone(parsedCatalog);
        unknownIdDoc.monkeys[0]!.antigen = 'nonexistent.antigen.id';
        writeFileSync(catalogFile, stringify(unknownIdDoc));
        let rejectedUnknown = false;
        try {
          loadChaosCatalog(catalogFile);
        } catch (err) {
          rejectedUnknown = err instanceof Error && err.message.includes('unknown antigen');
        }
        if (!rejectedUnknown) {
          return simWorldFailure('loadChaosCatalog accepted a monkey with unknown antigen ID', 'validation-bypassed');
        }

        // Restore valid files and run a real simulated drill to confirm antigen ID propagation into receipt and ledger.
        writeFileSync(catalogFile, source);
        const drill = await runDrill(loadChaosCatalog(catalogFile), 'chaos.cos-down', {
          universe: 'sim',
          root,
          now: new Date('2026-12-09T00:00:00.000Z'),
        });
        if (drill.verdict !== 'PASS' || drill.antigen !== 'chaos.cos-down') {
          return simWorldFailure(`expected PASS with antigen=chaos.cos-down, got ${drill.verdict}/${drill.antigen ?? 'null'}`, 'drill-failed');
        }
        const ledger = readDrillLedger(drillLedgerPath(root, catalog));
        if (!ledger.some((row) => row.phase === 'inject') || !ledger.every((row) => row.antigen === 'chaos.cos-down')) {
          return simWorldFailure('drill ledger rows did not preserve antigen=chaos.cos-down', 'ledger-antigen-mismatch');
        }

        ctx.recorder.event('chaos.metadata.validated', { scenes: catalog.monkeys.length, missingIds: 0 });
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
        return { ok: true };
      } catch (err) {
        return simWorldFailure(err instanceof Error ? err.message : String(err), 'chaos-metadata-error');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
