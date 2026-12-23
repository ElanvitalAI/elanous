import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { CATALOG_DOMAIN, runCatalogPatrol } from '../../../kit/immune/catalog-patrol.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-ANTIGEN-CATALOG-COVERAGE-PROOF',
  title: 'Every catalog antigen has a detector and first-aid pair; gaps get one owner handoff',
  async run(ctx) {
    try {
    const policyDir = join(ctx.universeRoot, 'catalog-policy');
    mkdirSync(policyDir, { recursive: true });
    const shipped = resolve(import.meta.dir, '../../../../graphs/policies');
    const immune = parse(readFileSync(join(shipped, 'immune.yaml'), 'utf8'));
    const chaos = readFileSync(join(shipped, 'chaos-monkeys.yaml'), 'utf8');
    writeFileSync(join(policyDir, 'chaos-monkeys.yaml'), chaos);
    const save = () => writeFileSync(join(policyDir, 'immune.yaml'), stringify(immune));
    save();
    const deliveries: string[] = [];
    let available = false;
    const ports = {
      stateRoot: ctx.universeRoot, policyDir, now: new Date('2026-12-21T00:00:00Z'), by: 'catalog-proof',
      post: (_key: string, to: string, _body: string) => { if (!available) return null; deliveries.push(to); return deliveries.length; },
    };
    assert.equal(runCatalogPatrol(ports).unpaired, 0);
    // Synthetic catalog corruption goes through the same disk reader and case writer as Guardian.
    const row = immune.antigens.find((r: { id: string }) => r.id === 'queue.car-left-queue');
    const door = row.door;
    delete row.door;
    save();
    assert.equal(runCatalogPatrol(ports).unpaired, 1);
    assert.equal(readCases(ctx.universeRoot, CATALOG_DOMAIN)[0]!.state, 'detected');
    available = true;
    assert.deepEqual(runCatalogPatrol(ports).handedOff, ['queue.car-left-queue']);
    assert.deepEqual(runCatalogPatrol(ports).handedOff, []);
    assert.deepEqual(deliveries, [immune.catalog_patrol.owner]);
    assert.equal(readCases(ctx.universeRoot, CATALOG_DOMAIN)[0]!.state, 'escalated');
    // A broken source must not masquerade as an empty, healthy catalog.
    writeFileSync(join(policyDir, 'immune.yaml'), '{}');
    assert.throws(() => runCatalogPatrol(ports));
    assert.equal(readCases(ctx.universeRoot, CATALOG_DOMAIN)[0]!.state, 'escalated');
    row.door = door;
    save();
    assert.equal(runCatalogPatrol(ports).unpaired, 0);
    assert.equal(readCases(ctx.universeRoot, CATALOG_DOMAIN)[0]!.state, 'resolved');
    // A missing reference must not bypass either pairing check.
    const path = join(policyDir, 'chaos-monkeys.yaml');
    const broken = parse(chaos);
    const monkey = broken.monkeys[0];
    const antigen = monkey.antigen;
    delete monkey.antigen;
    monkey.expect.detect_by = [];
    monkey.expect.heal_by = [' '];
    writeFileSync(path, stringify(broken));
    const invalid = `invalid-monkey-${monkey.id}`;
    assert.deepEqual(runCatalogPatrol(ports).gaps, [
      { id: invalid, missing: ['chaos.antigen', 'chaos.detect_by', 'chaos.heal_by'] },
    ]);
    monkey.antigen = antigen;
    writeFileSync(path, stringify(broken));
    assert.throws(() => loadChaosCatalog(path), /expect\.detect_by.*expect\.heal_by/);
    assert.deepEqual(runCatalogPatrol(ports).gaps, [
      { id: antigen, missing: ['chaos.detect_by', 'chaos.heal_by'] },
    ]);
    writeFileSync(path, chaos);
    assert.ok(loadChaosCatalog(path).monkeys.length > 0);
    assert.equal(runCatalogPatrol(ports).unpaired, 0);
    assert.ok(readCases(ctx.universeRoot, CATALOG_DOMAIN).every(c => c.state === 'resolved'));
    ctx.recorder.event('sup:immune-catalog-coverage', { unpaired: 0, handoffs: deliveries.length, resolved: true });
    return { ok: true };
    } catch (error) { return { ok: false, reason: 'catalog-coverage-mismatch', diff: String(error) }; }
  },
}];
