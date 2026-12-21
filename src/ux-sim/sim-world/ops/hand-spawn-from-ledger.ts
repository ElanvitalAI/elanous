import { lintRemoteHostInventory } from '../../../federation/lint.js';
import { lintElsPeers } from '../../../cli/federation-lint-command.js';
import { join } from 'node:path';
import { createFederation } from '../../../els/federation.js';
import { deriveHostsFromWorldLedger } from '../../../els/hosts.js';
import { parseWorkspaceConfig } from '../../../els/workspace-config.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { spawnLive } from '../../../kit/hand-spawn/live.js';
import { runHandConvergeTick } from '../../../kit/hand-spawn/converge-tick.js';
import { fakeWorld, HEALTHY_SCREEN } from '../hands/hand-spawn-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'HAND-SPAWN-CANDIDATES-FROM-LEDGER',
  title: 'Spawn and converge on a ready ledger peer missing from the workspace',
  async run(ctx) {
    const root = ctx.universeRoot;
    const name = (prefix: string) => prefix + '-' + ctx.seed;
    const worker = name('worker'), retired = name('sold'), held = name('held');
    const old = name('old'), unreachable = name('offline'), hq = name('authority');
    const world = fakeWorld(ctx, { name: 'ledger', host: worker, paneKind: 'eln', shellKeyEnv: [], screen: HEALTHY_SCREEN, claimsOn: 'typed' });
    const { deps } = world;
    const now = new Date(deps.now());
    const at = now.toISOString();
    const facts = resolveFacts({ now, ledger: null, policy: null, hqHost: hq,
      actors: [retired, held, old, worker, unreachable, hq].map(host => ({
        id: 'host:' + host, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
        meta: { roles: ['hand'], tags: host === worker ? ['role:els'] : [], health: 'healthy',
          registryState: host === retired ? 'retired' : 'active', registryHealth: 'ready',
          ncpu: 8, loadAt: at, load1: host === worker ? 1 : 0,
          readiness: { at, verdict: host === held ? 'not-ready' : 'ready', failed: host === held ? ['disk'] : [],
            passed: ['work_tree', 'git_identity', ...(host === old ? [] : ['eln_version'])] } },
      })),
    });
    const file = join(root, 'federation.yaml');
    deps.federation.write(JSON.stringify({ version: 1, hosts: { [retired]: { ssh: retired } }, seats: {}, spaces: { HND: { seats: [] } } }));
    const config = () => parseWorkspaceConfig(world.federationText(), file);
    const registry = deriveHostsFromWorldLedger({ stateRoot: root, facts, tailnetDomain: 'sim.ts.net', selfHost: hq });
    deps.federation.lint = async () => {
      const parsed = config();
      return parsed.config ? [...lintRemoteHostInventory(parsed.config, hq, registry, true), ...lintElsPeers(parsed.config, registry, true)]
        : parsed.errors.map(message => ({ level: 'error', message }));
    };
    const fail = (): never => { throw Error('unexpected external operation'); };
    const els = createFederation({ localHost: hq, registry, askLocal: fail, fetchJson: fail });
    deps.elsTarget = host => !!els.newTarget(host);
    const model = 'terra';
    const requestHand = (host: string) => spawnLive({ host, model, account: 'crew', claimWaitMin: 1 }, { deps, hosts: facts.hosts });
    for (const [host, reason] of [[held, 'readiness not-ready: disk'], [old, 'eln_version'], [retired, 'not active'], [hq, 'HQ']] as const) {
      const result = await requestHand(host);
      if (result.outcome !== 'refused' || !result.line.includes(reason) || world.calls.length)
        return { ok: false, reason: 'ledger refusal ' + host, diff: result.line };
    }
    const denied = await requestHand(unreachable);
    if (denied.outcome !== 'refused' || !denied.line.includes('els remote target') || world.elsNew().length)
      return { ok: false, reason: 'missing els route', diff: denied.line };
    const tried: string[] = [];
    const tick = await runHandConvergeTick({
      stateRoot: root, healthRoot: root, now: deps.now, hosts: () => facts.hosts, panes: deps.panes, federation: deps.federation,
      desired: () => 1, weights: () => ({ [model]: 1 }), openCell: fail, stop: fail,
      spawn: async host => {
        tried.push(host);
        const check = await spawnLive({ host, model, account: 'crew', dryRun: true }, { deps, hosts: facts.hosts });
        return check.outcome === 'dry-run' ? { outcome: 'spawned', seat: 'HAND-T1', line: host } : check;
      },
    });
    const result = await requestHand('');
    ctx.recorder.event('ledger-placement', { tried, tick, line: result.line, errors: config().errors });
    if (result.outcome !== 'spawned' || result.host !== worker || world.elsNew().length !== 1 ||
        config().config?.seats[result.seat!]?.host !== worker || tried.join() !== [unreachable, worker].join() || !tick.spawned.length)
      return { ok: false, reason: 'ledger placement', diff: JSON.stringify({ tried, tick, result, errors: config().errors }) };
    return { ok: true };
  },
}];
