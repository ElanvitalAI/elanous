import { join } from 'node:path';
import { loadLandChecksPolicy } from '../../../land-graph/land-checks-remote.js';
import { loadLandTrainPolicyFile, runShard, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-TSC-SHARD-RAM-FLOOR',
  title: 'Train shard excludes a host below its RAM floor',
  async run(ctx) {
    const fact = (host: string, memGb: number): HostFact => ({ host, roles: ['gate'], preemptible: true, paid: false, paidApproved: true, hq: false, health: 'healthy', priority: host === 'fixture--1' ? -1 : host === 'fixture-0' ? 0 : 1, ncpu: 32, load1: 0, loadAt: new Date().toISOString(), memAvailGb: 64, readiness: { at: new Date().toISOString(), verdict: 'ready', failed: [], passed: ['base', 'gate_mirror', 'pty_spawn'] }, note: null, source: 'ledger', guardian: { capacity: { memGb } } });
    const facts = [fact('fixture-0', 16), fact('fixture-1', 32)];
    const commands: string[] = [];
    const paths = { stateRoot: ctx.universeRoot, ledgerFile: join(ctx.universeRoot, 'train.jsonl'), tools: ctx.universeRoot, repo: ctx.universeRoot } as LivePaths;
    const result = await runShard(paths, parseLandTrainPolicy(loadLandTrainPolicyFile()), 'tsc', { host: 'fixture-0', spot: true }, 'commit', 'main', [{ pr: 1, head: 'head', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }], undefined, undefined, {
      gates: ['fixture-0', 'fixture-1'], resources: { facts: [fact('fixture--1', 64), ...facts], ranked: ['fixture-0', 'fixture-1'], slots: loadLandChecksPolicy().slots! },
      execute: async (_, _args, opts) => { commands.push(opts.env!.LAND_TSC_HOSTS!); return { rc: 0, out: '' }; },
    });
    ctx.recorder.event('train-floor', { commands, verdict: result.verdict });
    if (JSON.stringify(commands) !== JSON.stringify(['fixture-1'])) return { ok: false, reason: 'RAM floor did not exclude small host', diff: JSON.stringify({ commands, result }) };
    const noCommands: string[] = [];
    const smallOnly = await runShard({ ...paths, ledgerFile: join(ctx.universeRoot, 'small-only.jsonl') }, parseLandTrainPolicy(loadLandTrainPolicyFile()), 'tsc', { host: 'fixture-0', spot: true }, 'commit', 'main', [{ pr: 1, head: 'head', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }], undefined, undefined, {
      gates: ['fixture-0'], resources: { facts: [fact('fixture--1', 64), fact('fixture-0', 16)], ranked: ['fixture-0'], slots: loadLandChecksPolicy().slots! },
      execute: async () => { noCommands.push('started'); return { rc: 0, out: '' }; },
    });
    if (smallOnly.signature !== 'tsc:no-capable-host' || noCommands.length !== 0) return { ok: false, reason: '16 GB spot must not run tsc', diff: JSON.stringify({ smallOnly, noCommands }) };
    // Each role receives the same 16 GB spot and the 32 GB alternative. Their
    // own shipped floors decide; a separate ledger prevents cross-shard history.
    for (const [kind, expected] of [['isolation', 'fixture-0 fixture-1'], ['ratchet', 'fixture-1']] as const) {
      const used: string[] = [];
      const rolePaths = { ...paths, ledgerFile: join(ctx.universeRoot, `${kind}.jsonl`) };
      const outcome = await runShard(rolePaths, parseLandTrainPolicy(loadLandTrainPolicyFile()), kind, { host: 'fixture-0', spot: true }, 'commit', 'main', [{ pr: 1, head: 'head', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }], undefined, undefined, {
        gates: ['fixture-0', 'fixture-1'], resources: { facts: [fact('fixture--1', 64), ...facts], ranked: ['fixture-0', 'fixture-1'], slots: loadLandChecksPolicy().slots! },
        execute: async (_, args) => { used.push(args[args.indexOf('--hosts') + 1]!); return { rc: 0, out: '' }; },
      });
      ctx.recorder.event('train-floor-role', { kind, used, verdict: outcome.verdict });
      if (JSON.stringify(used) !== JSON.stringify([expected])) return { ok: false, reason: `${kind} chose the wrong host`, diff: JSON.stringify({ used, outcome }) };
    }
    return { ok: true };
  },
}];
