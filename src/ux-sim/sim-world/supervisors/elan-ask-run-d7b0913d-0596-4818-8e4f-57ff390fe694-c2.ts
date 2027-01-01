import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as existingChecks } from './GOAL-GUARDIAN-HOST-LEDGER-SANITY-PROOF.js';

const ROUND_LIMIT_MS = 180_000; // source: .rules/30-harness/live-verification.md
const STEP_LIMIT_MS = 20_000; // source: graphs/triggers/recipes.yaml
const SCENARIO_ID = 'ELAN-ASK-RUN-D7B0913D-0596-4818-8E4F-57FF390FE694-C2';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENARIO_ID,
  title: 'HEAL entry round is measured against three minutes',
  async run(ctx) {
    const retained = await existingChecks[0]!.run(ctx);
    if (!retained.ok) return retained;

    const root = join(ctx.universeRoot, 'heal-entry-round');
    mkdirSync(root, { recursive: true });
    const graphPath = join(root, 'heal-agent.yaml');
    const graphSource = join(import.meta.dir, '../../../../graphs/triggers/heal-agent.yaml');
    writeFileSync(graphPath, oldFormText(readFileSync(graphSource, 'utf8'), graphSource));

    const answer = (step: string) => `printf '%s\\n' '{"outcome":"ok","step":"${step}","input":"made-up-${step}-input"}'`;
    const recipePath = join(root, 'recipes.yaml');
    const recipes = {
      'heal-tick': { command: answer('heal-tick'), timeout_ms: STEP_LIMIT_MS },
      'host-room': { command: answer('host-room'), timeout_ms: STEP_LIMIT_MS },
      'guardian-host-sanity': { command: answer('guardian-host-sanity'), timeout_ms: STEP_LIMIT_MS },
      'host-room-list': { command: answer('host-room-list'), timeout_ms: STEP_LIMIT_MS },
      'disk-grow': { command: answer('disk-grow'), timeout_ms: STEP_LIMIT_MS },
      'home-ledger': { command: answer('home-ledger'), timeout_ms: STEP_LIMIT_MS },
      'heal-servers': {
        command: `bun '${join(import.meta.dir, '../../../guardian/heal-servers.ts')}' host-room guardian-host-sanity 'host-room-list?' 'disk-grow?' 'home-ledger?'`,
        timeout_ms: ROUND_LIMIT_MS,
      },
    };
    writeFileSync(recipePath, JSON.stringify(recipes));

    const started = Date.now();
    const round = await runGraph(graphPath, { deps: { root: join(root, 'state') }, quiet: true });
    const elapsedMs = Date.now() - started;
    const serverNode = round.nodes.find(node => node.nodeId === round.path[1]);
    let serverOutput: { outcome?: string; steps?: Record<string, { outcome?: string; answer?: { input?: string } }> } = {};
    try { serverOutput = JSON.parse(String(serverNode?.output ?? '{}')) as typeof serverOutput; } catch { /* the assertions below refuse an empty answer */ }
    const stepNames = ['host-room', 'guardian-host-sanity', 'host-room-list', 'disk-grow', 'home-ledger'];
    const complete = round.status === 'done'
      && round.path.join('/') === 'restore/servers/done'
      && serverOutput.outcome === 'ok'
      && stepNames.every(step => serverOutput.steps?.[step]?.outcome === 'ok')
      && stepNames.every(step => serverOutput.steps?.[step]?.answer?.input === `made-up-${step}-input`)
      && elapsedMs < ROUND_LIMIT_MS;
    ctx.recorder.event('heal.entry-round', { status: round.status, path: round.path, elapsedMs, steps: serverOutput.steps ?? null });
    return complete ? { ok: true } : simWorldFailure(`HEAL round did not complete through the entry in ${ROUND_LIMIT_MS} ms: ${JSON.stringify({ status: round.status, path: round.path, elapsedMs, output: serverOutput })}`);
  },
}];
