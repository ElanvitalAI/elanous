import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { candidateTriggerYaml, classifyCrontab, HOST_SCHEDULE_RECIPES_YAML, loadHostSchedulePolicy } from '../../../loops/host-schedule-migrate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-HOSTS-FROM-WORLD-FACTS-2',
  title: 'A migrated cron command exiting 9 reaches failed, not done',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const seatState = join(ctx.universeRoot, 'seat');
    const folder = join(ctx.universeRoot, 'triggers');
    mkdirSync(seatState, { recursive: true });
    mkdirSync(folder, { recursive: true });
    const policy = loadHostSchedulePolicy(resolve(import.meta.dir, '../../../..'));
    const row = classifyCrontab('8 * * * * exit 9', policy).rows[0];
    if (!row?.graphId || row.bucket !== 'hq') return { ok: false, diff: 'synthetic cron was not classified as an hq trigger' };
    const file = join(folder, `${row.graphId}.yaml`);
    writeFileSync(join(folder, 'recipes.yaml'), HOST_SCHEDULE_RECIPES_YAML);
    writeFileSync(file, candidateTriggerYaml(row, policy));
    const window = '2026-12-01T03:07:00.000Z';
    ctx.recorder.event('cron.synthetic-trigger', { graphId: row.graphId, command: 'exit 9', window });
    const result = await runGraph(file, { runId: 'synthetic-rc9', quiet: true, deps: { root: stateRoot },
      input: { graphId: row.graphId, window, stage: 'live', attempt: 1, shadowDir: join(stateRoot, 'shadow'), vars: { stateRoot, seatState } } });
    const raw = readFileSync(join(stateRoot, 'loops', 'host-schedule', 'runs.jsonl'), 'utf8');
    const rows = raw.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
    const stamped = existsSync(join(stateRoot, 'loops', 'host-schedule', `${row.graphId}.stamp`));
    ctx.recorder.event('cron.result', { status: result.status, path: result.path, ledger: raw, stamped });
    const ledger = rows[0];
    const ok = result.status === 'failed' && JSON.stringify(result.path) === JSON.stringify(['run', 'failed'])
      && rows.length === 1 && ledger?.graphId === row.graphId && ledger.runId === 'synthetic-rc9'
      && ledger.window === window && ledger.outcome === 'fail' && ledger.exitCode === 9 && !stamped;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ status: result.status, path: result.path, ledger: raw, stamped }) };
  },
}];
