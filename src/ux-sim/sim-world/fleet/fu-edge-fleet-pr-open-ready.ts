// FU-EDGE-FLEET-PR-OPEN-READY: real HQ shipping and salvage, with simulated remote and GitHub.
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy, readLedger, sendShipHere, takeShipTicketsFromLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './asked-goal-terms.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-FLEET-PR-OPEN-READY',
  title: 'HQ reads pregate evidence before opening a ready or draft PR',
  async run(ctx) {
    {
    ctx.readProduct('src/kit/fleet-conductor/graph-nodes.ts');
    ctx.readProduct('src/kit/fleet-conductor/ship-round.ts');
    const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
    const origin = join(root, 'origin.git'), pad = join(root, 'pad', 'repo'), hq = join(root, 'hq'), dir = join(root, 'conductor'), seatState = join(root, 'seat-state'), ssh = join(root, 'ssh');
    for (const path of [origin, pad, dir, seatState]) mkdirSync(path, { recursive: true });
    git(origin, 'init', '-q', '--bare', '-b', 'main'); git(pad, 'init', '-q', '-b', 'main');
    git(pad, 'commit', '-q', '--allow-empty', '-m', 'base'); git(pad, 'remote', 'add', 'origin', origin); git(pad, 'push', '-q', 'origin', 'main');
    git(root, 'clone', '-q', origin, hq);
    git(pad, 'checkout', '-q', '-b', 'fleet/ready');
    writeFileSync(join(pad, 'ready.txt'), 'ready work\n'); git(pad, 'add', 'ready.txt'); git(pad, 'commit', '-q', '-m', 'ready work');
    const readyHead = git(pad, 'rev-parse', 'HEAD');
    git(pad, 'checkout', '-q', 'main'); git(pad, 'checkout', '-q', '-b', 'fleet/missing');
    writeFileSync(join(pad, 'missing.txt'), 'unverified work\n'); git(pad, 'add', 'missing.txt'); git(pad, 'commit', '-q', '-m', 'unverified work');
    writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd '${join(root, 'pad')}' && eval "$1"\n`); chmodSync(ssh, 0o755);
    const shipped = loadFleetConductorPolicy();
    const policy = { ...shipped, placement: { ...shipped.placement, remoteRepo: '~/repo' }, ship: { ...shipped.ship, gitSsh: ssh, labels: [] } };
    const now = new Date('2026-12-25T10:00:00Z');
    const goal = (id: string, branch: string): GoalRow => ({ id, version: '0.4.29', kind: 'implement', world: 'fleet', priority: 'P1', title: `Feature ${id}`, done: 'The feature works', route: 'goal', why: '', status: 'ship', attempts: 0, at: now.toISOString(), triedHosts: ['pad'], goal: `# Feature ${id}`, brain: 'template', host: 'pad', summary: 'Work complete', ship: { host: 'pad', branch, tries: 0 } } as unknown as GoalRow);
    const receiptDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `17-${readyHead.slice(0, 12)}-pad`);
    const receipt = { pr: 17, head: readyHead, host: 'pad', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: ['diff-check', 'changed-tsc', 'focused', 'ratchet'].map(name => ({ name, exit: 0 })) };
    writePregateReceipt(receiptDir, receipt, { pr: 17, head: readyHead, host: 'pad', status: 'LIGHT_PASS_NOT_FULL_GATE' });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { READY: goal('READY', 'fleet/ready'), MISSING: goal('MISSING', 'fleet/missing') }, batches: {}, pregates: { '17': { pr: 17, cell: 'READY', world: 'fleet', version: '0.4.29', state: 'pass', head: readyHead, host: 'pad', tried: [], requeues: 0, at: now.toISOString() } } }));
    const creates: string[][] = [];
    const gh = ((args: string[]) => {
      if (args[0] === 'pr' && args[1] === 'create') { creates.push([...args]); return { ok: true, stdout: Buffer.from(`https://github.com/acme/repo/pull/${76 + creates.length}\n`), stderr: Buffer.from('') }; }
      return { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.from('') };
    }) as NonNullable<Parameters<typeof liveShipToHq>[3]>;
    const ports = { shipToHq: (input: Parameters<typeof liveShipToHq>[0]) => liveShipToHq(input, policy, hq, gh, seatState, dir) } as unknown as ConductorPorts;
    const d: ConductorDeps = { now, dir, seatState, runId: 'sim', policy, ports };
    await nodeShipRound(d); await nodeShipRound(d);
    const ready = creates.find(args => args[args.indexOf('--head') + 1] === 'fleet/ready');
    const missing = creates.find(args => args[args.indexOf('--head') + 1] === 'fleet/missing');
    const body = (args?: string[]) => args?.[args.indexOf('--body') + 1] ?? '';
    const readyOk = !!ready && !ready.includes('--draft') && body(ready).includes(`Pregate: GREEN (LIGHT_PASS_NOT_FULL_GATE on pad; #17 at ${readyHead}) — opened ready for review.`);
    const missingOk = !!missing && missing.includes('--draft') && body(missing).includes('Draft reason: no verified same-head pregate receipt for this goal.');
    const ledger = readLedger(d);
    const once = creates.length === 2 && ledger.goals.READY?.ship?.pr === 77 && ledger.goals.MISSING?.ship?.pr === 78;
    ctx.recorder.event('fleet.hq-pr-open', { ready, missing, once });
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: [readyOk, missingOk, once].filter(Boolean).length });
    if (!readyOk || !missingOk || !once) return simWorldFailure('hq-pr-open-mismatch', JSON.stringify({ ready, missing, once }));
    }
    {
    // Also exercise main's missing-receipt shipment and child-harness salvage.
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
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
    const ledger = { goals: { MISSING: { id: 'MISSING', title: 'Missing pregate', goal: '# Implement change', version: '0.4.29', priority: 'P1', kind: 'implement', world: 'fleet', done: 'Preserve work', route: 'goal', why: '', status: 'ship', attempts: 1, at: base.now.toISOString(), triedHosts: [], ship: { host: 'sim', branch: 'fleet/missing', tries: 0 } } }, batches: {}, pregates: {} } as Parameters<typeof takeShipTicketsFromLedger>[1];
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
    }
    return { ok: true };
  },
}];
