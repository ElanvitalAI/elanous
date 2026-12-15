import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './run-doctor-red-stage-exit.js';
import { runSimWorlds } from '../kernel.js';
import { join, resolve } from 'node:path';

for (const engine of ['legacy', 'graph'] as const) {
  test(`RUN-DOCTOR-RED-STAGE-EXIT · seeds 1..5 · no unknown class · ${engine}`, async () => {
    const root = mkdtempSync(`${tmpdir()}/sim-rd-stage-exit-${engine}-`);
    try {
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors', scenarioId: 'RUN-DOCTOR-RED-STAGE-EXIT', seed: 1, engine, universeRoot: root,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        random: () => 0.5, device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(simWorldScenarios.map((s) => s.id)).toEqual(['RUN-DOCTOR-RED-STAGE-EXIT']);
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      const rows = (events.find((e) => e.kind === 'run-doctor-red-stage-exit')?.data as { rows: Array<{ seed: number; stage: string; exit: number | null; cls: string; kind: string }> }).rows;
      expect(rows).toHaveLength(30);
      const seed1 = rows.filter((r) => r.seed === 1).map((r) => [r.stage, r.exit, r.cls]).sort();
      expect(seed1).toEqual([
        ['changed-tsc', 124, 'changed-tsc-timeout@minim5'],
        ['merge-main', null, 'merge-main-conflict'],
        ['focused', 1, 'focused-new-failure'],
        ['focused', 124, 'focused-timeout@minim5'],
        ['ratchet', 1, 'rules-and-ratchets'],
        ['ratchet', null, 'rules-and-ratchets'],
      ].sort());
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

// review r1·r2: the scene runs through the REAL sim kernel entry (pack yaml ⊕ expect table · worldId supervisors) on each engine
for (const engine of ['legacy', 'graph'] as const) {
  test(`RUN-DOCTOR-RED-STAGE-EXIT through the sim kernel · ${engine} · pass`, async () => {
    const stateRoot = mkdtempSync(`${tmpdir()}/sim-rd-stage-exit-kernel-${engine}-`);
    try {
      const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine, only: 'RUN-DOCTOR-RED-STAGE-EXIT', expectBaseFile: null, stateRoot,
        runId: `rd-stage-exit-${engine}`, isolate: 'inline', mainRefRoot: resolve(import.meta.dir, '../../../..') });
      expect(summary.scenarios.map((r) => `${r.world}/${r.scenario}:${r.verdict}`)).toEqual(['supervisors/RUN-DOCTOR-RED-STAGE-EXIT:pass']);
      expect(summary.ok).toBe(true);
      // the kernel's own recorder (this engine's run): every RED classified · seed 1 rows as pinned literals
      const recorded = readFileSync(join(stateRoot, 'sim-world', `rd-stage-exit-${engine}`, 'RUN-DOCTOR-RED-STAGE-EXIT', 'events.jsonl'), 'utf8')
        .split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind?: string; data?: { engine: string; rows: Array<{ seed: number; stage: string; exit: number | null; cls: string; kind: string }> } })
        .find((e) => e.kind === 'run-doctor-red-stage-exit');
      expect(recorded?.data?.engine).toBe(engine);
      expect(recorded?.data?.rows).toHaveLength(30);
      expect(recorded?.data?.rows.filter((r) => r.kind === 'unknown')).toEqual([]);
      expect(recorded?.data?.rows.filter((r) => r.seed === 1).map((r) => [r.stage, r.exit, r.cls]).sort()).toEqual([
        ['changed-tsc', 124, 'changed-tsc-timeout@minim5'],
        ['focused', 1, 'focused-new-failure'],
        ['focused', 124, 'focused-timeout@minim5'],
        ['merge-main', null, 'merge-main-conflict'],
        ['ratchet', 1, 'rules-and-ratchets'],
        ['ratchet', null, 'rules-and-ratchets'],
      ].sort());
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 120_000);
}
