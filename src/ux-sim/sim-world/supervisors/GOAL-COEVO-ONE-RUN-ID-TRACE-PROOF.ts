import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerRecipeCommands } from '../../../cli/recipe-cli.js';
import { handleOutputCardActionPost, OUTPUT_CARD_ACTION_PATH } from '../../../nexus/api/output-card-handler.js';
import { OUTPUT_CARD_KIND } from '../../../rtcu/output-card-types.js';
import { simWorldScenarios as rehearsal } from '../desktop/coevo-demo-chain.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-COEVO-ONE-RUN-ID-TRACE-PROOF';

async function trace(root: string, run: string) {
  const cli = new Command().exitOverride();
  const lines: string[] = [];
  registerRecipeCommands(cli, { root, write: text => lines.push(text) });
  await cli.parseAsync(['recipe', 'trace', run], { from: 'user' });
  assert.equal(lines.length, 1);
  return lines[0]!;
}

async function submit(root: string, run: string, node: string, event: object) {
  const card = { kind: OUTPUT_CARD_KIND, status: 'done', title: 'Private title', app: 'Settings',
    ref: { graph: 'screen', run, node }, replay: { href: 'private' }, irreversible: [] };
  const response = await handleOutputCardActionPost(new Request(new URL(OUTPUT_CARD_ACTION_PATH, 'https://example.invalid'),
    { method: 'POST', body: JSON.stringify({ card, event }) }), root);
  assert.equal(response.status, 200);
}

const scenes: readonly SimWorldScenario[] = [
  {
    id, title: 'Trace a complete rehearsal through the recipe CLI',
    async run(ctx) {
      const result = await rehearsal[0]!.run(ctx);
      if (!result.ok) return result;
      const run = `demo-${ctx.engine}-${ctx.seed}`;
      const view = await trace(ctx.universeRoot, run);
      assert.deepEqual(view.split('\n').map(line => line.split(' · ')[0]), [
        `Run ${run}`, '1. card', '2. recipe', '3. weave', '4. video',
        '5. edge-repair', '6. motion-mask', '7. layer-badge',
      ]);
      assert.ok(view.includes(`${run}-play · done`));
      assert.match(view, /0 model calls/);
      assert.match(view, /shot list · scenes: 1/);
      assert.match(view, /Capture blocked/);
      ctx.recorder.event('trace.replay', { run });
      return { ok: true };
    },
  },
  {
    id: id + '-INTERLEAVED', title: 'Interleaved cards keep exact run boundaries and private corrections',
    async run({ universeRoot: root, recorder }) {
      const run = 'run_%';
      await submit(root, run, 'first', { door: 'video', runId: run });
      await submit(root, 'run_2', 'other', { door: 'recipe', runId: 'run_2' });
      await submit(root, run, 'second', { correction: 'Private correction' });
      assert.equal(await trace(root, run), [
        'Run run_%', '1. video · screen/first · draft', '2. promotion · screen/first · video',
        '3. repair · screen/second · correction',
      ].join('\n'));
      recorder.event('trace.isolated', { run });
      return { ok: true };
    },
  },
  {
    id: id + '-MISSING', title: 'A missing run never creates a ledger or falls back to the latest card',
    async run({ universeRoot: root, recorder }) {
      const empty = 'Run missing\nNo recorded steps. Check the run ID and instance.';
      assert.equal(await trace(root, 'missing'), empty);
      assert.equal(existsSync(join(root, 'recipe-ledger.sqlite')), false);
      await submit(root, 'latest', 'other', { correction: 'Private correction' });
      assert.equal(await trace(root, 'missing'), empty);
      recorder.event('trace.missing', { run: 'missing' });
      return { ok: true };
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(scene => ({
  ...scene,
  async run(ctx) {
    try {
      return await scene.run(ctx);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      return simWorldFailure(error.message, scene.title);
    }
  },
}));
