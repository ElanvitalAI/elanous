import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { grokAuthFilePath } from '../../../grok/credential.js';
import { homeTestInstanceRoot } from '../../../instance/resolve.js';
import { brainReceiptFor, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { liveBrainSupplyPort } from '../../../kit/brain-supply/live.js';
import { liveMixWeights, resetLivePacing, weightedPick } from '../../../kit/resource-facts/llm-mix.js';
import { accountPinFor, capsuleLaunchEnv, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { llmUsageCachePath, writeLlmUsageSnapshot } from '../../../statusline/sources/llm-usage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';

const id = 'GROK-BRAIN-IN-CAPSULE-SUBAGENT';

// Keep CLI globals, credentials, usage cache and provider transports local to one disposable worker.
async function exerciseWorker() {
  const { GrokProvider, OpenAIProvider } = await import('../../../llm.js');
  const { bodyHandler } = await import('../../../graph-runner/body-handler.js');
  const events: string[] = [];
  const home = process.env.HOME;
  if (!home || process.env.NODE_ENV !== 'test' || process.env.ELANOUS_STATE_DIR !== homeTestInstanceRoot(home))
    throw new Error('Expected an isolated capsule worker');
  const workdir = join(home, 'work');
  mkdirSync(workdir);
  process.env.OPENAI_API_KEY = 'fixture-parent';
  globalThis.fetch = Object.assign(async (_url: unknown, init?: RequestInit) => {
    const token = new Headers(init?.headers).get('authorization');
    const grok = token === 'Bearer fixture-child';
    if (!grok && token !== 'Bearer fixture-parent') throw new Error('Unexpected LLM request');
    const body = JSON.parse(String(init?.body));
    const ping = body.tools?.some((t: { function: { name: string } }) => t.function.name === 'supply_ping');
    events.push((ping ? 'ping:' : 'agent:') + (grok ? GrokProvider.name : OpenAIProvider.name));
    const delta = ping ? { tool_calls: [{ index: 0, id, type: 'function', function: { name: 'supply_ping', arguments: '{"ok":true}' } }] }
      : { content: grok ? 'PASS' : 'FAIL' };
    const chunk = { choices: [{ index: 0, delta, finish_reason: ping ? 'tool_calls' : 'stop' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  }, { preconnect: fetch.preconnect });

  const auth = grokAuthFilePath(home);
  mkdirSync(join(home, '.grok'));
  const login = () => writeFileSync(auth, JSON.stringify({ fixture: { key: 'fixture-child' } }));
  login();
  const port = liveBrainSupplyPort();
  const policy = loadFleetConductorPolicy();
  const brain = port.resolve('grok')!;
  const pin = accountPinFor(false, policy.placement.account, provider => ({
    provider, model: brain.model, verdict: 'subscription', account: null, why: 'synthetic subscription',
  }), { order: ['grok'], hostRefusal: () => null });
  if (pin.env?.ELANOUS_LLM_PROVIDER !== 'grok' || pin.env.ELANOUS_LLM_MODEL !== brain.model) throw new Error(pin.why);
  const request = { who: id, what: id, shape: 'code', how_many: 1, brain: pin.env.ELANOUS_LLM_MODEL, tierLadder: [] };
  const contract = loadSupplyContract();
  const result = await brainReceiptFor(request, contract, port, null);
  if (!result.ok) throw new Error(JSON.stringify(result));
  Object.assign(process.env, capsuleLaunchEnv(policy, { ...pin, env: result.receipt.env }, false));
  const { defaultSeams } = await import('../../../self-implement/seams.js');
  const configDir = homeTestInstanceRoot(home);
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ onboarding: { completed: true }, llm: { provider: 'auto' } }));
  process.env.ELANOUS_LLM_MODE = 'real';
  process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'fixture-offline\nGOAL-COMPLETE';
  // The actual dev --implement process loads only a local streaming transport fixture.
  writeFileSync(join(workdir, 'bunfig.toml'), 'preload = ["./transport.ts"]');
  writeFileSync(join(workdir, 'transport.ts'), `
    globalThis.fetch = Object.assign(async (url, init) => {
      if (new Headers(init?.headers).get('authorization') !== 'Bearer fixture-child') throw Error('unexpected request');
      const chunk = { choices: [{ index: 0, delta: { content: 'fixture-online\\nGOAL-COMPLETE' }, finish_reason: 'stop' }] };
      return new Response('data: ' + JSON.stringify(chunk) + '\\n\\ndata: [DONE]\\n\\n', { headers: { 'Content-Type': 'text/event-stream' } });
    }, { preconnect: fetch.preconnect });
  `);
  // Use the real pipe transport so the PTY supervisor cannot start unrelated provider sessions.
  const seams = defaultSeams({ configDir, stateDir: configDir, elanousBinRoot: join(import.meta.dir, '../../../..'),
    ptyAvailable: () => false, implementMaxWaitSec: 20 });
  for (const signedIn of [false, true]) {
    if (signedIn) login();
    else unlinkSync(auth);
    const boot = await seams.implement({ cwd: workdir, feature: id, runId: id });
    const provider = boot.summary.match(/\[session\s+\S+\s+([^/\s]+)\//)?.[1];
    if (!boot.terminalStatus?.reached || boot.terminalStatus.timedOut ||
        !boot.summary.includes(signedIn ? 'fixture-online' : 'fixture-offline'))
      throw new Error(boot.summary);
    events.push('boot:' + provider);
  }

  delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE;
  unlinkSync(join(configDir, 'config.json'));
  // A different parent makes a dropped provider override observable in the child's verdict.
  process.env.ELANOUS_LLM_PROVIDER = OpenAIProvider.name;
  process.env.ELANOUS_LLM_MODEL = OpenAIProvider.defaultModel;
  const weights = liveMixWeights('hand-medium') ?? {};
  const runId = Array.from({ length: 1000 }, (_, i) => id + i)
    .find(seed => weightedPick(weights, Object.keys(weights), seed + ':' + id) === 'grok');
  if (!runId) throw new Error('No Grok draw in the hand mix');
  for (const closed of [false, true]) {
    if (closed) {
      writeLlmUsageSnapshot(llmUsageCachePath(), { ts: Date.now(), accounts: [
        { provider: 'grok', account: id, usedPercent: 100, status: 'ok' },
      ] });
      resetLivePacing();
      const refused = await brainReceiptFor(request, contract, port, null);
      if (refused.ok || !refused.attempts[0]?.reason.includes('curve')) throw new Error(JSON.stringify(refused));
    }
    const reply = await bodyHandler({ graphId: id, runId, nodeId: id, outputs: {},
      input: { body: 'subagent', goal: id, workdir }, nodeInput: { verdict: true, allow_fallback: false } });
    if (!reply.ok) throw new Error(JSON.stringify(reply));
    events.push('verdict:' + reply.outcome);
  }
  return events;
}

if (import.meta.main && process.argv[2] === '--isolated-worker') console.log(JSON.stringify(await exerciseWorker()));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Grok supplies a capsule and a graph subagent only while its usage curve is open',
  async run(ctx) {
    const home = mkdtempSync(join(ctx.universeRoot, 'grok-worker-'));
    try {
      const output = execFileSync(process.execPath, [import.meta.path, '--isolated-worker'], { encoding: 'utf8', env: {
        PATH: process.env.PATH, HOME: home, NODE_ENV: 'test', ELANOUS_STATE_DIR: homeTestInstanceRoot(home), ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(homeTestInstanceRoot(home)),
        ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
        ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
      } });
      const events = JSON.parse(output.trim().split('\n').at(-1)!);
      ctx.recorder.event('grok-brain', { events });
      if (events.join(',') !== 'ping:grok,boot:test-fake-llm,boot:grok,agent:grok,verdict:PASS,agent:openai,verdict:FAIL')
        return simWorldFailure(events.join(','), 'Only a signed-in capsule boots live and only the open draw reaches Grok');
      return { ok: true };
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
