import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49713-1',
  title: 'Browser run rejects non-object arguments before dispatch',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'script.ts');
    for (const argument of ['null', '[]', '42', '"text"', 'false']) {
      writeFileSync(path, `await browser.snapshot(${argument}); await browser.state();`);
      const calls: string[] = [];
      let output = '';
      let exit = 0;
      const cli = new Command();
      registerDesktopVerbs(cli, line => { output = line; }, code => { exit = code; }, {
        remote: async (_host, verb) => { calls.push(verb); return { ok: true }; },
      });
      await cli.parseAsync(['run', path, '--host', String(ctx.seed), '--json'], { from: 'user' });
      const result = JSON.parse(output);
      assert.equal(result.ok, false, argument);
      assert.equal(exit, 1);
      assert.equal(result.results[0].result.code, 'bad-request');
      assert.deepEqual(result.results.map((row: { verb: string }) => row.verb), ['snapshot']);
      assert.deepEqual(calls, []);
    }
    return { ok: true };
  },
}];
