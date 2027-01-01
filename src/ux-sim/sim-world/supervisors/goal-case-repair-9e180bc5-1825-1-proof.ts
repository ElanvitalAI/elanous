// GOAL-CASE-REPAIR-9E180BC5-1825-1-PROOF — Failed host-schedule commands propagate bounded secret-redacted diagnostics into graph failure reasons
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { candidateTriggerYaml, classifyCrontab, HOST_SCHEDULE_RECIPES_YAML, loadHostSchedulePolicy } from '../../../loops/host-schedule-migrate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
// source: graphs/policies/trigger-registry.yaml failure_why.max_chars
const MAX_WHY_CHARS = 300;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-9E180BC5-1825-1-PROOF',
    title: 'Failed host-schedule commands propagate bounded secret-redacted diagnostics into graph failure reasons',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const seatState = join(ctx.universeRoot, 'seat');
      const triggers = join(ctx.universeRoot, 'triggers');
      mkdirSync(seatState, { recursive: true });
      mkdirSync(triggers, { recursive: true });
      writeFileSync(join(triggers, 'recipes.yaml'), HOST_SCHEDULE_RECIPES_YAML);

      const policy = loadHostSchedulePolicy(REPO);
      const runTrigger = async (command: string, runId: string) => {
        const row = classifyCrontab(`8 * * * * ${command}`, policy).rows[0]!;
        const file = join(triggers, `${row.graphId}.yaml`);
        writeFileSync(file, candidateTriggerYaml(row, policy));
        const res = await runGraph(file, {
          runId,
          quiet: true,
          deps: { root: stateRoot },
          input: {
            graphId: row.graphId!,
            window: '2026-12-08T00:08:00.000Z',
            stage: 'live',
            attempt: 1,
            shadowDir: join(stateRoot, 'shadow'),
            vars: { stateRoot, seatState },
          },
        });
        const stamped = existsSync(join(stateRoot, 'loops', 'host-schedule', `${row.graphId}.stamp`));
        return { graphId: row.graphId!, res, stamped };
      };

      const stderrCase = await runTrigger(`echo "cron-status-addb-broken token=${SECRET}" >&2; exit 1`, 'sim-stderr');
      const stdoutCase = await runTrigger('echo "stdout-fallback-cause"; exit 4', 'sim-stdout');
      const silentCase = await runTrigger('exit 6', 'sim-silent');
      const longCase = await runTrigger(`echo "${'z'.repeat(380)}" >&2; exit 2`, 'sim-long');

      const ledgerRows = readFileSync(join(stateRoot, 'loops', 'host-schedule', 'runs.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as Record<string, unknown>);
      const longRowReason = String(ledgerRows[3]?.reason ?? '');

      const checks = {
        stderrRouted: stderrCase.res.status === 'failed' && JSON.stringify(stderrCase.res.path) === '["run","failed"]' && !stderrCase.stamped,
        stderrReason: stderrCase.res.reason === 'run: exit 1: cron-status-addb-broken token=***',
        secretRedacted: !(stderrCase.res.reason ?? '').includes(SECRET),
        stdoutFallback: stdoutCase.res.status === 'failed' && stdoutCase.res.reason === 'run: exit 4: stdout-fallback-cause' && !stdoutCase.stamped,
        silentNoCause: silentCase.res.status === 'failed' && silentCase.res.reason === 'run: exit 6' && !silentCase.stamped,
        bounded: longCase.res.status === 'failed' && longRowReason.startsWith('exit 2: ') && longRowReason.endsWith('…') && longRowReason.length <= MAX_WHY_CHARS,
      };
      ctx.recorder.event('host-schedule.failure-diagnostics', {
        stderrReason: stderrCase.res.reason,
        stdoutReason: stdoutCase.res.reason,
        silentReason: silentCase.res.reason,
        longReasonLen: longRowReason.length,
        checks,
      });

      if (!Object.values(checks).every(Boolean)) {
        return simWorldFailure(
          `host-schedule failure diagnostic missing or unredacted: stderrReason=${stderrCase.res.reason ?? ''}`,
          JSON.stringify({ checks, stderrReason: stderrCase.res.reason, stdoutReason: stdoutCase.res.reason, silentReason: silentCase.res.reason, longRowReason }),
        );
      }
      return { ok: true };
    },
  },
];
