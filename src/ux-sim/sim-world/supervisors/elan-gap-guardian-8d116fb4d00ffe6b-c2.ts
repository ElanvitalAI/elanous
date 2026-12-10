import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export function pulseWithoutConverge(root: string) {
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  return runResidentPulse({
    stateRoot: root, now: new Date('2026-11-27T10:00:00.000Z'), memory,
    probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [],
    refreshFuel: () => {}, supervisors: () => [], post: () => 1, beat: () => {},
    heavy: () => ({
      view: { now: new Date('2026-11-27T10:00:00.000Z'), probes: [], procs: new Map(), registry: new Map(), ready: null, hands: null },
      ports: { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} },
      close: () => {},
    }),
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-GAP-GUARDIAN-8D116FB4D00FFE6B-C2',
  title: 'Guardian baseline proof and missing-port preservation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guardian-c2');
    mkdirSync(root, { recursive: true });
    const edge = pulseWithoutConverge(root);
    const choices = edge.elan?.facet.organChoices.filter(c => c.action === 'host-converge') ?? [];
    if (choices.length !== 0) return { ok: false, reason: 'unexpected-converge', diff: `choices=${choices.length}` };
    const cli = await simCli(['--config-dir', root, 'sim', 'world', 'run', 'supervisors', '--only', 'GOAL-ELAN-GAP-GUARDIAN-8D116FB4D00FFE6B-PROOF', '--seed', String(ctx.seed), '--engine', ctx.engine], {
      mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']],
    });
    if (cli.exitCode !== 0) return { ok: false, reason: 'proof-cli-failed', diff: cli.stderr || cli.stdout };
    const result = JSON.parse(cli.stdout) as { ok: boolean; counts: { pass: number } };
    ctx.recorder.event('guardian-c2', { proof: result.ok, pass: result.counts.pass, noConvergeChoices: choices.length });
    if (!result.ok || result.counts.pass !== 1) return { ok: false, reason: 'proof-not-passing', diff: cli.stdout };
    return { ok: true };
  },
}];
