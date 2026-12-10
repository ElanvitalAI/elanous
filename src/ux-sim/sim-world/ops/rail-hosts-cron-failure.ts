import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import {
  DESIRED_FILENAME,
  DESIRED_PREV_FILENAME,
  pinDesiredSha,
  readDesiredRecord,
} from '../../../kit/stage-ledger/rail-desired.js';
import { candidateTriggerYaml, classifyCrontab, HOST_SCHEDULE_RECIPES_YAML, loadHostSchedulePolicy } from '../../../loops/host-schedule-migrate.js';
import type { SimWorldScenario } from '../types.js';

const SHA_1 = '1'.repeat(40);
const SHA_2 = '2'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-HOSTS-FROM-WORLD-FACTS-2',
  title: 'A migrated cron command exiting 9 reaches failed, and partial-rail DESIRED.json updates follow Linux HQ eligibility',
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
    const cronOk = result.status === 'failed' && JSON.stringify(result.path) === JSON.stringify(['run', 'failed'])
      && rows.length === 1 && ledger?.graphId === row.graphId && ledger.runId === 'synthetic-rc9'
      && ledger.window === window && ledger.outcome === 'fail' && ledger.exitCode === 9 && !stamped;

    const railDir = join(stateRoot, 'rail');
    const facts = resolveFacts({
      policy: null,
      actors: [
        { host: 'sim-mac-hand-a', tags: ['os:macos', 'role:hand'], registryHealth: 'ready' },
        { host: 'sim-mac-hand-b', tags: ['os:macos', 'role:hand'], registryHealth: 'ready' },
        { host: 'hq-macos', tags: ['os:macos', 'role:hq'], registryHealth: 'ready' },
        { host: 'hq-linux-down', tags: ['os:linux', 'role:hq'], registryHealth: 'down' },
        { host: 'hq-linux-live', tags: ['os:linux', 'role:hq'], registryHealth: 'ready' },
      ].map(({ host, tags, registryHealth }) => ({
        id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
        meta: { tags, registryHealth },
      })),
    });
    const dispatched: Array<string | undefined> = [];
    const runPartial = (hosts: string) => railLedgerRun(['install'], {
      stateRoot,
      facts,
      env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rail:linux-hq-sim' },
      spawn: (_argv, env) => { dispatched.push(env.RAIL_EXPECTED_SHA); return 0; },
    }, { railDir, pin: SHA_2, hosts });

    const seedRes = pinDesiredSha({ railDir, stateRoot, sha: SHA_1, by: 'OP' });
    const seededRaw = seedRes.ok ? readFileSync(join(railDir, DESIRED_FILENAME), 'utf8') : '';
    const rcMacWorkers = await runPartial('sim-mac-hand-a sim-mac-hand-b');
    const desiredAfterMacWorkers = readFileSync(join(railDir, DESIRED_FILENAME), 'utf8');
    const prevAfterMacWorkers = existsSync(join(railDir, DESIRED_PREV_FILENAME));
    const rcIneligibleHq = await runPartial('sim-mac-hand-a sim-mac-hand-b hq-macos hq-linux-down');
    const desiredAfterIneligible = readFileSync(join(railDir, DESIRED_FILENAME), 'utf8');
    const rcLinuxHq = await runPartial('hq-linux-live');
    const desiredAfterLinuxHq = readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha;
    const prevAfterLinuxHq = readDesiredRecord(join(railDir, DESIRED_PREV_FILENAME))?.sha;

    ctx.recorder.event('rail.partial-pin-eligibility', {
      rcMacWorkers,
      rcIneligibleHq,
      rcLinuxHq,
      prevAfterMacWorkers,
      desiredAfterLinuxHq,
      prevAfterLinuxHq,
      dispatched,
    });

    const railOk = seedRes.ok
      && rcMacWorkers === 0 && desiredAfterMacWorkers === seededRaw && !prevAfterMacWorkers
      && rcIneligibleHq === 0 && desiredAfterIneligible === seededRaw
      && rcLinuxHq === 0 && desiredAfterLinuxHq === SHA_2 && prevAfterLinuxHq === SHA_1
      && JSON.stringify(dispatched) === JSON.stringify([SHA_2, SHA_2, SHA_2]);

    const ok = cronOk && railOk;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ status: result.status, path: result.path, ledger: raw, stamped, cronOk, railOk, desiredAfterLinuxHq, prevAfterLinuxHq, dispatched }) };
  },
}];
