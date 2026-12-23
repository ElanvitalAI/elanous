// RTCU-SCENARIO-REACTION-BENCH-WEEKLY — one weekly reaction benchmark table from the registered CLI.
// Product behaviour already lives on main (`elanous bench reaction-weekly`). This scene drives that path.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBenchCommands } from '../../../cli/bench-cli.js';
import { createRecipeStore, type ReactionRow } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const WEEK = '2026-12-21';
const IN_WEEK = ['2026-12-21T00:00:00.000Z', '2026-12-27T23:59:59.999Z'];
const OUTSIDE = ['2026-12-20T23:59:59.999Z', '2026-12-28T00:00:00.000Z'];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-SCENARIO-REACTION-BENCH-WEEKLY',
    title: 'Weekly reaction benchmark CLI prints one UTC week table',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'weekly-recipes');
      const store = createRecipeStore(dir, undefined);
      const sample: ReactionRow = {
        scenario: 'synthetic task', key: 'sample', attempt: 1,
        path: 'model', modelCalls: 1, ms: 40, revision: 1, outcome: 'done',
      };
      for (const recordedAt of [...OUTSIDE, ...IN_WEEK]) store.appendReaction({ ...sample, recordedAt });
      const ledger = join(dir, 'reaction.jsonl');
      const before = readFileSync(ledger, 'utf8');
      const invoke = async (week: string) => {
        const output: string[] = [];
        const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
        registerBenchCommands(program, { write: line => output.push(line) });
        await program.parseAsync(['bench', 'reaction-weekly', '--dir', dir, '--week', week], { from: 'user' });
        return output.join('\n');
      };
      try {
        const table = await invoke(WEEK);
        const tables = table.split('Reaction benchmark').length - 1;
        const dataRows = table.split('\n').filter(line => line.startsWith('| synthetic task |'));
        assert.equal(tables, 1, 'exactly one weekly table');
        assert.equal(dataRows.length, 2, 'only the two in-week samples');
        assert(table.includes('Weekly reaction benchmark: 2026-12-21T00:00:00.000Z <= recordedAt < 2026-12-28T00:00:00.000Z'));
        assert(table.includes('Samples: 2; excluded undated rows: 0'));
        assert(table.includes('| Scenario | Round | Path |'));
        assert((await invoke('2027-01-04')).includes('No dated reaction samples in this week.'));
        assert.equal(readFileSync(ledger, 'utf8'), before, 'reporting is read-only');
        ctx.recorder.event('rtcu.reaction.weekly', { tables, samples: dataRows.length });
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(message, 'weekly table');
      }
    },
  },
];
