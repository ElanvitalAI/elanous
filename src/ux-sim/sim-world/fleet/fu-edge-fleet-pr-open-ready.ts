// FU-EDGE-FLEET-PR-OPEN-READY: measure the HQ shipment's actual missing-pregate request.
// The existing fleet scene remains pinned separately; this is only the missing-receipt slice.
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveShipToHq, sendShipHere, takeShipTicketsFromLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './asked-goal-terms.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-FLEET-PR-OPEN-READY',
  title: 'HQ shipment without pregate opens a draft with its reason',
  async run(ctx) {
    ctx.readProduct('src/kit/fleet-conductor/graph-nodes.ts');
    const root = join(ctx.universeRoot, `ship-${ctx.seed}`), origin = join(root, 'origin.git'), hq = join(root, 'hq'), host = join(root, 'host'), hop = join(root, 'hop');
    mkdirSync(root, { recursive: true });
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(root, 'clone', '-q', origin, host);
    git(host, 'checkout', '-q', '-B', 'main');
    writeFileSync(join(host, 'file.txt'), 'base\n'); git(host, 'add', '.'); git(host, 'commit', '-qm', 'base');
    git(host, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', origin, hq);
    git(host, 'checkout', '-qb', 'fleet/missing'); writeFileSync(join(host, 'file.txt'), 'change\n'); git(host, 'commit', '-qam', 'change');
    const head = git(host, 'rev-parse', 'HEAD');
    writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
    const w = await world(join(root, 'world'));
    const base = w.deps(0), opened: string[][] = [];
    const policy = { ...base.policy, placement: { ...base.policy.placement, remoteRepo: host }, ship: { ...base.policy.ship, gitSsh: hop, labels: [] } };
    const gh = ((args: string[]) => {
      if (args[1] === 'create') opened.push([...args]);
      return { ok: true, stdout: Buffer.from(args[1] === 'create' ? 'https://github.com/example/repo/pull/41\n' : '[]'), stderr: Buffer.alloc(0), exitCode: 0, maybeTruncated: false };
    }) as NonNullable<Parameters<typeof liveShipToHq>[3]>;
    const deps = { ...base, policy, ports: { ...base.ports, shipToHq: input => liveShipToHq(input, policy, hq, gh) } } as ConductorDeps;
    const ledger = { goals: { MISSING: { id: 'MISSING', title: 'Missing pregate', goal: 'Implement change', version: '0.4.29', priority: 'P1', kind: 'implement', world: 'fleet', done: 'Preserve work', route: 'goal', why: '', status: 'ship', attempts: 1, at: base.now.toISOString(), triedHosts: [], ship: { host: 'sim', branch: 'fleet/missing', tries: 0 } } }, batches: {}, pregates: {} } as Parameters<typeof takeShipTicketsFromLedger>[1];
    const tickets = takeShipTicketsFromLedger(deps, ledger);
    if (tickets.length !== 1) return simWorldFailure('missing-ship-ticket', JSON.stringify(tickets));
    const result = await sendShipHere(deps, tickets[0]!);
    const call = opened[0], body = call?.[call.indexOf('--body') + 1];
    const ok = result.ok && result.pr === 41 && result.head === head && opened.length === 1 && call?.includes('--draft') && body?.includes('DRAFT — the landing train still needs its pregate.') && git(origin, 'rev-parse', 'refs/heads/fleet/missing') === head;
    ctx.recorder.event('fleet.hq-missing-pregate', { ok: Boolean(ok), draft: call?.includes('--draft'), body });
    if (!ok) return simWorldFailure('missing-pregate-request-mismatch', JSON.stringify({ result, opened }));

    // The child-harness owns salvage; fake only the agent and GitHub, not the caller or its PR body.
    const salvageRepo = join(root, 'salvage');
    git(root, 'clone', '-q', origin, salvageRepo);
    const requests: Array<{ draft?: boolean; body: string; head: string }> = [];
    const hostOps: ChildHarnessHost = {
      ...realChildHarnessHost,
      start(_argv, cwd) {
        writeFileSync(join(cwd, 'file.txt'), 'salvaged change\n');
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => { child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: 'S1', reply: 'CHILD_HARNESS_END done staged' })}\n`)); child.emit('close', 0); }, 1);
        return child as unknown as ChildProcess;
      },
      prExists: () => false,
      openDraftPr(_cwd, request) { requests.push(request); return 'https://github.com/example/repo/pull/42'; },
    };
    const driver = createChildHarnessFleetDriver(hostOps, { env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined }, rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null });
    const driverPolicy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const runtime = Object.keys(driverPolicy.runtimes).find(key => driverPolicy.runtimes[key]?.[1] === 'agent' && !driverPolicy.modelEnvRuntimes?.includes(key));
    if (!runtime) return simWorldFailure('missing-agent-runtime', 'No agent runtime in fleet policy');
    const spawned = await driver.spawn({ goal: 'Preserve salvage work', owner: 'sim', params: { repo: salvageRepo, runtime, goalId: 'SALVAGE-MISSING' } }, driverPolicy, () => {});
    await driver.cleanup!(spawned.ref, driverPolicy);
    const salvage = driver.end(spawned.ref), request = requests[0];
    const salvageOk = requests.length === 1 && request?.draft === true && request.body.includes('Draft reason: no pregate receipt yet — run pregate before landing.') && salvage?.state === 'done' && salvage.reason.includes('(draft · capsule/');
    ctx.recorder.event('fleet.salvage-missing-pregate', { ok: Boolean(salvageOk), request, salvage });
    if (!salvageOk) return simWorldFailure('salvage-missing-pregate-mismatch', JSON.stringify({ requests, salvage }));
    return { ok: true };
  },
}];
