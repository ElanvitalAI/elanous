// OP-ELAN-BOTTLENECK-DOCTOR-1-1 — Bottleneck doctor contract C1/E1/U1 green through the real entry point.
// Runs the supervisors/OP-ELAN-BOTTLENECK-DOCTOR contract scene (REAL src/cli/op-elan-bottleneck-doctor.ts
// `diagnoseBottleneck` + cycle/verify/handoff against fake devices in ctx.universeRoot under a temporary
// --config-dir) and checks its registered expectation and C1/E1/U1 evidence against independent literals.
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { lookupSimWorldExpectation } from '../expect.js';
import { simWorldScenarios as doctorScenes } from '../supervisors/op-elan-bottleneck-doctor.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-ELAN-BOTTLENECK-DOCTOR-1-1',
    title: 'Bottleneck doctor contract C1/E1/U1 green through the real entry point',
    async run(ctx) {
      const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
      const expected = lookupSimWorldExpectation(table, 'supervisors', 'OP-ELAN-BOTTLENECK-DOCTOR', ctx.engine)?.entry;
      if (expected?.expect !== 'green' || expected.greenSince !== '2026-12-09') {
        return { ok: false, reason: 'Supervisors expectation must be green since 2026-12-09', diff: JSON.stringify(expected ?? null) };
      }
      if (doctorScenes.length !== 1 || doctorScenes[0]!.id !== 'OP-ELAN-BOTTLENECK-DOCTOR') {
        return { ok: false, reason: 'contract scene missing', diff: JSON.stringify(doctorScenes.map((s) => s.id)) };
      }
      let evidence: Readonly<Record<string, unknown>> | undefined;
      const inner: SimWorldScenarioContext = {
        ...ctx,
        recorder: {
          ...ctx.recorder,
          event(kind, data) {
            if (kind === 'op-elan-bottleneck-doctor') evidence = data;
            ctx.recorder.event(kind, data);
          },
        },
      };
      const out = await doctorScenes[0]!.run(inner);
      if (!out.ok) return out;
      const ev = evidence as
        { rows: Array<Record<string, unknown>>; contract: string[]; configDir: string } | undefined;
      const got = JSON.stringify({ contract: ev?.contract, configDir: ev?.configDir, rows: ev?.rows.map((r) => [r.s1Status, r.s3Owner, r.s4Owner, r.brainWakeups, r.e1]) });
      const e1 = '{"selection":{"candidates":[],"ignite":false},"prescription":null}';
      const want = JSON.stringify({
        contract: ['C1', 'E1', 'U1'],
        configDir: join(ctx.universeRoot, 'config-dir'),
        rows: Array.from({ length: 5 }, () => ['done', 'REVIEW-LOOP', 'TRAIN-MANAGER', 0, e1]),
      });
      if (got !== want) return { ok: false, reason: 'C1/E1/U1 evidence diverged from literals', diff: `${got}\n!=\n${want}` };
      return { ok: true };
    },
  },
];
