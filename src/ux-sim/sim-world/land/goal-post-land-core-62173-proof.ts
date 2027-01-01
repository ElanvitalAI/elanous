// GOAL-POST-LAND-CORE-62173-PROOF — verify the repaired review findings through real entrances.
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { movedEntries, named, OLD_ENTRY_HELP } from '../old-entries.js';
import type { SimWorldScenario } from '../types.js';

const ENV_LIMITS = {
  body_wall_min: 333,
  command_default_sec: 777,
  command_max_sec: 4444,
  command_silent_sec: 555,
  batch_long_percent: 66,
  batch_memory_floor_mb: 3072,
} as const;

// The green-command values registered on 2026-12-31, all for headquarters. A new one is allowed.
const GREEN_ROWS = named(`
  width steps.*.chunks steps.*.cells steps.*.sample steps.*.captain_share steps.*.all_share share hq_load hour_usd day_usd door_concurrency
  door_attempts door_min door_cells plan_min prs_min prove_cells prove_hq_load prove_cell_min prove_door_min prove_host_rest_min readers cell_reviews
  read_min verify_attempts aside_hours stock_low stock_high prepare_places prepare_cells prepare_turns prepare_min prepare_result_min
  break_proposals_hour triage_dodge triage_dodge_looks triage_second_every triage_differ triage_differ_reads triage_wait_min hands_goals hands_round
  hands_cells hands_shared hands_goal_min hands_door_min hands_land_hours hands_read_first hands_read
`, 'headquarters');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-62173-PROOF',
  title: 'Real launch preserves environment limits and requires every green row',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'post-62173-'));
    const hqRoot = join(root, 'hq');
    const receiverRoot = join(root, 'receiver');
    mkdirSync(hqRoot, { recursive: true });
    mkdirSync(receiverRoot, { recursive: true });

    // Deliberately make the HQ ledger differ from the environment supplied to the real launcher.
    const ledger = await setOpsValue({
      key: 'work-limits.yaml#body_wall_min', value: '120', by: 'OP', why: 'post-62173 independent ledger literal',
    }, { stateRoot: hqRoot });
    assert.equal(ledger.ok, true, ledger.ok ? undefined : ledger.error);
    const sentText = JSON.stringify(ENV_LIMITS);
    const launch = spawnElanousSync(['mission', 'launch-env', '--json'], {
      stateDir: hqRoot, cwd: process.cwd(), encoding: 'utf8', timeout: 30_000,
      env: {
        PATH: process.env.PATH,
        HOME: receiverRoot,
        ELANOUS_STATE_DIR: hqRoot,
        ELANOUS_STATE_DIR_SOURCE: 'test',
        ELANOUS_WORK_LIMITS: sentText,
        NODE_ENV: 'test',
      },
    }) as SpawnSyncReturns<string>;
    assert.equal(launch.status, 0, launch.stderr || 'real launch entry point failed');
    const launchOutput = JSON.parse(launch.stdout) as { env?: Record<string, string> };
    const shipped = launchOutput.env?.ELANOUS_WORK_LIMITS;
    assert.equal(shipped, sentText, 'real launch must preserve the explicit environment limits');

    // A separate receiver process starts with an empty ledger and only receives launcher output.
    const receiverCode = `
      import { workLimits } from ${JSON.stringify(new URL('../../../worker/work-limits.js', import.meta.url).href)};
      if (process.env.ELANOUS_STATE_DIR_SOURCE !== 'test') throw new Error('receiver lost test-root provenance');
      console.log(JSON.stringify(workLimits(process.env, ${JSON.stringify(receiverRoot)})));
    `;
    const receiver = spawnSync(process.execPath, ['-e', receiverCode], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 30_000,
      env: { PATH: process.env.PATH, HOME: receiverRoot, ELANOUS_STATE_DIR: receiverRoot, ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_WORK_LIMITS: shipped ?? '' } as unknown as NodeJS.ProcessEnv,
    });
    assert.equal(receiver.status, 0, receiver.stderr || 'receiver process failed');
    const received = JSON.parse(receiver.stdout.trim()) as Record<string, number>;
    assert.deepEqual(received, ENV_LIMITS, 'receiver must get the explicit limits, not the ledger limits');

    // Independent literal reach check: a green-command row that is gone or reaches somewhere else is not acceptable; a new one is.
    const reach = (rows: readonly { file: string; pattern: string; reach?: string }[]) =>
      Object.fromEntries(rows.filter(row => row.file === 'green-command.yaml').map(row => [row.pattern.split('#')[1]!, row.reach]));
    const greenRows = reach(readOpsRegistry(join(process.cwd(), 'graphs/policies/ops-values.yaml')).keys);
    assert.deepEqual(movedEntries(GREEN_ROWS, greenRows), [], `green-command rows gone or reached otherwise. ${OLD_ENTRY_HELP}`);
    // The comparison itself, through the real reader: one row more is no change, an old one that reaches elsewhere or is gone is.
    const policies = join(root, 'policies'), part = join(policies, 'ops-values', 'green-command.yaml');
    mkdirSync(policies, { recursive: true });
    assert.equal(existsSync(policies), true, 'the destination directory must exist before copying policies');
    cpSync(join(process.cwd(), 'graphs/policies/ops-values.yaml'), join(policies, 'ops-values.yaml'));
    cpSync(join(process.cwd(), 'graphs/policies/ops-values'), join(policies, 'ops-values'), { recursive: true });
    const piece = readFileSync(part, 'utf8');
    const line = piece.split('\n').find(text => text.includes('green-command.yaml#stock_low:'))!;
    const seen = [`${piece.trimEnd()}\n${line.replace('stock_low', 'row_of_tomorrow')}\n`, piece.replace(line, line.replace('reach: headquarters', 'reach: launch')), piece.replace(`${line}\n`, '')]
      .map(text => { writeFileSync(part, text); return movedEntries(GREEN_ROWS, reach(readOpsRegistry(join(policies, 'ops-values.yaml')).keys)).join(); });
    assert.deepEqual(seen, ['', 'stock_low', 'stock_low'], 'the comparison must tell an added row from a changed one');
    ctx.recorder.event('post-62173-proof', {
      launchEntry: 'bin/elanous.mjs mission launch-env --json',
      ledgerBodyWallMin: 120,
      environmentBodyWallMin: ENV_LIMITS.body_wall_min,
      receivedBodyWallMin: received.body_wall_min,
      greenCommandRows: Object.keys(greenRows).length,
    });
    return { ok: true };
  },
}];
