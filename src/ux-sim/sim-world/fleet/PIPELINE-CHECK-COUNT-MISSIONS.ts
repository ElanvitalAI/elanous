import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { judge, loadPipelineCheckPolicy, renderTable } from '../../../kit/pipeline-check/index.js';
import { collectFacts, type ProbePorts, type ProbeRoots } from '../../../kit/pipeline-check/probes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PIPELINE-CHECK-COUNT-MISSIONS',
  title: 'Pipeline implement count includes relay and native missions',
  async run(ctx) {
    const base = join(ctx.universeRoot, 'config');
    const roots: ProbeRoots = { stateRoot: base, seatState: base, elanousHome: base, gitDir: base, home: base };
    const dir = join(base, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const policy = loadPipelineCheckPolicy(undefined, doc => doc);
    const ports: ProbePorts = {
      now: () => new Date('2026-12-12T02:15:00Z'),
      hosts: () => [{ host: 'sim-host', down: false, local: false, loadPerCpu: 0 }],
      prevBranches: () => [],
      exec: async argv => argv[0] === 'ssh' ? '1\n2\n' : argv.includes('ls-remote') ? Array.from({ length: 20 }, (_, i) => `sha\trefs/heads/sim-${i}`).join('\n') : '',
    };
    const ledger = (batches: Record<string, unknown>) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches }));
    ledger({});
    const baseline = await collectFacts(policy, roots, ports);
    const batches: Record<string, unknown> = {};
    for (let i = 0; i < 9; i++) batches[`b${i}`] = { state: 'placed', host: 'sim-host', executionPath: 'mission', missionDoor: i % 2 ? 'native' : 'relay', missionId: `m${i}` };
    batches.duplicate = { state: 'placed', host: 'sim-host', executionPath: 'mission', missionId: 'm0' };
    batches.completed = { state: 'harvested', host: 'sim-host', executionPath: 'mission', missionId: 'finished' };
    ledger(batches);
    const facts = await collectFacts(policy, roots, ports);
    const verdict = judge(facts, policy);
    const implement = verdict.stages.find(s => s.stage === 'implement');
    const capsuleCheck = implement?.checks.find(c => c.measure === 'capsules');
    const table = renderTable(facts, verdict, [], policy.landTargetPerHour);
    const checks = { preserved: baseline.measures.capsules === 2, count: facts.measures.capsules === 11,
      host: facts.hosts[0]?.capsules === 11, severity: capsuleCheck?.value === 11 && capsuleCheck.severity === 0 && implement?.severity === 0,
      table: table.includes('capsules=11') };
    ctx.recorder.event('pipeline.count-missions', { checks, baseline: baseline.measures.capsules, actual: facts.measures.capsules });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key);
    return failed.length ? { ok: false, diff: `pipeline mission checks failed: ${failed.join(', ')}` } : { ok: true };
  },
}];
