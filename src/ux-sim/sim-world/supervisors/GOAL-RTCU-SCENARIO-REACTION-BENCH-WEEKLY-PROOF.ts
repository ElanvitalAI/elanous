import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBenchCommands } from '../../../cli/bench-cli.js';
import { createRecipeStore, type ReactionRow } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-SCENARIO-REACTION-BENCH-WEEKLY-PROOF',
  title: 'Weekly reaction CLI selects only dated samples in the requested UTC week',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'weekly-recipes');
    const store = createRecipeStore(dir, undefined);
    const sample: ReactionRow = { scenario: 'synthetic task', key: 'sample', attempt: 1,
      path: 'model', modelCalls: 1, ms: 40, revision: 1, outcome: 'done' };
    for (const recordedAt of ['2026-12-20T23:59:59.999Z', '2026-12-21T00:00:00.000Z',
      '2026-12-27T23:59:59.999Z', '2026-12-28T00:00:00.000Z']) {
      store.appendReaction({ ...sample, recordedAt });
    }
    store.appendReaction(sample);
    assert(Number.isFinite(Date.parse(store.reactions().at(-1)!.recordedAt!)), 'new samples are dated');
    // Remove the wall-clock-dependent sample from the reporting fixture.
    const ledger = join(dir, 'reaction.jsonl');
    writeFileSync(ledger, store.reactions().slice(0, 4).map(row => JSON.stringify(row)).join('\n') + '\n');
    appendFileSync(ledger, JSON.stringify(sample) + '\n');
    const before = readFileSync(ledger, 'utf8');
    const invoke = async (week: string, json = false) => {
      const output: string[] = [];
      const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
      registerBenchCommands(program, { write: line => output.push(line) });
      await program.parseAsync(['bench', 'reaction-weekly', '--dir', dir, '--week', week,
        ...(json ? ['--json'] : [])], { from: 'user' });
      return output.join('\n');
    };
    const report = JSON.parse(await invoke('2026-12-21', true));
    assert.deepEqual(report.rows.map((row: ReactionRow) => row.recordedAt),
      ['2026-12-21T00:00:00.000Z', '2026-12-27T23:59:59.999Z']);
    assert.equal(report.undated, 1);
    const table = await invoke('2026-12-21');
    assert(table.includes('Samples: 2; excluded undated rows: 1'));
    assert(table.includes('| Scenario | Round | Path |'));
    assert(table.includes('unmeasured'));
    assert((await invoke('2027-01-04')).includes('No dated reaction samples'));
    await assert.rejects(invoke('2026-12-22'), /UTC Monday/);
    await assert.rejects(invoke('2026-02-30'), /UTC Monday/);
    assert.equal(readFileSync(ledger, 'utf8'), before, 'reporting is read-only');
    appendFileSync(ledger, '{broken-json\n');
    await assert.rejects(invoke('2026-12-21'), /Cannot read weekly reaction benchmark/);
    ctx.recorder.event('rtcu.reaction.weekly', { samples: report.rows.length, undated: report.undated });
    return { ok: true };
  },
}];
