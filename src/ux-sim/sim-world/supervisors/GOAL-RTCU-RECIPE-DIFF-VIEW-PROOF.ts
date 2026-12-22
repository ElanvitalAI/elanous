import { strict as assert } from 'node:assert';
import { createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import type { SimWorldScenario } from '../types.js';
import site from './fake-issuance.yaml';

const cases = [
  ['GOAL-RTCU-RECIPE-DIFF-VIEW-PROOF', 'latest'],
  ['RTCU-RECIPE-DIFF-VIEW-INITIAL', 'initial'],
  ['RTCU-RECIPE-DIFF-VIEW-MISSING', 'missing'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, mode]) => ({
  id, title: `Read a saved recipe diff through the CLI: ${mode}`,
  async run({ universeRoot, recorder, seed }) {
    const root = mkdtempSync(join(universeRoot, 'recipe-diff-'));
    const signingKey = `synthetic-recipe-${seed}`;
    const dir = join(root, 'recipes', 'web'), path = join(dir, 'portal.json');
    const initial = {
      schema: 'recipe@1', kind: 'web', name: 'portal', source: 'person',
      origin: new URL((site as { steps: { url: string }[] }).steps[0]!.url).origin,
      revision: 1, steps: [{ verb: 'type', target: 'name' }, { verb: 'click', target: 'preview' }],
    };
    const revised = { ...initial, revision: 2, steps: [initial.steps[0], { verb: 'click', target: 'next' }] };
    const latest = { ...initial, revision: 3, steps: [initial.steps[0], { verb: 'click', target: 'finish' }] };
    // Signed persisted snapshots are synthetic inputs; expected screen text below is independent.
    const raw = JSON.stringify([initial, revised, latest].map(body => ({ body,
      sig: createHmac('sha256', signingKey).update('web-recipe/v1\0' + JSON.stringify(body)).digest('hex'),
    })));
    const cli = async (...args: string[]) => {
      let output = '', status = 0;
      const program = new Command();
      registerBrowserAnnotateCommand(program, { demo: { root, signingKey },
        out: { log: line => { output = line; } }, exit: code => { status = code; } });
      await program.parseAsync(['browser', 'demo', 'diff', 'portal', ...args], { from: 'user' });
      return { output, status };
    };
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, raw);
      if (mode === 'latest') {
        assert.deepEqual(await cli(), { status: 0, output: 'Recipe portal: r2 -> r3\nStep 2\n- click next\n+ click finish' });
        assert.deepEqual(await cli('--revision', '2'), { status: 0, output: 'Recipe portal: r1 -> r2\nStep 2\n- click preview\n+ click next' });
        const json = await cli('--json', '--revision', '2');
        assert.equal(json.status, 0);
        assert.deepEqual(JSON.parse(json.output).changes, [{ step: 2,
          before: { verb: 'click', target: 'preview' }, after: { verb: 'click', target: 'next' } }]);
      } else if (mode === 'initial') {
        assert.deepEqual(await cli('--revision', '1'), { status: 0,
          output: 'Recipe portal: r1 (initial revision)\nStep 1\n+ type name\nStep 2\n+ click preview' });
        writeFileSync(path, '[]');
        const empty = await cli();
        assert.equal(empty.status, 1);
        assert.match(empty.output, /existing recipe/);
        writeFileSync(path, raw);
      } else {
        for (const revision of ['0', '-1', '1.5', '999', 'NaN']) {
          assert.deepEqual(await cli('--revision', revision), { status: 1,
            output: 'Revision unavailable. Choose a saved revision.' });
        }
        // Recovery uses a valid revision after refusal, without a browser session.
        assert.equal((await cli('--revision', '2')).status, 0);
      }
      assert.equal(readFileSync(path, 'utf8'), raw);
      recorder.event('recipe.diff-view', { mode, readOnly: true });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}));
