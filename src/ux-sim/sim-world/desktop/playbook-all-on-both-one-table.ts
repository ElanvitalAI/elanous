import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerPlaybookCommands } from '../../../cli/playbook-cli.js';
import { PlaybookRunner, type PlaybookDriver } from '../../../kit/test-playbooks/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as existingScenarios } from './playbook-all-existing-checks.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-ALL-ON-BOTH-ONE-TABLE', title: 'All checked recipes on both systems in one table',
  async run(ctx) {
    try {
      const existing = await existingScenarios[0]!.run(ctx);
      if (!existing.ok) return existing;
    } catch (error) { return simWorldFailure(`expected existing scene checks to pass; observed ${error instanceof Error ? error.stack : String(error)}`); }
    const root = join(ctx.universeRoot, 'all-both');
    const recipes = join(root, 'graphs/test-playbooks'); mkdirSync(recipes, { recursive: true });
    for (let i = 1; i <= 5; i++) writeFileSync(join(recipes, `recipe-${i}.yaml`), `schema: recipe@1
kind: test
id: recipe-${i}
title: { en: Recipe, ko: Recipe }
why: Test
area: chat
machines: ${i === 2 ? '[mac]' : '[mac, windows]'}
steps:
  - { id: check-${i}, do: look, expect: { contains: right }, within_s: 0 }
`);
    let mode: 'right' | 'wrong' | 'missing' = 'right';
    let active = 0; let maxActive = 0; let windowsRequests = 0;
    const driver: PlaybookDriver = { name: 'world', actions: ['look'], async look(step, context) {
      return { text: mode === 'wrong' && step.id === 'check-4' && context.machine.kind === 'windows' ? 'incorrect' : 'right' };
    } };
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1', drivers: { mac: driver, windows: driver },
      acquireMachine({ kind }) {
        if (kind === 'windows' && ++windowsRequests > 2 && mode === 'missing') return null;
        active++; maxActive = Math.max(maxActive, active);
        return { row: { id: kind, kind, processor: 'arm64', entry: { ssh: 'sim' }, purposes: ['chat'], snapshot: 'clean', owner: 'SIM' }, reason: 'world', lease: {} };
      },
      releaseMachine() { active--; },
    });
    async function entry(json: boolean) {
      const command = new Command(); registerPlaybookCommands(command, { root, runner });
      const lines: string[] = []; const original = console.log;
      try { console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); }; await command.parseAsync(['playbook', 'run', '--all', '--both', ...(json ? ['--json'] : [])], { from: 'user' }); }
      finally { console.log = original; }
      return lines.join('\n');
    }
    try {
      const yesterday = JSON.parse(await entry(true));
      mode = 'wrong'; windowsRequests = 0;
      const today = JSON.parse(await entry(true));
      assert.equal(today.rows.length, 5, `expected five recipes, observed ${JSON.stringify(today.rows)}`);
      assert.deepEqual(today.rows.map((r: { recipe: string }) => r.recipe), ['recipe-1', 'recipe-2', 'recipe-3', 'recipe-4', 'recipe-5'], `expected all five recipes, observed ${JSON.stringify(today.rows)}`);
      assert.equal(today.rows[1].windows.state, 'not-applicable', `expected Mac-only Windows not-applicable, observed ${JSON.stringify(today.rows[1])}`);
      assert.equal(today.rows[3].windows.state, 'wrong', `expected Windows wrong on fourth recipe, observed ${JSON.stringify(today.rows[3])}`);
      assert.equal(today.rows[3].mac.state, 'ok', `expected Mac ok on fourth recipe, observed ${JSON.stringify(today.rows[3])}`);
      assert.equal(today.rows[3].firstDifferentStep, 'check-4', `expected check-4, observed ${JSON.stringify(today.rows[3])}`);
      assert.equal(today.rows[4].verdict, 'ok', `expected fifth recipe after wrong fourth, observed ${JSON.stringify(today.rows[4])}`);
      assert.deepEqual(today.comparison.verdictChanged, [{ recipe: 'recipe-4', before: 'ok', after: 'wrong' }], `expected only fourth verdict changed, observed ${JSON.stringify(today.comparison)}`);
      assert.deepEqual(today.comparison.new, ['recipe-4'], `expected fourth newly wrong, observed ${JSON.stringify(today.comparison)}`);
      assert.equal(today.comparison.previousTable, yesterday.id, `expected yesterday as predecessor, observed ${JSON.stringify(today.comparison)}`);
      const saved = JSON.parse(readFileSync(join(root, 'state/test-playbooks/tables', `${today.id}.json`), 'utf8'));
      assert.deepEqual(saved, today, `expected saved table equal output, observed ${JSON.stringify(saved)}`);
      mode = 'missing'; windowsRequests = 0;
      const missing = JSON.parse(await entry(true));
      assert.equal(missing.rows[3].windows.state, 'not-measured', `expected missing Windows unmeasured, observed ${JSON.stringify(missing.rows[3])}`);
      assert.ok(missing.rows[3].windows.reason, `expected missing machine reason, observed ${JSON.stringify(missing.rows[3])}`);
      assert.equal(missing.rows[3].verdict, 'not-measured', `expected no pass with missing Windows, observed ${JSON.stringify(missing.rows[3])}`);
      assert.equal(missing.rows[3].seconds, null, `expected unmeasured total time, observed ${JSON.stringify(missing.rows[3])}`);
      assert.equal(missing.rows[4].mac.state, 'ok', `expected Mac to continue, observed ${JSON.stringify(missing.rows[4])}`);
      assert.equal(maxActive, 1, `expected at most one active machine run, observed ${maxActive}`);
      mode = 'wrong'; windowsRequests = 0;
      const text = await entry(false);
      assert.match(text, /recipe\tWindows\tMac\tverdict\tseconds\tfirst differing step/, `expected table header, observed ${text}`);
      assert.match(text, /recipe-4\twrong\tok\twrong\t/, `expected fourth wrong table row, observed ${text}`);
      ctx.recorder.event('desktop.playbook-all-both', { table: today.id, seed: ctx.seed });
      return { ok: true };
    } catch (error) { return simWorldFailure(`expected all-both contract to hold; observed ${error instanceof Error ? error.stack : String(error)}`); }
  },
}];
