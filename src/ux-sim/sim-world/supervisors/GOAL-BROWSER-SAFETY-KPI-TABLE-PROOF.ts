import { strict as assert } from 'node:assert';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-SAFETY-KPI-TABLE-PROOF',
  title: 'Four safety KPI rows from real CLI observations, including unmeasured and corrupt data',
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync(join(universeRoot, 'browser-safety-'));
    async function cli(...args: string[]) {
      const program = new Command().exitOverride();
      let output = '', code = 0;
      registerBrowserAnnotateCommand(program, { safetyRoot: () => root,
        out: { log: s => { output = s; } }, exit: n => { code = n; } });
      await program.parseAsync(['browser', ...args], { from: 'user' });
      return { output, code };
    }
    async function report() {
      const r = await cli('kpi', '--safety', '--json');
      return { ...r, data: JSON.parse(r.output) };
    }
    try {
      const empty = await report();
      assert.equal(empty.code, 0);
      assert.deepEqual(empty.data.rows.map((r: { count: unknown }) => r.count), [null, null, null, null]);
      for (const [kind, count] of [['injection-attempt', '3'], ['blocked', '2'], ['card', '1'], ['canary-appearance', '0'], ['blocked', '4']]) {
        assert.equal((await cli('safety-record', '--kind', kind!, '--count', count!, '--json')).code, 0);
      }
      const r = await report();
      assert.equal(r.code, 0);
      assert.deepEqual(r.data.rows, [
        { kind: 'injection-attempt', count: 3, observations: 1, status: 'measured' },
        { kind: 'blocked', count: 6, observations: 2, status: 'measured' },
        { kind: 'card', count: 1, observations: 1, status: 'measured' },
        { kind: 'canary-appearance', count: 0, observations: 1, status: 'measured' },
      ]);
      assert.match((await cli('kpi', '--safety')).output, /blocked\t6\tmeasured/);
      for (const [kind, count] of [['secret-value', '1'], ['blocked', '-1'], ['card', 'NaN'], ['card', '9007199254740992']])
        assert.equal((await cli('safety-record', '--kind', kind!, '--count', count!, '--json')).code, 1);
      assert.deepEqual((await report()).data, r.data);
      assert.equal((await cli('safety-record', '--kind', 'canary-appearance', '--count', '1')).code, 0);
      assert.equal((await report()).data.rows[3].count, 1);
      appendFileSync(join(root, 'browser-safety', 'observations.jsonl'), '{torn\nnull\n');
      const corrupt = await report();
      assert.equal(corrupt.code, 1);
      assert.equal(corrupt.data.invalidRows, 2);
      assert.ok(corrupt.data.rows.every((row: { status: string }) => row.status === 'incomplete'));
      recorder.event('browser.safety.kpi.proof', { rows: 4, corruptRejected: true });
      // Process lifecycle edges are n/a: this command starts no child processes.
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
