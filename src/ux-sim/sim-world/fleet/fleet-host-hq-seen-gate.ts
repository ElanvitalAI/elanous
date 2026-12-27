// FLEET-HOST-HQ-SEEN-GATE: real resource routing against host observations in the test universe.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hostsFor, pickHost } from '../../../kit/resource-facts/route.js';
import type { HostFact, ResourceFacts } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simCli } from '../../in-process-cli.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { capsule, type CapsuleDevice } from './capsule-e2e-chain.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { admittedWorkers } from './admitted-workers.js';
import { simCellContract } from './cell-contract.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-HOST-HQ-SEEN-GATE', title: 'Fleet host placement requires a known HQ generation',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'hq-observations');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'unknown'), 'unknown');
    writeFileSync(join(dir, 'ready'), '7');
    const hqSeen = (host: string): number | null => {
      try { const n = Number(readFileSync(join(dir, host), 'utf8')); return Number.isSafeInteger(n) && n > 0 ? n : null; } catch { return null; }
    };
    const fact = (host: string): HostFact => ({ host, roles: ['hand'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 16, note: null, source: 'ledger' });
    const hosts = ['never', 'unknown', 'ready'].map(fact);
    const excluded: string[] = [];
    const listed = hostsFor('ta-launch', { facts: { hosts }, capacity: null, hqSeen, onIneligible: row => excluded.push(`${row.host}:${row.why}`) });
    if (JSON.stringify(listed) !== '["ready"]') return simWorldFailure(JSON.stringify(listed), 'only ready has a known HQ generation');
    if (JSON.stringify(excluded) !== '["never:HQ generation unknown or never seen","unknown:HQ generation unknown or never seen"]') return simWorldFailure(JSON.stringify(excluded), 'unknown hosts have explicit refusal reasons');
    const facts = { hosts, warnings: [] } as unknown as ResourceFacts;
    const picked = Array.from({ length: 6 }, () => pickHost('ta-launch', { facts, hqSeen, leaseFull: new Set(), recordDispatch: false, probe: host => ({ host, reachable: true, load1: 1, ncpu: 16 }) }).host);
    if (JSON.stringify(picked) !== '["ready","ready","ready","ready","ready","ready"]') return simWorldFailure(JSON.stringify(picked), 'six goals use the seen host');
    const empty = pickHost('ta-launch', { facts: { ...facts, hosts: [fact('never')] }, hqSeen, leaseFull: new Set(), recordDispatch: false, probe: host => ({ host, reachable: true, load1: 1, ncpu: 16 }) });
    if (empty.host !== null || !empty.why.includes('HQ generation unknown or never seen')) return simWorldFailure(JSON.stringify(empty), 'no known generation refuses placement');
    // Spawn the tree CLI with an isolated state/config root. Only host inventory and
    // remote machine responses are synthetic; the registered command and routing are real.
    const tree = join(import.meta.dir, '../../../..');
    const preload = join(ctx.universeRoot, 'host-boundaries.ts');
    writeFileSync(preload, `import { spyOn } from 'bun:test';
      import * as facts from ${JSON.stringify(join(tree, 'src/kit/resource-facts/facts.ts'))};
      import * as lease from ${JSON.stringify(join(tree, 'src/hq/lease.ts'))};
      import * as machines from ${JSON.stringify(join(tree, 'src/guardian-agent/hosts.ts'))};
      spyOn(facts, 'resourceFacts').mockReturnValue({ hosts: process.env.SIM_EMPTY ? [] : process.env.SIM_FAILURE ? [${JSON.stringify(hosts[2])}] : process.env.SIM_NO_READY ? ${JSON.stringify(hosts.slice(0, 2))} : ${JSON.stringify(hosts)}, warnings: [] });
      spyOn(lease, 'defaultSshRunner').mockImplementation((host) => process.env.SIM_FAILURE === 'permission' ? ({ status: 255, stdout: '', stderr: 'Permission denied' }) : process.env.SIM_FAILURE === 'timeout' ? ({ status: 124, stdout: '', stderr: 'timeout' }) : process.env.SIM_FAILURE === 'empty' ? ({ status: 0, stdout: '', stderr: '' }) : process.env.SIM_FAILURE === 'missing-id' ? ({ status: 0, stdout: '{"seen":true}', stderr: '' }) : ({ status: 0, stdout: host === 'ready' ? '{"seen":true,"generation":7}' : host === 'unknown' ? '{"seen":true,"generation":"unknown"}' : '{"seen":false,"generation":null}', stderr: '' }));
      spyOn(machines, 'probeHost').mockImplementation((host) => ({ host, reachable: true, load1: 1, ncpu: 16 }));`);
    const cli = await simCli(['res', 'host', 'pick', '--purpose', 'ta-launch', '--no-record', '--json'], { mode: 'spawn', allowPaths: [['res', 'host', 'pick']], stateRoot: ctx.universeRoot, configRoot: join(ctx.universeRoot, 'config'), env: { BUN_OPTIONS: `--preload ${preload}` } });
    if (cli.exitCode !== 0) return simWorldFailure(`${cli.exitCode}: ${cli.stderr} ${cli.stdout}`, 'real CLI picks a host');
    const answer = JSON.parse(cli.stdout) as { host: string | null; candidates: string[]; skipped: { host: string; why: string }[] };
    if (answer.host !== 'ready' || JSON.stringify(answer.candidates) !== '["ready"]' || JSON.stringify(answer.skipped.map(x => [x.host, x.why])) !== '[["never","HQ generation unknown or never seen"],["unknown","HQ generation unknown or never seen"]]') return simWorldFailure(cli.stdout, 'CLI excludes unknown hosts and preserves ready');
    const noReady = await simCli(['res', 'host', 'pick', '--purpose', 'ta-launch', '--no-record', '--json'], { mode: 'spawn', allowPaths: [['res', 'host', 'pick']], stateRoot: ctx.universeRoot, configRoot: join(ctx.universeRoot, 'config'), env: { BUN_OPTIONS: `--preload ${preload}`, SIM_NO_READY: '1' } });
    const refused = JSON.parse(noReady.stdout) as { host: string | null; why: string; candidates: string[] };
    if (noReady.exitCode !== 1 || refused.host !== null || refused.candidates.length !== 0 || !refused.why.includes('HQ generation unknown or never seen')) return simWorldFailure(`${noReady.exitCode}: ${noReady.stdout} ${noReady.stderr}`, 'CLI refuses when no known generation exists');
    // Each outside failure must refuse rather than invent a generation. --no-record
    // keeps these probes from recording a dispatch in the placement ledger.
    for (const failure of ['empty-ledger', 'missing-id', 'timeout', 'empty', 'permission']) {
      const env = failure === 'empty-ledger' ? { SIM_EMPTY: '1' } : { SIM_FAILURE: failure };
      const dispatchLedger = join(ctx.universeRoot, 'resource-facts', 'host-pick-dispatch.jsonl');
      const before = existsSync(dispatchLedger) ? readFileSync(dispatchLedger, 'utf8') : null;
      const rejected = await simCli(['res', 'host', 'pick', '--purpose', 'ta-launch', '--no-record', '--json'], { mode: 'spawn', allowPaths: [['res', 'host', 'pick']], stateRoot: ctx.universeRoot, configRoot: join(ctx.universeRoot, 'config'), env: { BUN_OPTIONS: `--preload ${preload}`, ...env } });
      let value: { host?: string | null; candidates?: string[]; why?: string };
      try { value = JSON.parse(rejected.stdout); } catch { return simWorldFailure(`${failure}: ${rejected.stdout} ${rejected.stderr}`, 'failure must give a structured refusal'); }
      if (rejected.exitCode !== 1 || value.host !== null || value.candidates?.length !== 0 || !value.why) return simWorldFailure(`${failure}: ${rejected.exitCode} ${rejected.stdout}`, 'failure must refuse with a reason and no host');
      const after = existsSync(dispatchLedger) ? readFileSync(dispatchLedger, 'utf8') : null;
      if (after !== before) return simWorldFailure(failure, 'refusal must not change the dispatch ledger');
    }
    // Conductor really places six verified rows. Its outside host inventory is the
    // CLI answer, and the launch boundary delivers the actual batch to arrivals.
    const conductorDir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(conductorDir, { recursive: true });
    const goalText = 'Improve the existing README.md fixture. The test must pass.';
    const rows = Object.fromEntries(Array.from({ length: 6 }, (_, i) => {
      const id = `G-${i}`;
      return [id, { id, version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: 'fixture passes', route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-06T00:00:00Z', triedHosts: [], goal: `${goalText}\n\n${contractDocumentBlock(simCellContract(id))}` }];
    }));
    writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: rows, batches: {}, pregates: {} }));
    let device!: CapsuleDevice;
    await capsule(ctx.universeRoot, 'implement', 'bash', '', { hqSeenScene: true, ready: d => { device = d; } });
    const remote = liveBatchRemote(device.origin, 60000, device.seams, { repo: device.hq, runId: 'hq-seen-sim' });
    if (!await remote.ready('ready')) return simWorldFailure(String(remote.notReadyReason?.('ready')), 'remote host is ready');
    const deliveries: Array<{ host: string; goals: readonly BatchGoalRow[] }> = [];
    const ports = { hosts: admittedWorkers(answer.candidates),
      batchHost: (hostname: string) => ({ hostname, cpus: 32, load1: 0, totalRamMb: 131072, freeRamMb: 120000 }),
      accountPin: () => ({ account: null, why: 'synthetic account' }),
      launch: (host: string, _batch: string, goals: readonly BatchGoalRow[]) => {
        deliveries.push({ host, goals });
        return { ok: true, detail: 'queued for remote dispatch' };
      },
    } as unknown as ConductorPorts;
    const conductor = { dir: conductorDir, now: new Date('2026-12-06T12:00:00Z'), runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    const placement = nodePlace(conductor);
    const arrivals: Array<{ id: string; stage: string; detail: string | null; events: string[] }> = [];
    const results: unknown[] = [];
    for (const delivery of deliveries) for (const goal of delivery.goals) {
      const result = await remote.run(delivery.host, { id: goal.id, goal: goal.goal }, new AbortController().signal);
      results.push(result);
      if (result.state !== 'finished' || result.envelope.state !== 'done') return simWorldFailure(JSON.stringify({ goal: goal.id, result }), 'remote delivery must finish successfully');
      try { arrivals.push(JSON.parse(readFileSync(join(dirname(device.hq), `arrival-${goal.id}.json`), 'utf8'))); }
      catch { return simWorldFailure(JSON.stringify({ goal: goal.id, result }), 'remote child must record its arrival'); }
    }
    const statuses = Object.values(readLedger(conductor).goals).map(goal => goal.status);
    if (placement.outcome !== 'placed' || arrivals.length !== 6 || deliveries.some(row => row.host !== 'ready') || statuses.some(status => status !== 'placed')) return simWorldFailure(JSON.stringify({ placement, deliveries, statuses, results }), 'conductor delivers all six goals to the eligible host');
    if (arrivals.some(row => row.stage === 'parked' || !row.events.includes('goal-elaborated') || row.events.includes('goal-elaboration-needs-human'))) return simWorldFailure(JSON.stringify(arrivals), 'six delivered goals elaborate without needs-human');
    ctx.recorder.event('fleet.hq-seen', { listed, picked, refusal: empty.why, cli: answer, cliRefusal: refused, arrivals });
    return { ok: true };
  },
}];
