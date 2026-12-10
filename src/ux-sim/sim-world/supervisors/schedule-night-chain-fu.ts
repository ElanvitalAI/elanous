import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { SimWorldScenario } from '../types.js';

export const scenarioId = 'SUP-SCHEDULE-NIGHT-CHAIN-FU-40E082CE';

const repo = resolve(import.meta.dir, '../../../..');
const graph = 'graphs/context/nightly-condense.yaml';
const cron = '30 3 * * *';
const fixture = `${cron} bun bin/elanous.mjs graph run ${graph}\n`;

const scenario: SimWorldScenario = {
  id: scenarioId,
  title: 'Stage a night-chain trigger and leave crontab changes for separate operations approval',
  async run({ universeRoot, recorder }) {
    const seatState = join(universeRoot, 'seat-state');
    const state = join(universeRoot, 'state');
    const tab = join(state, 'crontab');
    mkdirSync(state, { recursive: true });
    writeFileSync(tab, fixture);

    recorder.event('night-chain.migration-requested', { graph, cron, apply: true });
    const result = spawnSync(process.execPath, [
      '-e', `
        import { Command } from 'commander';
        import { registerScheduleCommands } from './src/cli/schedule-cli.ts';
        const program = new Command();
        registerScheduleCommands(program);
        await program.parseAsync(
          ['schedule', 'migrate', '--to-triggers', '--apply', '--json'], { from: 'user' },
        );
      `,
    ], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        HOME: universeRoot,
        ELANOUS_STATE_DIR: state,
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
        ELANOUS_SEAT_STATE: seatState,
        NODE_ENV: 'test',
      },
    });

    const unchanged = readFileSync(tab, 'utf8') === fixture;
    recorder.event('night-chain.crontab-observed', { unchanged });
    if (result.status !== 0 || !unchanged) {
      return { ok: false, diff: JSON.stringify({ status: result.status, error: result.error?.message, stderr: result.stderr, unchanged }) };
    }

    const dir = join(seatState, 'OPS', 'triggers');
    const files = readdirSync(dir).filter(name => name.endsWith('.yaml') && name !== 'recipes.yaml');
    const staged = files.map(name => parseYaml(readFileSync(join(dir, name), 'utf8')) as {
      loop?: { trigger?: { cron?: string } };
      nodes?: { input?: { command?: string } }[];
    });
    const matches = staged.length === 1 && staged[0]?.loop?.trigger?.cron === cron
      && staged[0].nodes?.some(node => node.input?.command === `bun bin/elanous.mjs graph run ${graph}`);
    recorder.event('night-chain.trigger-staged', { count: staged.length, matches });
    return matches ? { ok: true } : { ok: false, diff: JSON.stringify({ staged }) };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
