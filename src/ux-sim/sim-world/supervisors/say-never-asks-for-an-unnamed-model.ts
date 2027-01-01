import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAY-NEVER-ASKS-FOR-AN-UNNAMED-MODEL',
  title: 'A local server recognizes only the customer model',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'customer');
    mkdirSync(root, { recursive: true });
    const requests: { model: string; messages: string }[] = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
      const body = await req.json() as { model: string; messages: unknown };
      const messages = JSON.stringify(body.messages);
      requests.push({ model: body.model, messages });
      if (body.model !== 'customer-albatross') return new Response('unknown model', { status: 404 });
      const answer = messages.includes('프롬프트 인핸서')
        ? JSON.stringify({ goal: 'Add a checked local value', constraints: [], checklist: ['The local answer survives authoring'] })
        : messages.includes('kebab-case title') ? 'zebra' : 'NONE';
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    } });
    try {
      writeFileSync(join(root, 'config.json'), JSON.stringify({ llm: { provider: 'local', model: 'customer-albatross', baseUrl: `http://127.0.0.1:${server.port}/v1` } }));
      const result = await simCli(['--real-llm', 'harness', 'say', 'Add a checked local value in src/example.ts', '--substrate', 'local', '--force-preflight', '--no-supervise', '--child-llm-provider', 'local'], {
        mode: 'spawn', stateRoot: root, configRoot: root, cwd: root, allowPaths: [['harness', 'say']],
        // source: graphs/policies/simkit.yaml run.scene_kill_ms — finish before the scene watchdog.
        timeoutMs: 120000,
      });
      assert.deepEqual(requests.map((request) => request.model), ['customer-albatross', 'customer-albatross', 'customer-albatross', 'customer-albatross', 'customer-albatross'], 'all five authoring requests name the configured model');
      assert.ok(requests.some(({ messages }) => messages.includes('프롬프트 인핸서')), 'the real authoring enhancer asked');
      assert.ok(requests.some(({ messages }) => messages.includes('kebab-case title')), 'the real title author asked');
      const goalDir = join(root, '.elanous', 'goals');
      const goalFiles = readdirSync(goalDir).filter((file) => file.endsWith('.md'));
      assert.equal(goalFiles.length, 1, 'authoring returned a goal document');
      assert.ok(goalFiles[0]!.includes('zebra'), 'the title answer reached the author');
      assert.ok(readFileSync(join(goalDir, goalFiles[0]!), 'utf8').includes('The local answer survives authoring'), 'the enhancer answer reached the goal');
      assert.equal(result.exitCode, 1, 'preflight refuses the intentionally ungrounded target instead of launching work');
      assert.ok(result.stderr.includes('저작됨'), 'the actual say entrance completed authoring');
      ctx.recorder.event('customer-model', { requests: requests.length, models: requests.map(({ model }) => model), authoring: 'completed', launch: 'refused as ungrounded' });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { server.stop(true); }
  },
}];
