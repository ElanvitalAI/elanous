import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerPlaybookCommands } from '../../../cli/playbook-cli.js';
import { PlaybookRunner } from '../../../kit/test-playbooks/index.js';
import { createAppDriver } from '../../../kit/test-playbooks/drivers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as previous } from './playbook-keys-previous.js';

const recipe = (keys: string) => `schema: recipe@1
kind: test
id: shortcut
title: { en: Shortcut, ko: 단축키 }
why: open box
area: chat
machines: [mac, windows]
steps:
  - id: open
    do: press
    keys: ${keys}
    expect: { text: { mac: Command, windows: Control } }
    within_s: 0
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-KEYS-FOR-EACH-SYSTEM', title: 'One shortcut on both systems',
  async run(ctx) {
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    const root = join(ctx.universeRoot, 'shortcut');
    const books = join(root, 'graphs/test-playbooks'); mkdirSync(books, { recursive: true });
    const file = join(books, 'shortcut.yaml');
    let system = 'mac'; let text = ''; const events: Array<Record<string, unknown>> = [];
    const server = Bun.serve({ port: 0,
      fetch(request, server) {
        const path = new URL(request.url).pathname;
        if (path === '/json/list') return Response.json([{ type: 'page', url: 'http://stand-in.test/', webSocketDebuggerUrl: `ws://127.0.0.1:${server.port}/page` }]);
        if (path === '/page' && server.upgrade(request)) return undefined;
        return new Response('missing', { status: 404 });
      },
      websocket: { message(ws, raw) {
        const input = JSON.parse(String(raw));
        if (input.method === 'Input.dispatchKeyEvent') {
          events.push(input.params);
          if (input.params.type === 'keyDown' && ((input.params.key === 'K' && input.params.modifiers === (system === 'mac' ? 4 : 2)) || input.params.key === 'Enter')) text = system === 'mac' ? 'Command' : 'Control';
        }
        const value = input.method === 'Runtime.evaluate' ? { text } : null;
        ws.send(JSON.stringify({ id: input.id, result: { result: { type: typeof value, value } } }));
      } },
    });
    const app = createAppDriver({ port: server.port! });
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1', drivers: { mac: app, windows: app },
      acquireMachine: ({ kind }) => ({ row: { id: kind!, kind: kind!, processor: 'arm64', entry: { ssh: 'sim' }, purposes: ['chat'], snapshot: 'clean', owner: 'SIM' }, reason: 'synthetic', lease: {} }), releaseMachine() {} });
    async function entry(args: string[]) {
      const command = new Command(); registerPlaybookCommands(command, { root, runner });
      const output: string[] = []; const old = console.log; const exit = process.exitCode;
      try { console.log = (...values: unknown[]) => output.push(values.map(String).join(' ')); await command.parseAsync(['playbook', ...args, '--json'], { from: 'user' }); return JSON.parse(output[0]!); }
      finally { console.log = old; process.exitCode = exit; }
    }
    try {
      writeFileSync(file, recipe('Cmd+K'));
      const bad = await entry(['check', file]);
      assert.equal(bad.ok, false, `expected Cmd refusal, observed ${JSON.stringify(bad)}`);
      assert.ok(bad.files[0].issues.some((i: { line: number; message: string }) => i.line === 11 && i.message.includes('Mod')), `expected line 11 and Mod, observed ${JSON.stringify(bad)}`);
      writeFileSync(file, recipe('{ mac: "Cmd+K" }'));
      const incomplete = await entry(['check', file]);
      assert.equal(incomplete.ok, false, `expected incomplete pair refusal, observed ${JSON.stringify(incomplete)}`);
      for (const keys of ['Mod+K', '{ mac: "Cmd+K", windows: "Ctrl+K" }', 'Enter']) {
        writeFileSync(file, recipe(keys));
        const checked = await entry(['check', file]);
        assert.equal(checked.ok, true, `expected accepted ${keys}, observed ${JSON.stringify(checked)}`);
        for (system of ['mac', 'windows']) {
          text = ''; events.length = 0;
          const run = await entry(['run', 'shortcut', '--kind', system, '--commit', 'abcdef1']);
          const steps = readFileSync(join(runner.runsRoot, run.id, 'steps.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
          const expected = keys === 'Enter' ? 'Enter' : system === 'mac' ? 'Cmd+K' : 'Ctrl+K';
          assert.equal(run.state, 'ok', `expected box on ${system}, observed ${JSON.stringify(run)} ${JSON.stringify(steps)}`);
          assert.equal(steps[0].keys, expected, `expected recorded ${expected}, observed ${JSON.stringify(steps)}`);
          assert.ok(events.some(e => e.key === (keys === 'Enter' ? 'Enter' : 'K') && e.type === 'keyDown' && e.modifiers === (keys === 'Enter' ? 0 : system === 'mac' ? 4 : 2)), `expected ${expected} dispatch, observed ${JSON.stringify(events)}`);
        }
      }
      ctx.recorder.event('desktop.shortcut', { systems: ['mac', 'windows'], checked: ['Mod', 'pair', 'Enter', 'incomplete', 'Cmd'] });
      return { ok: true };
    } catch (error) { return simWorldFailure(`expected shortcut contract; observed ${error instanceof Error ? error.stack : String(error)}`); }
    finally { server.stop(true); }
  },
}];
