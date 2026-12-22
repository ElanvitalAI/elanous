import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { chaosCatalogPath, loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { drillLedgerPath, readDrillLedger, runDrill } from '../../../kit/chaos-drill/executor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-CHAOS-ARMY-SHARED-ID-PROOF',
  title: 'Every chaos scene has a registered antigen ID before injection',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'catalog-proof');
    mkdirSync(root, { recursive: true });
    const path = join(root, 'chaos-monkeys.yaml');
    const source = readFileSync(chaosCatalogPath(), 'utf8');
    const immune = readFileSync(join(dirname(chaosCatalogPath()), 'immune.yaml'), 'utf8');
    const raw = parse(source) as { monkeys: Array<Record<string, unknown>> };
    try {
      writeFileSync(path, source);
      writeFileSync(join(root, 'immune.yaml'), immune);
      const catalog = loadChaosCatalog(path);
      assert.ok(catalog.monkeys.length > 0, 'the catalogue must not be empty');
      assert.equal(catalog.monkeys.filter(m => !m.antigen.trim()).length, 0);
      // Synthetic metadata events at the same load boundary used by CLI and chaos scenes.
      for (const [index, monkey] of raw.monkeys.entries()) {
        for (const value of [undefined, '', '  ', 42, 'not-in-the-immune-catalogue']) {
          const changed = structuredClone(raw);
          if (value === undefined) delete changed.monkeys[index]!.antigen;
          else changed.monkeys[index]!.antigen = value;
          writeFileSync(path, stringify(changed));
          assert.throws(() => loadChaosCatalog(path), error => error instanceof Error
            && error.message.includes(`monkeys[${monkey.id}]`)
            && error.message.includes('antigen'), `invalid antigen accepted: ${monkey.id}`);
        }
      }
      // A dangling reference must fail even when the chaos catalogue itself is unchanged.
      writeFileSync(path, source);
      const missing = parse(immune) as { antigens: Array<{ id: string }> };
      missing.antigens = missing.antigens.filter(a => a.id !== 'loops.trigger-tick.stale');
      writeFileSync(join(root, 'immune.yaml'), stringify(missing));
      assert.throws(() => loadChaosCatalog(path), /unknown antigen loops\.trigger-tick\.stale/);
      writeFileSync(join(root, 'immune.yaml'), immune);
      const result = await runDrill(loadChaosCatalog(path), 'chaos.cos-down', {
        universe: 'sim', root, now: new Date('2026-12-09T00:00:00.000Z'),
      });
      assert.equal(result.verdict, 'PASS');
      assert.equal(result.antigen, 'chaos.cos-down');
      const ledger = readDrillLedger(drillLedgerPath(root, catalog));
      assert.ok(ledger.some(row => row.phase === 'inject'));
      assert.ok(ledger.some(row => row.phase === 'verdict'));
      assert.ok(ledger.every(row => row.antigen === 'chaos.cos-down'));
      ctx.recorder.event('chaos.catalog.validated', { scenes: catalog.monkeys.length, missingIds: 0, rejectedMutations: raw.monkeys.length * 5 + 1 });
      // Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd)
      // are n/a: metadata validation does not spawn, signal, or modify process ownership.
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'chaos antigen metadata contract failed', diff: error instanceof Error ? error.message : String(error) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
