// IMMUNE-TRIGGER-STEWARD-DRIFT-HEAL — Synthetic trigger drift and fire lag produce a prescription and one applied treatment
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStewardPolicy, runStewardCycle, stewardHome } from '../../../kit/trigger-steward/live.js';
import { TRIGGER_DECLARATION_DRIFT_LOG } from '../../../loops/trigger-cli.js';
import { loopCronLogPath } from '../../../loops/loop-log.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-TRIGGER-STEWARD-DRIFT-HEAL',
    title: 'Synthetic trigger drift and fire lag produce a prescription and one applied treatment',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const packageRoot = join(ctx.universeRoot, 'package');
      const file = 'graphs/triggers/sim-steward.yaml';
      const graphId = 'sim-steward';
      const now = new Date('2026-12-22T12:00:00Z');
      mkdirSync(join(packageRoot, 'graphs/triggers'), { recursive: true });

      const declaration = (cron: string) =>
        `graph_id: ${graphId}\nloop:\n  owner: SIM-OWNER\n  trigger: { cron: '${cron}' }\n  goal: { kind: file-mtime, path: proof.txt, max_age_min: 60 }\n`;
      writeFileSync(join(packageRoot, file), declaration('0 * * * *'));

      const db = openTriggerRegistry(stateRoot);
      let beforeSha: string;
      try {
        beforeSha = registerTrigger(db, readTriggerDecl(file, packageRoot), {
          packageRoot,
          now: new Date(now.getTime() - 4 * 3_600_000),
        }).row.declSha;
      } finally {
        db.close();
      }

      // Introduce declaration drift (cron changed) and write the install-pass drift log entry.
      writeFileSync(join(packageRoot, file), declaration('*/30 * * * *'));
      const driftPath = loopCronLogPath(TRIGGER_DECLARATION_DRIFT_LOG, stateRoot);
      mkdirSync(join(driftPath, '..'), { recursive: true });
      writeFileSync(
        driftPath,
        JSON.stringify({
          at: now.toISOString(),
          graphId,
          file: join(packageRoot, file),
          registrySha: beforeSha,
          why: 'Registered declaration differs',
        }) + '\n',
      );

      const policy = loadStewardPolicy();
      const options = {
        stateRoot,
        packageRoot,
        now,
        policy,
        read: { actors: new Set(['SIM-OWNER']), capacity: null },
      };

      const first = await runStewardCycle(options);
      const second = await runStewardCycle(options);

      const registry = openTriggerRegistry(stateRoot);
      let afterRow;
      try {
        afterRow = listTriggers(registry).find(r => r.graphId === graphId);
      } finally {
        registry.close();
      }

      const treatmentFile = join(stewardHome(stateRoot), 'treatments.jsonl');
      let treatments: { graphId: string; outcome: string }[] = [];
      try {
        treatments = readFileSync(treatmentFile, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as { graphId: string; outcome: string });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }

      const observed = {
        drift: first.cycle.totals.driftStale,
        lag: first.cycle.totals.lagging,
        hasReregister: first.cycle.prescriptions.some(p => p.kind === 'reregister'),
        hasCauseCard: first.cycle.prescriptions.some(p => p.kind === 'cause-card'),
        updatedSha: afterRow ? afterRow.declSha !== beforeSha : false,
        cron: afterRow?.cron ?? null,
        owner: afterRow?.owner ?? null,
        stage: afterRow?.stage ?? null,
        resolved: second.cycle.totals.driftResolved,
        repeatWritten: second.written,
        treatments: treatments.map(t => `${t.graphId}:${t.outcome}`),
      };

      ctx.recorder.event('trigger-steward:drift-heal', observed);
      ctx.recorder.event('simkit.metric', {
        tasks: 1,
        completed: observed.treatments.length === 1 && observed.resolved === 1 ? 1 : 0,
        hints: 0,
        calls: 2,
      });

      const ok =
        observed.drift === 1 &&
        observed.lag === 1 &&
        observed.hasReregister &&
        observed.hasCauseCard &&
        observed.updatedSha &&
        observed.cron === '*/30 * * * *' &&
        observed.owner === 'SIM-OWNER' &&
        observed.stage === 'live' &&
        observed.resolved === 1 &&
        observed.repeatWritten === 0 &&
        observed.treatments.length === 1 &&
        observed.treatments[0] === 'sim-steward:updated';

      if (!ok) {
        return simWorldFailure('drift-not-treated', JSON.stringify(observed));
      }
      return { ok: true };
    },
  },
];
