import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { livePlacementDeps, loadReviewPlacementPolicy, placeSelfReview } from '../../../agent-substrate/review-placement.js';
import { hostDispatchLedgerPath, recordHostDispatch } from '../../../kit/resource-facts/host-spread.js';
import { ensurePrLandHeavyRemote } from '../../../cli/pr-land-heavy-remote.js';
import { defaultTaskLauncher } from '../../../cli/tasks-cli.js';
import { GATE_REMOTE_DEFAULTS } from '../../../self-implement/gate-remote.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { dirname, join } from 'node:path';
import { jointKpi } from '../../../kit/fleet-spot-kpi/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { pickHost } from '../../../kit/resource-facts/route.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldScenarios as previous } from './host-literal-count-metric-rest-c2-rest-remaining.js';
import { simWorldScenarios as hostHealScenes } from '../fleet/host-self-heal-act.js';
import { simWorldScenarios as shardScenes } from '../ops/fail-struct-9894575c24fb63230820-799.js';
import { selectionCoverage } from '../land/slot-full-short-bench.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-C2-REST-REMAINING-REST-REMAINING-REST-REMAINING',
  title: 'Unknown resource ledger events cannot produce a measured zero',
  async run(ctx) {
    const parentRoot = join(ctx.universeRoot, 'parent-selection');
    const launched = await defaultTaskLauncher(['harness', 'say', 'synthetic'], undefined, { runId: 'run-sim-parent', launchId: 'launch-sim-parent', env: {}, effectiveChildProvider: 'openrouter' }, {
      parentHost: { host: 'parent-old', cwd: '/repo' }, releaseGatePolicy: null, launchHoldActive: () => false, localVersion: '0.2.20-dev.0', notice: () => {},
      ssh: (_host, script) => ({ status: 0, stdout: script.includes('--version') ? 'version=0.2.20-dev.0\nconfig=1\npodPool=1\nrepo=1\nkubectl=1\ngrokCli=1\ncodexCli=1\nopenrouter=1\n' : script.includes('nohup') ? 'pid=4242\n' : '', stderr: '' }),
      recordHostSelection: host => recordHostDispatch(host, 'task-parent', { stateRoot: parentRoot }),
    });
    const parentLog = hostDispatchLedgerPath(parentRoot);
    const parentRows = existsSync(parentLog) ? readFileSync(parentLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line).host) : [];
    if (!launched || !('parentHost' in launched) || launched.parentHost?.host !== 'parent-old' || JSON.stringify(parentRows) !== '["parent-old"]') return simWorldFailure(`remote parent selection: expected ["parent-old"], observed ${JSON.stringify(parentRows)}`);
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    const heal = await hostHealScenes.find(scene => scene.id === 'HOST-SELF-HEAL-ACT-EDGES')!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'host-heal') });
    if (!heal.ok) return heal;
    const shard = await shardScenes[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'shard') });
    if (!shard.ok) return shard;
    const coverage = await selectionCoverage(join(ctx.universeRoot, 'slot-selection'));
    if (coverage) return simWorldFailure(coverage);
    const reviewRoot = join(ctx.universeRoot, 'review-selection');
    const tried: string[] = [];
    const reviewDeps = livePlacementDeps(reviewRoot);
    const reviewResult = await placeSelfReview({ localHost: 'local', reviewArgv: ['43107'], prArgs: ['43107'], env: { NODE_ENV: 'test' }, policy: loadReviewPlacementPolicy() }, {
      ...reviewDeps,
      place: ({ candidates }) => candidates.map(candidate => candidate.host),
      hosts: () => ({ localCap: 0, hosts: [{ host: 'first', cap: 1, load1: 0, ncpu: 8 }, { host: 'second', cap: 1, load1: 1, ncpu: 8 }] }),
      brainChoices: undefined, relayFor: undefined, sticky: undefined, prHeadSpent: undefined, gateway: () => false,
      ssh: (host, command) => { if (command.includes(' self review ')) tried.push(host); return { rc: host === 'first' ? 255 : 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') }; },
      localFiles: () => null, takeFiles: () => {}, seedOutbox: () => null, mergeOutbox: async () => ({ appended: {}, jud: [] }),
      callId: () => 'review-test', sleep: () => {}, log: () => {}, trackBody: undefined, interrupted: () => false,
    });
    const reviewLog = hostDispatchLedgerPath(reviewRoot);
    const reviewHosts = existsSync(reviewLog) ? readFileSync(reviewLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line).host) : [];
    if (reviewResult !== 0 || JSON.stringify(reviewHosts) !== JSON.stringify(['first', 'second']))
      return simWorldFailure(`review selections: expected ["first","second"], observed ${JSON.stringify(reviewHosts)}; result=${reviewResult}; tried=${JSON.stringify(tried)}`);
    const gateRoot = join(ctx.universeRoot, 'full-gate-selection');
    const oldLedger = process.env.RESOURCE_FACTS_LEDGER, oldPolicy = process.env.RESOURCE_FACTS_POLICY;
    const gateLedger = join(gateRoot, 'world.jsonl');
    try {
      process.env.RESOURCE_FACTS_LEDGER = gateLedger;
      process.env.RESOURCE_FACTS_POLICY = join(gateRoot, 'absent-policy');
      const at = new Date().toISOString();
      for (const host of ['minim5', 'mbp', 'mshq', 'aws1', 'aws2', 'gcp1', 'msb1', 'minih', 'elanainuc-wsl']) {
        recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', meta: { registryState: 'retired' } } }], gateLedger);
      }
      for (const [i, host] of ['gate-one', 'gate-two'].entries()) {
        recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', meta: { roles: ['gate'], health: 'healthy', priority: i + 1, registryHealth: 'ready', ncpu: 32, load1: 0, memAvailGb: 64, factsAt: at } } }], gateLedger);
      }
      resetResourceFactsCache();
      const attempted: string[] = [];
      const gate = ensurePrLandHeavyRemote({ pr: 991, head: 'a'.repeat(40), main: 'b'.repeat(40), repo: '/synthetic', evidenceDir: join(gateRoot, 'evidence') }, {
        settings: { ...GATE_REMOTE_DEFAULTS, host: 'gate-one', slotWaitSeconds: 0 }, observe: () => {},
        recordSelection: host => recordHostDispatch(host, 'full-gate', { stateRoot: gateRoot }),
        runRemote: input => { attempted.push(input.host); return input.host === 'gate-one' ? { kind: 'busy' } : { kind: 'ran', rc: 0, commit: 'a'.repeat(40), host: input.host, ms: 1, stdout: Buffer.from('[pr-land-extra-gates] pass global=measured interference=measured files=2\n'), stderr: Buffer.alloc(0) }; },
      });
      const path = hostDispatchLedgerPath(gateRoot);
      const recorded = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line).host) : [];
      if (!gate.ok || JSON.stringify(attempted) !== JSON.stringify(['gate-one', 'gate-two']) || JSON.stringify(recorded) !== JSON.stringify(['gate-one', 'gate-two']))
        return simWorldFailure(`full-gate selections: expected ["gate-one","gate-two"], observed ${JSON.stringify(recorded)}; attempted=${JSON.stringify(attempted)}; result=${JSON.stringify(gate)}`);
    } finally {
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
      if (oldPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = oldPolicy;
      resetResourceFactsCache();
    }
    const root = join(ctx.universeRoot, 'unknown-ledger-event');
    const now = Date.parse('2026-12-23T03:00:00Z');
    const world = resourceLedgerPath(root);
    const fleet = join(root, 'loop-agents/fleet-conductor/events.jsonl');
    mkdirSync(dirname(world), { recursive: true });
    mkdirSync(dirname(fleet), { recursive: true });
    const actor = { event: 'world-actor', at: new Date(now - 2000).toISOString(), by: 'GUARDIAN', actor: { id: 'host:old', kind: 'host', mode: 'owner', host: 'old', registered: true, meta: { registryState: 'active' } } };
    const unknown = { event: 'world-future-transition', at: new Date(now - 1000).toISOString(), host: 'old' };
    writeFileSync(world, [actor, unknown].map(row => JSON.stringify(row)).join('\n') + '\n');
    writeFileSync(fleet, '');
    const facts = resolveFacts({ actors: [], policy: { hosts: { old: { roles: ['gate'], registryHealth: 'ready' } } } });
    const chosen = pickHost('tsc', { facts: { ...facts, hosts: facts.hosts.filter(h => h.host === 'old') }, stateRoot: root, nowMs: now, leaseFull: new Set(), inflight: {}, capacities: {}, probe: host => ({ host, reachable: true, load1: 0, ncpu: 8, diskFreeMb: 30000 }) });
    if (chosen.host !== 'old') return simWorldFailure(`selection failed: ${chosen.why}`);
    const value = jointKpi(root, now, join(root, 'res')).retiredHostSelections;
    if (value !== null) return simWorldFailure(`unknown ledger event measured as ${value}; expected unmeasured`);
    ctx.recorder.event('unknown-ledger-event', { measured: value });
    const recoveryRoot = join(ctx.universeRoot, 'recovered-placement');
    const recoveryWorld = resourceLedgerPath(recoveryRoot);
    const recoveryFleet = join(recoveryRoot, 'loop-agents/fleet-conductor/events.jsonl');
    const recoveryDispatch = hostDispatchLedgerPath(recoveryRoot);
    mkdirSync(dirname(recoveryWorld), { recursive: true });
    mkdirSync(dirname(recoveryFleet), { recursive: true });
    mkdirSync(dirname(recoveryDispatch), { recursive: true });
    const retiredActor = (host: string) => ({ event: 'world-actor', at: new Date(now - 3000).toISOString(), by: 'GUARDIAN', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host, registered: true, meta: { registryState: 'retired' } } });
    writeFileSync(recoveryWorld, [retiredActor('old'), retiredActor('other')].map(row => JSON.stringify(row)).join('\n') + '\n');
    writeFileSync(recoveryDispatch, '');
    const placement = (host: string, batch: string, at: number) => ({ kind: 'placed', host, batch, ts: new Date(at).toISOString() });
    const rows = [placement('old', 'batch-1', now - 2000), placement('old', 'batch-1', now - 1000), placement('old', 'batch-2', now - 1000)];
    writeFileSync(recoveryFleet, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    const recovered = jointKpi(recoveryRoot, now, join(recoveryRoot, 'res')).retiredHostSelections;
    if (recovered !== 2) return simWorldFailure(`recovered batches counted ${recovered}; expected 2`);
    writeFileSync(recoveryFleet, [rows[0], placement('other', 'batch-1', now - 1000)].map(row => JSON.stringify(row)).join('\n') + '\n');
    const conflict = jointKpi(recoveryRoot, now, join(recoveryRoot, 'res')).retiredHostSelections;
    if (conflict !== null) return simWorldFailure(`conflicting batch hosts measured ${conflict}; expected unmeasured`);
    ctx.recorder.event('recovered-placement', { measured: recovered, conflict });
    return { ok: true };
  },
}];
