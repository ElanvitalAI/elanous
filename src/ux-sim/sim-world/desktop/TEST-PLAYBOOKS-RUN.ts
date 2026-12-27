import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PlaybookRunner, checkPlaybookSource, type PlaybookDriver, type PlaybookRunnerOptions } from '../../../kit/test-playbooks/index.js';
import { createAppDriver } from '../../../kit/test-playbooks/drivers.js';
import type { SimWorldScenario } from '../types.js';

const recipe = `schema: recipe@1\nkind: test\nid: sim-answer\ntitle: { en: Answer, ko: 답변 }\nwhy: Simulated answer\narea: chat\nmachines: [mac]\ninputs: { expected: { default: answer } }\nsteps:\n  - { id: open, do: app.open, expect: { visible: { mark: answer, text: answer } } }\n  - { id: answer, do: wait, expect: { visible: { mark: answer, text: answer } }, within_s: 1, shot: true }\nalways: [ { do: app.close } ]\n`;
const machine = { id: 'sim-mac', kind: 'mac', processor: 'arm64', entry: { ssh: 'sim' }, purposes: ['chat'], snapshot: 'clean', owner: 'SIM' };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

type StandIn = { url: string; setText: (text: string) => void; close: () => void };

/** Tiny CDP-speaking page. The production app driver talks to this over the same /json/list + WebSocket road. */
function standInPage(port = 0): StandIn {
  const state = { text: 'answer', mark: 'answer' };
  const server = Bun.serve({
    port,
    fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === '/json/list') return Response.json([{ type: 'page', url: 'http://stand-in.test/', webSocketDebuggerUrl: `ws://127.0.0.1:${server.port}/devtools/page/1` }]);
      if (url.pathname === '/devtools/page/1' && server.upgrade(request)) return undefined;
      return new Response('<html><body data-el="answer">' + state.text + '</body></html>', { headers: { 'content-type': 'text/html' } });
    },
    websocket: {
      open() {},
      message(ws, message) {
        const input = JSON.parse(String(message)) as { id: number; method: string; params?: Record<string, unknown> };
        let value: unknown = null;
        if (input.method === 'Runtime.evaluate') {
          const expression = String(input.params?.expression ?? '');
          value = expression.includes('return true') ? true : { text: state.text, visible: { mark: state.mark, text: state.text }, url: 'http://stand-in.test/' };
        } else if (input.method === 'Input.insertText') {
          state.text = String(input.params?.text ?? '');
          value = { ok: true };
        } else if (input.method === 'Page.captureScreenshot') value = { data: png };
        ws.send(JSON.stringify({ id: input.id, result: input.method === 'Page.captureScreenshot' ? value : { result: { type: typeof value, value } } }));
      },
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, setText: text => { state.text = text; }, close: () => server.stop(true) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEST-PLAYBOOKS-RUN', title: 'YAML playbook run, replay, missing driver and operator door',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'playbook-'));
    const standIn = standInPage();
    try {
      const invalid = checkPlaybookSource(`schema: recipe@1\nkind: test\nid: bad\ntitle: { en: Bad, ko: 나쁨 }\nwhy: bad\narea: chat\nmachines: [unknown-vm]\nsteps:\n  - { id: run, do: shell, command: echo hi }\n  - { id: secret, do: wait, secret: vault-id }`);
      assert.equal(invalid.ok, false);
      assert(invalid.issues.every(({ line }) => line > 0));
      const book = join(root, 'graphs/test-playbooks'); mkdirSync(book, { recursive: true }); writeFileSync(join(book, 'sim-answer.yaml'), recipe);
      const app = createAppDriver({ port: Number(new URL(standIn.url).port) });
    let started = 0; let stopped = 0; const appPort = Number(new URL(standIn.url).port);
    const startApp: NonNullable<PlaybookRunnerOptions['startApp']> = () => { started++; return { pid: 7000 + started, debugPort: appPort, stop: () => { stopped++; } }; };
      const acquire: NonNullable<PlaybookRunnerOptions['acquireMachine']> = () => ({ row: machine, reason: 'sim', lease: {} });
      const release: NonNullable<PlaybookRunnerOptions['releaseMachine']> = () => undefined;
      const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), by: 'SIM', drivers: { app }, startApp, commit: 'abcdef1', acquireMachine: acquire, releaseMachine: release });
      const first = await runner.run('sim-answer');
      const firstSteps = readFileSync(join(runner.runsRoot, first.id, 'steps.jsonl'), 'utf8');
      ctx.recorder.event('desktop.test-playbooks-first-run', { state: first.state, runId: first.id, steps: firstSteps });
      assert.equal(first.state, 'ok');
      assert(firstSteps.includes('answer.png'));
      const replay = await runner.run('sim-answer', { replayOf: first.id });
      assert.equal(replay.replay_of, first.id);
      assert.equal(replay.commit, 'abcdef1');
      standIn.setText('wrong');
      const wrong = await runner.run('sim-answer');
      assert.equal(wrong.state, 'wrong');
      standIn.setText('answer');
      const stoppedRun = runner.run('sim-answer');
      const running = runner.listRuns()[0]!;
      runner.stop(running.id);
      const stoppedResult = await stoppedRun;
      assert.equal(stoppedResult.state, 'stopped');
      assert.equal(started, stopped);
      const closed = new PlaybookRunner({ root, stateRoot: join(root, 'state-closed'), by: 'SIM', drivers: { app: createAppDriver({ port: Number(new URL(standIn.url).port) }) }, commit: 'abcdef2', acquireMachine: acquire, releaseMachine: release });
      standIn.close();
      const notMeasured = await closed.run('sim-answer');
      assert.equal(notMeasured.state, 'not-measured');
      assert.notEqual(wrong.state, 'ok'); assert.notEqual(notMeasured.state, 'ok');
      const missing = new PlaybookRunner({ root, stateRoot: join(root, 'state-missing'), by: 'SIM', drivers: { mac: { name: 'mac', actions: [] } as PlaybookDriver }, commit: 'abcdef3', acquireMachine: acquire, releaseMachine: release });
      assert.equal((await missing.run('sim-answer')).state, 'not-measured');
      assert.throws(() => runner.show('..'), /invalid run id/);

      const fake: PlaybookDriver = {
        name: 'stand-in-pages', actions: ['app.open', 'app.close', 'type', 'press', 'menu', 'click', 'wait', 'look', 'shot'],
        async open() {},
        async act(action, step, ctx) {
          if (action === 'app.close') return null;
          if (action === 'menu' || action === 'click') return { visible: { ...(step.expect?.visible as Record<string, unknown> ?? {}), text: 'answer' }, text: 'answer' };
          const visible = (step.expect?.visible && typeof step.expect.visible === 'object') ? { ...(step.expect.visible as Record<string, unknown>), text: step.expect.contains ?? 'answer' } : { text: step.expect?.contains ?? 'answer' };
          return { visible, text: String(visible.text), absent: true };
        },
        async look(step) { const visible = (step.expect?.visible && typeof step.expect.visible === 'object') ? { ...(step.expect.visible as Record<string, unknown>), text: step.expect.contains ?? 'answer' } : { text: step.expect?.contains ?? 'answer' }; return { visible, text: String(visible.text), absent: true }; },
        async shot(step, ctx) { writeFileSync(join(ctx.runDir, 'shots', `${step.id}.png`), Buffer.from(png, 'base64')); return `${step.id}.png`; },
        async close() {},
      };
      const realRunner = new PlaybookRunner({ root: resolve(import.meta.dir, '../../../../'), stateRoot: join(root, 'real-state'), by: 'SIM', drivers: { app: fake }, commit: 'abcdef4', acquireMachine: acquire, releaseMachine: release });
      for (const recipeFile of ['chat-first-answer', 'simple-and-full-view', 'browser-open-and-back', 'terminal-type-korean']) { const result = await realRunner.run(recipeFile); assert.equal(result.state, 'ok', recipeFile); }
      ctx.recorder.event('desktop.test-playbooks-run', { first: first.state, replay: replay.state, wrong: wrong.state, stopped: stoppedResult.state, closed: notMeasured.state, missing: 'not-measured', fourRecipes: 'ok', appProcesses: { started, stopped }, port: appPort });
      return { ok: true };
    } finally { standIn.close(); rmSync(root, { recursive: true, force: true }); }
  },
}];
