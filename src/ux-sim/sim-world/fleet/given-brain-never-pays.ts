// SUBSCRIPTION-BODY-NEVER-PAYS-ANY-DOOR. The real doors of a fleet body, synthetic hosts and brains.
// S: 12-23 23:49 two bodies on HQ's relay were told of a paid spare they may not use. While the relay was being replaced they went to it at once
//    and died. Q: does every door write «0», so no body starts to pay by itself, and does a body without a spare wait for the relay?
// Observation: `doors` names each door and what it wrote. Decision: the launcher's «0» (paid-provider.ts). Recovery: the body waits, and after
// that its end is «brain-relay-away», which places the goal again without counting an attempt.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { relayMissionWorkerEnv } from '../../../agent-mission/hq-relay-mission.js';
import { missionChildEnv } from '../../../agent-mission/mission-out.js';
import type { Assignment } from '../../../kit/compute-grant/spot-run.js';
import { runSteps } from '../../../kit/compute-grant/spot-run.js';
import { relayPin } from '../../../kit/fleet-conductor/account-pin.js';
import { environmentMatch } from '../../../kit/fleet-conductor/body-environment.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { neverPaysWord, paidFallbackAllowed } from '../../../kit/resource-facts/paid-provider.js';
import { inheritedRelayPin } from '../../../llm/brain-relay/body-door.js';
import { makeHqRelayProvider, _resetRelayClientForTest } from '../../../llm/brain-relay/client.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { childAbortReason } from '../../../self-implement/implement-budget.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { rideBrain } from '../../../worker/fleet-capsule-brain.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NAME = 'ELANOUS_PAID_FALLBACK', URL_ = 'http://relay.test:7841';
const pickPaid = () => ({ verdict: 'credits', provider: 'openrouter', model: 'fixture/paid', why: 'credits available' });
type Env = Record<string, string | undefined>;

/** What a child harness body gets when its driver starts it with this receipt. */
async function harnessEnv(repo: string, brainEnv: Env | undefined): Promise<Env> {
  let seen: Env = {};
  const driver = createChildHarnessFleetDriver({
    git: (_cwd, args) => args[0] === 'rev-parse' ? `${'a'.repeat(40)}\n` : '',
    start: (_argv, _cwd, env) => {
      seen = { ...env };
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
      setTimeout(() => child.emit('close', 1), 1);
      return child as unknown as ChildProcess;
    }, rssBytes: () => null,
  }, { salvagePushPolicy: null, afterDone: null });
  const fleet = loadWorkerFleetPolicy();
  await driver.spawn({ goal: 'fix it', owner: 'test', params: { repo, ...(brainEnv ? { brainEnv, brainReceipt: 'brain-x' } : {}) } }, fleet.drivers['child-harness']!, () => {}, fleet);
  return seen;
}

