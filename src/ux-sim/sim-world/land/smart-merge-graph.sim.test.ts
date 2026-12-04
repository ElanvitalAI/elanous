import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './smart-merge-graph.js';

setDefaultTimeout(120_000); // 출처: graphs/policies/sim-at-land.yaml (graph runner per scene) · real git repos per scene
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const IDS = ['SMART-MERGE-CLEAN', 'SMART-MERGE-TEXT-CONFLICT', 'SMART-MERGE-UNRESOLVABLE-CARD', 'SMART-MERGE-STALE-BASE-REVERT', 'SMART-MERGE-MOVED-LINES', 'SMART-MERGE-LOCKFILE', 'SMART-MERGE-REGISTRY-UNION', 'SMART-MERGE-MARKERS-IN-HEAD', 'SMART-MERGE-MAIN-MOVES', 'SMART-MERGE-BRAIN-FALLBACK', 'SMART-MERGE-LLM-RETRY', 'SMART-MERGE-HOT-FILE-SERIALIZE',
  'SMART-MERGE-INTENT-ASYNC', 'SMART-MERGE-SUPERVISOR-SILENT', 'SMART-MERGE-OWNER-MAIN-WINS', 'SMART-MERGE-OWNER-SILENT-CARD', 'SMART-MERGE-FIXUP', 'SMART-MERGE-ARG-SKIP-OWNER', 'SMART-MERGE-MAIN-MOVES-DISJOINT'];

test('SMART-MERGE scenes are registered in the land pack and expected green', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(IDS);
  const root = resolve(import.meta.dir, '../../../..');
  const yaml = readFileSync(join(root, 'src/ux-sim/worlds/packs/land/smart-merge-graph.yaml'), 'utf8');
  const exp = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/land/smart-merge-graph.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  for (const id of IDS) {
    expect(yaml).toContain(`id: ${id}`);
    expect(exp.entries[`land/${id}`]?.expect).toBe('green');
  }
});

const table: string[] = [];
for (const scene of simWorldScenarios) {
  for (const seed of [1, 2, 3]) {
    test(`${scene.id} seed ${seed} green`, async () => {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-smart-merge-${scene.id}-${seed}-`));
      dirs.push(universeRoot);
      const events: { kind: string; data: unknown }[] = [];
      const ctx = {
        world: 'land', scenarioId: scene.id, seed, engine: 'graph', universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const started = Date.now();
      const r = await scene.run(ctx);
      table.push(`SMART_MERGE_SIM ${scene.id} seed=${seed} ${r.ok ? 'PASS' : 'FAIL'} ${Date.now() - started}ms ${JSON.stringify(events[0]?.data ?? {}).slice(0, 160)}`);
      expect(r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`).toBe('ok');
      expect(events.length).toBe(1);
    });
  }
}

test('SMART-MERGE scene table', () => { for (const l of table) console.log(l); expect(table.length).toBe(simWorldScenarios.length * 3); });
