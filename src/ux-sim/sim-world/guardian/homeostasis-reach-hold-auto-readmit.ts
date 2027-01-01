import { kitPorts } from '../../../kit/homeostasis/live.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { factGet } from '../../../kit/resource-facts/get.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

const PLAYBOOKS = 'graphs/loop-agents/guardian/homeostasis';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOMEOSTASIS-REACH-HOLD-AUTO-READMIT',
    title: 'Guardian restores placement and heartbeat after confirmed host reach recovery',
    async run(ctx) {
      const [heldHost, observer, maintenanceHost] = ['sim-gate-a', 'sim-gate-b', 'sim-gate-c'] as const;
      const hosts: readonly string[] = [heldHost, observer, maintenanceHost];
      const path = resourceLedgerPath(ctx.universeRoot);
      const live = kitPorts(ctx.universeRoot);
      const at = new Date().toISOString();
      recordWorldEvents(hosts.map((host, i) => ({
        event: 'world-actor', at, by: 'sim', actor: {
          id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host,
          heartbeatSource: 'host-registry', slaMin: 60,
          meta: { health: 'healthy', roles: ['gate'], priority: i, diskFreeMb: 300_000,
            ...(host === maintenanceHost ? { health: 'reserved', maintenance: { by: 'operator', phase: 'maintenance' } } : {}), },
        },
      })), path);

      const reachable = new Set<string>([observer, maintenanceHost]);
      const ports = {
        ...live,
        hosts: () => live.hosts().filter(h => hosts.includes(h.host)),
        reachable: (host: string) => reachable.has(host),
        diskSpace: () => null,
        card: () => {},
      };
      const opts = { owner: 'guardian', by: 'GUARDIAN', degraded: false, forbidArgv: [] };
      const sweep = () => runPlaybook(`${PLAYBOOKS}/host-facts.yaml`, null, ports, { ...opts, duty: 'host-facts' });
      const actor = (host: string) => foldWorld(readResourceLedger(path), new Date()).actors
        .find(row => row.id === `host:${host}`);
      const choices = () => {
        const facts = resourceFacts({ ledgerPath: path, fresh: true });
        return factGet({ ...facts, hosts: facts.hosts.filter(h => hosts.includes(h.host)) }, 'hosts.pregate', host => ({
          host, reachable: true, load1: 0, ncpu: 16, diskFreeMb: 300_000,
        }));
      };

      runPlaybook(`${PLAYBOOKS}/host-hold.yaml`, null, ports, {
        ...opts, duty: 'hold-out-of-placement', onlyHost: heldHost,
      });
      sweep();
      const held = actor(heldHost);
      const choicesWhileHeld = choices();
      const operatorHold = actor(maintenanceHost);
      const observerBefore = actor(observer);

      reachable.add(heldHost);
      const result = sweep();
      const released = actor(heldHost);
      const after = choices();
      const checks = [
        ['failed probe reserves host', held?.meta.health, 'reserved'],
        ['held host excluded from pool', choicesWhileHeld, [observer]],
        ['missing heartbeat before recovery', held?.state, 'zombie'],
        ['recovery playbook succeeds', result.failed, []],
        ['hold cleared', released?.meta.maintenance, null],
        ['health restored', released?.meta.health, 'healthy'],
        ['pool recomputed', after, [heldHost, observer]],
        ['operator maintenance preserved', actor(maintenanceHost), operatorHold],
        ['unheld observer unchanged', actor(observer), observerBefore],
        ['heartbeat zombie refreshed', released?.state, 'live'],
      ] as const;
      // 12-29: a missed ssh took a healthy server out. host-facts runs on a prescription only, and the disk round, which asks every
      // server every ten minutes, said «held by reach» each time.
      const diskRound = () => runPlaybook(`${PLAYBOOKS}/disk-pressure.yaml`, null, ports, { ...opts, by: 'RUN-DOCTOR', degraded: true, duty: 'disk-pressure' });
      reachable.delete(heldHost);
      runPlaybook(`${PLAYBOOKS}/host-hold.yaml`, null, ports, { ...opts, duty: 'hold-out-of-placement', onlyHost: heldHost });
      diskRound();
      const silent = actor(heldHost)?.meta.health, silentChoices = choices();
      reachable.add(heldHost);
      const round = diskRound();
      const later = [
        ['a server that does not answer stays held in the disk round', silent, 'reserved'],
        ['and gets no work', silentChoices, [observer]],
        ['the disk round ends the hold of a server that answers', [actor(heldHost)?.meta.health, actor(heldHost)?.meta.maintenance], ['healthy', null]],
        ['it is chosen again', choices(), [heldHost, observer]],
        ['no failed step', round.failed, []],
        ['the operator keeps the closed server', actor(maintenanceHost), operatorHold],
      ] as const;
      for (const [check, actual, expected] of [...checks, ...later]) {
        ctx.recorder.event('guardian.reach-check', { check, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          return { ok: false, diff: `${check}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
        }
      }
      return { ok: true };
    },
  },
];