/** The relay is being replaced and comes back after `backMs`; the clock moves only while the body waits. */
async function turnAcrossSwap(backMs: number, spare: boolean, turns = 1) {
  let now = 0, asked = 0; const paid: string[] = [];
  const brain = { name: 'openrouter', defaultModel: 'fixture/paid', available: () => true, async *chat() { paid.push('chat'); yield 'paid'; } };
  _resetRelayClientForTest();
  const relay = makeHqRelayProvider('agy', { url: () => URL_, token: () => 'synthetic', capsuleBase: () => 'sim', mayPay: () => false, now: () => now,
    sleep: async (ms: number) => { now += ms; }, fallback: async () => spare ? { provider: brain, model: 'fixture/paid' } : null, log: () => {},
    fetch: (async () => { asked++;
      return now < backMs ? Response.json({ error: { code: 'draining', status: 503, retryable: false } }, { status: 503 })
        : new Response([{ admitted: { backend: 'agy', ref: 'agy:x', waitedMs: 0 } }, { event: { type: 'text', delta: 'relayed' } }, { done: {} }].map(f => JSON.stringify(f)).join('\n'),
          { headers: { 'content-type': 'application/x-ndjson' } }); }) as unknown as typeof fetch } as never);
  let text = '', error = '';
  for (let n = 0; n < turns; n++) try { for await (const e of relay.streamChat!([{ role: 'user', content: 'go' }], {})) if (e.type === 'text') text += e.delta; }
  catch (e) { error = String((e as Error).message); }
  _resetRelayClientForTest();
  return { text, error, waitedS: now / 1000, asked, paid: paid.length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBSCRIPTION-BODY-NEVER-PAYS-ANY-DOOR', title: 'Every door of a fleet body says «never pay by itself», and a body without a spare waits for the relay',
  async run(ctx) {
    const held = process.env[NAME];
    try {
      mkdirSync(ctx.universeRoot, { recursive: true });
      const relayPolicy = loadRelayPolicy(resolve(import.meta.dir, '../../../../graphs/policies/llm/mix.yaml')).policy;
      const pin = relayPin(loadFleetConductorPolicy().placement.account.preemptible, pickPaid, { url: URL_, backend: 'agy', why: 'serving' });
      // the receipt a batch writes for its children: the launcher's pin, taken over whole
      process.env.ELANOUS_BRAIN_RELAY_TOKEN ??= 'synthetic';
      const receipt = inheritedRelayPin(pin.env!, relayPolicy, ['spot-capsule', 'fleet-capsule'], true);
      assert.ok(receipt.env, receipt.why);
      const doors: Record<string, string | undefined> = {};
      doors['spot batch'] = pin.env![NAME];
      doors['child harness with a receipt'] = (await harnessEnv(ctx.universeRoot, receipt.env))[NAME];
      const subagent: Record<string, string> = {}; rideBrain(subagent, { ELANOUS_LLM_MODEL: 'fixture/any' });
      doors['subagent'] = subagent[NAME];
      process.env[NAME] = '0';
      doors['child harness of a body that was told'] = (await harnessEnv(ctx.universeRoot, undefined))[NAME];
      doors['mission child'] = missionChildEnv(ctx.universeRoot, 'mission-sim', process.env)[NAME];
      delete process.env[NAME];
      doors['mission over the relay'] = relayMissionWorkerEnv({ PATH: '/bin', HOME: '/h', ELANOUS_LLM_MODEL: 'hq:agy' })[NAME];
      doors['mission command'] = /ELANOUS_PAID_FALLBACK=(\S+) $/.exec(neverPaysWord('agy'))?.[1];
      const out = await runSteps({ id: 'sim', kind: 'heal-recipe', head: 'x', steps: [{ argv: [process.execPath, '-e', `console.log(process.env.${NAME} ?? '')`] }] } as unknown as Assignment,
        new AbortController().signal, (async () => new Response('')) as never, undefined, { scratch: () => mkdtempSync(join(ctx.universeRoot, 'job-')), tokenPath: () => join(ctx.universeRoot, 'none') });
      doors['pulled spot job'] = String((out.steps[0] as { stdout: string }).stdout).trim();
      ctx.recorder.event('never-pays.doors', doors);
      assert.deepEqual(Object.entries(doors).filter(([, v]) => v !== '0').map(([k]) => k), []);
      process.env[NAME] = '0'; assert.equal(paidFallbackAllowed(), false); delete process.env[NAME];
      // E1 a goal somebody gave a paid brain is not marked: it was chosen, and runs on it
      assert.equal(neverPaysWord('openrouter'), '');
      // C2 the spare that costs credits is not on the body, so the body has nothing to run to
      assert.equal(pin.env!.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL, undefined);
      // C3 the swap of 12-23 took minutes: the body with no spare waits it out. E2 one of an older launcher, told of a paid spare it may not use, waits as well
      const waits = await turnAcrossSwap(400_000, false), knows = await turnAcrossSwap(400_000, true);
      // C4 a relay that never comes back: the wait ends, and the end is the machine's, not the goal's
      const never = await turnAcrossSwap(Infinity, false, 3);
      ctx.recorder.event('never-pays.swap', { waits, knows, never });
      assert.deepEqual([waits.text, waits.paid], ['relayed', 0]);
      assert.deepEqual([knows.text, knows.paid], ['relayed', 0]);
      assert.ok(never.error && never.waitedS >= relayPolicy.bodyFullWaitSec, JSON.stringify(never));
      assert.ok(never.waitedS < 1.1 * relayPolicy.bodyFullWaitSec, 'three turns waited more than once');
      const why = childAbortReason(`turn failed: ${never.error}`, { timedOut: false, changed: false });
      assert.equal(why, 'brain-relay-away');
      assert.ok(environmentMatch(`implement-abort=${why}`, loadFleetConductorPolicy().environment));
      // E3 work was left behind: the ordinary end, and the work is kept
      assert.notEqual(childAbortReason(`turn failed: ${never.error}`, { timedOut: false, changed: true }), 'brain-relay-away');
      return { ok: true };
    } catch (e) { const said = (e instanceof Error ? e.stack ?? e.message : String(e)).replace(/\s*\n\s*/g, ' '); return simWorldFailure(said, said); }
    finally { if (held === undefined) delete process.env[NAME]; else process.env[NAME] = held; }
  },
}];
