import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerPlaybookCommands } from '../../../cli/playbook-cli.js';
import { PlaybookRunner, type PlaybookDriver } from '../../../kit/test-playbooks/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-ONE-RUN-BOTH-SYSTEMS', title: 'One recipe, one comparison on Windows and Mac',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pair');
    const recipes = join(root, 'graphs/test-playbooks'); mkdirSync(recipes, { recursive: true });
    writeFileSync(join(recipes, 'chat-first-answer.yaml'), `schema: recipe@1
kind: test
id: chat-first-answer
title: { en: Chat, ko: 대화 }
why: Test both
area: chat
machines: [mac, windows]
steps:
  - { id: open, do: app.open, expect: { contains: right }, within_s: 0 }
  - { id: ask, do: look, expect: { contains: right }, within_s: 0 }
  - { id: send, do: look, expect: { contains: right }, within_s: 0 }
`);
    let mode: 'same' | 'wrong' | 'missing' | 'busy' = 'same';
    let held = new Set<string>(); let running = new Set<string>(); let overlap = false;
    let starts = 0; let resolveGate: (() => void) | undefined;
    let gate = new Promise<void>(resolve => { resolveGate = resolve; });
    const commits: string[] = [];
    const driver: PlaybookDriver = { name: 'world', actions: ['app.open', 'look'],
      async open() {}, async look(step, context) { return { text: mode === 'wrong' && context.machine.kind === 'windows' && step.id === 'send' ? 'wrong' : 'right' }; },
    };
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), drivers: { app: driver }, runLimitMs: 10000,
      acquireMachine({ kind }) { if (mode === 'busy' && kind === 'windows') return null; if (held.has(kind)) return null; held.add(kind); return { row: { id: kind, kind, processor: 'arm64', entry: { ssh: 'sim' }, purposes: ['chat'], snapshot: 'clean', owner: 'SIM' }, reason: 'world', lease: {} }; },
      releaseMachine(id) { held.delete(id); },
      async startApp({ machine, commit }) {
        starts++; commits.push(commit); running.add(machine.kind); overlap ||= running.size === 2;
        if (running.size === 2) resolveGate!();
        await gate;
        if (mode === 'missing' && machine.kind === 'windows') { running.delete(machine.kind); throw Error(`not-measured: app folder missing for ${commit}`); }
        return { commit, stop() { running.delete(machine.kind); } };
      },
    });
    async function entry() {
      const command = new Command(); registerPlaybookCommands(command, { root, runner });
      const lines: string[] = []; const previous = console.log;
      try { console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); }; await command.parseAsync(['playbook', 'run', 'chat-first-answer', '--both', '--commit', 'abcdef123', '--json'], { from: 'user' }); }
      finally { console.log = previous; }
      return JSON.parse(lines[0]!);
    }
    function reset(next: typeof mode) { mode = next; overlap = false; commits.length = 0; gate = new Promise(resolve => { resolveGate = resolve; }); }
    try {
      const same = await entry();
      assert.equal(overlap, true, `expected overlapping starts, observed ${overlap}`);
      assert.deepEqual(commits, ['abcdef123', 'abcdef123'], `expected same commit twice, observed ${JSON.stringify(commits)}`);
      assert.equal(same.verdict, 'same', `expected same, observed ${JSON.stringify(same)}`);
      assert.equal(same.steps.length, 3, `expected 3 steps, observed ${same.steps.length}`);
      for (const step of same.steps) assert.ok(step.windows.seen && step.mac.seen, `expected both observations, observed ${JSON.stringify(step)}`);
      const path = join(root, 'state/test-playbooks/pair-runs', `${same.id}.json`);
      assert.ok(existsSync(path), `expected saved pair, observed missing ${path}`);
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), same, `expected pair record equal output, observed different record`);
      reset('wrong'); const different = await entry();
      assert.equal(different.verdict, 'different', `expected different, observed ${JSON.stringify(different)}`);
      assert.match(different.reason, /send.*Windows/, `expected send and Windows, observed ${different.reason}`);
      assert.equal(different.steps[2].windows.state, 'wrong', `expected wrong Windows third step, observed ${JSON.stringify(different.steps[2])}`);
      reset('missing'); const missing = await entry();
      assert.equal(missing.verdict, 'not comparable', `expected not comparable for missing app, observed ${JSON.stringify(missing)}`);
      assert.match(missing.reason, /missing/, `expected missing app reason, observed ${missing.reason}`);
      assert.equal(missing.steps[0].windows.state, 'not-measured', `expected unmeasured Windows, observed ${JSON.stringify(missing.steps[0])}`);
      reset('busy'); const before = starts;
      await assert.rejects(entry(), /no free windows/, 'expected missing Windows error, observed a started pair or another error');
      assert.equal(starts, before, `expected no starts, observed ${starts - before}`);
      assert.equal(held.size, 0, `expected no reservations left, observed ${[...held]}`);
      ctx.recorder.event('desktop.playbook-pair', { same: same.id, different: different.reason, missing: missing.reason });
      ctx.recorder.event('playbook.pair.contract', {
        playbook: 'PLAYBOOK-ONE-RUN-BOTH-SYSTEMS',
        systems: ['mac', 'windows'],
        seed: ctx.seed,
      });
      return { ok: true };
    } catch (error) { return simWorldFailure(`expected pair contract to hold; observed ${error instanceof Error ? error.stack : String(error)}`); }
  },
}];
