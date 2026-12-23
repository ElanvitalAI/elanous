// Exercise the fleet batch command; the usage snapshot and external ping/body are synthetic.
import { deepEqual, equal, ok } from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { fleetBrainRequest } from '../../../kit/brain-supply/fleet.js';
import { brainReceiptFor, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { resolveBrain, seedBrainEnv } from '../../../kit/brain-supply/live.js';
import { effectiveMix, loadMix, usageCurveFactor } from '../../../kit/resource-facts/llm-mix.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BRAIN-TIER-BY-DIFFICULTY',
  title: 'Fleet difficulty selects the subscription brain tier',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const tree = join(import.meta.dir, '../../../..');
      const goals = join(root, 'goals.json'), snapshot = join(root, 'usage.json');
      const trace = join(root, 'trace.jsonl'), preload = join(root, 'devices.ts');
      const proof = { kind: 'sim', ref: 'fleet/FLEET-BRAIN-TIER-BY-DIFFICULTY', status: 'exists' };
      const contract = { contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' },
        core: [{ id: 'C1', claim: 'A brain is selected', security4: 'none', proof }],
        edges: [{ id: 'E1', case: 'Usage is high', expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: 'Fleet batch selects a brain', proof }] };
      writeFileSync(goals, JSON.stringify([{ id: 'hard', goal: 'Fix the gate', priority: 'P0', contract }]));
      writeFileSync(preload, `
        import { appendFileSync } from 'node:fs';
        import { spyOn } from 'bun:test';
        import * as usage from ${JSON.stringify(join(tree, 'src/statusline/sources/llm-usage.ts'))};
        import * as accounts from ${JSON.stringify(join(tree, 'src/oauth/codex-account-store.ts'))};
        import * as batch from ${JSON.stringify(join(tree, 'src/worker/fleet-batch.ts'))};
        import * as hq from ${JSON.stringify(join(tree, 'src/worker/fleet-hq.ts'))};
        import * as live from ${JSON.stringify(join(tree, 'src/kit/brain-supply/live.ts'))};
        import * as supply from ${JSON.stringify(join(tree, 'src/kit/brain-supply/index.ts'))};
        const record = (event, value) => appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ event, value }) + '\\n');
        spyOn(accounts, 'listCodexAccountsInStore').mockReturnValue([{ name: 'sim', storeKey: 'sim' }]);
        spyOn(usage, 'llmUsageCachePath').mockReturnValue(${JSON.stringify(snapshot)});
        spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: null, remote: () => false });
        spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'sim', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 49152 });
        const port = live.liveBrainSupplyPort;
        spyOn(live, 'liveBrainSupplyPort').mockImplementation(() => ({ ...port(), ping: async brain => {
          record('ping', brain.name); return { ok: true, toolCalls: 1 };
        } }));
        const issue = supply.brainReceiptFor;
        spyOn(supply, 'brainReceiptFor').mockImplementation(async (...args) => {
          record('request', args[0]); const result = await issue(...args); record('result', result); return result;
        });
        const run = batch.runFleetBatch;
        spyOn(batch, 'runFleetBatch').mockImplementation(input => run({ ...input, hqHost: null, hqIdentity: 'other', byHost: undefined,
          fleet: { spawn: async () => ({ ok: false, refused: 'synthetic body', selection: null }),
            collect: async () => ({ refused: 'synthetic body' }), stop: async () => ({ ok: false, refused: 'synthetic body' }) } }));
      `);
      const turn = async (usedPercent: number) => {
        writeFileSync(snapshot, JSON.stringify({ ts: Date.now(), accounts: [
          { provider: 'codex', account: 'sim', usedPercent, status: 'ok', resetsIn: '3d' },
          { provider: 'grok', account: 'sim', usedPercent: 0, status: 'ok', resetsIn: '3d' },
        ] }));
        writeFileSync(trace, '');
        const cli = await simCli(['fleet', 'batch', '--goals-file', goals, '--local-only', '--no-decompose', '--json'], {
          mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: join(root, `state-${usedPercent}`), configRoot: join(root, `config-${usedPercent}`),
          env: { HOME: root, BUN_OPTIONS: `--preload ${preload}` },
        });
        const events = readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
        const request = events.find(event => event.event === 'request')?.value;
        const result = events.find(event => event.event === 'result')?.value;
        ok(request && result, `fleet did not issue a receipt: ${cli.stderr} ${cli.stdout}`);
        equal(request.tier, 'hard');
        ok(result.ok, JSON.stringify(result));
        equal(result.receipt.brain.billing, 'subscription');
        deepEqual(events.filter(event => event.event === 'ping').map(event => event.value), [result.receipt.brain.name]);
        return { request, brain: result.receipt.brain.name };
      };
      const fresh = await turn(0);
      const spent = await turn(95);
      ok(fresh.request.tierLadder.includes('terra'), JSON.stringify(fresh));
      ok(!spent.request.tierLadder.includes('terra') && !spent.request.tierLadder.includes('luna'), JSON.stringify(spent));
      ok(!['terra', 'luna'].includes(spent.brain), JSON.stringify(spent));
      // Preserve the original candidate and override assertions alongside the CLI proof.
      {
        const contract = loadSupplyContract();
        const mix = loadMix().policy!;
        const base = mix.mix['hand-hard']!.subscription!;
        const factors = { 'openai-codex': usageCurveFactor(mix, 'openai-codex', 95) };
        equal(factors['openai-codex'], 0);
        const weights = effectiveMix(base, mix, factors);
        const log = join(ctx.universeRoot, 'brain-pings.jsonl');
        const port = { resolve: resolveBrain, seed: seedBrainEnv, now: () => 0,
          ping: async (brain: { name: string }) => {
            appendFileSync(log, JSON.stringify({ brain: brain.name }) + '\n');
            return { ok: true, toolCalls: 1 };
          } };
        const goals = parseGoalsText(JSON.stringify([
          { id: 'one', goal: 'Fix the gate', priority: 'P0' },
          { id: 'two', goal: 'Structural repair' },
          { id: 'three', goal: 'Implement the feature' },
          { id: 'four', goal: 'Implementation work' },
        ]));
        for (const goal of goals) {
          const request = fleetBrainRequest({ ...goal, id: goal.id! }, undefined, contract, () => weights);
          equal(request.tier, 'hard');
          ok(!request.tierLadder!.includes('terra'));
          const result = await brainReceiptFor({ ...request, who: 'sim', what: goal.id!, how_many: 1 }, contract, port, null);
          ok(result.ok);
          ok(result.receipt.brain.billing === 'subscription');
          ok(result.receipt.brain.name !== 'terra');
        }
        // Each subscription member can be selected, rather than being pinned to a model literal.
        for (const name of ['terra', 'luna', 'glm', 'grok']) {
          const request = fleetBrainRequest({ id: 'candidate', goal: 'Implement' }, undefined, contract, () => ({ [name]: 100 }));
          const result = await brainReceiptFor({ ...request, who: 'sim', what: name, how_many: 1 }, contract, port, null);
          ok(result.ok);
          equal(result.receipt.brain.name, name);
        }
        const named = fleetBrainRequest({ id: 'named', goal: 'Implement', brain: 'terra' }, 'glm', contract, () => weights);
        ok('brain' in named);
        equal(named.brain, 'terra');
        const explicit = await brainReceiptFor({ ...named, who: 'sim', what: 'named', how_many: 1 }, contract, port, null);
        ok(explicit.ok);
        equal(explicit.receipt.brain.name, 'terra');
        const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line).brain);
        equal(calls.length, 9);
        deepEqual(calls.slice(4), ['terra', 'luna', 'glm', 'grok', 'terra']);
        ctx.recorder.event('fleet.tier', { tier: 'hard', pings: calls.length });
      }
      ctx.recorder.event('fleet.cli-tier', { fresh, spent });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Fleet tier policy failed', diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];
