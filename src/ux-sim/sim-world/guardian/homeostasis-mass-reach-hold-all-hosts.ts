import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeoRoot } from '../../../kit/homeostasis/ledger.js';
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
    id: 'HOMEOSTASIS-MASS-REACH-HOLD-ALL-HOSTS',
    title: 'Guardian preserves placement during observer outages and releases recovered hosts',
    async run(ctx) {
      const hosts = ['sim-gate-a', 'sim-gate-b'];
      const path = resourceLedgerPath(ctx.universeRoot);
      const live = kitPorts(ctx.universeRoot);
      const at = new Date().toISOString();
      recordWorldEvents(hosts.map((host, i) => ({
        event: 'world-actor', at, by: 'sim', actor: {
          id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host,
          meta: { health: 'healthy', roles: ['gate'], priority: i, diskFreeMb: 300_000 },
        },
      })), path);

      const reachable = new Set<string>();
      const ports = {
        ...live,
        hosts: () => live.hosts().filter(h => hosts.includes(h.host)),
        reachable: (host: string) => reachable.has(host),
        diskSpace: () => null,
        card: () => {},
      };
      const sweep = () => runPlaybook(`${PLAYBOOKS}/host-facts.yaml`, null, ports, {
        owner: 'guardian', duty: 'host-facts', by: 'GUARDIAN', degraded: false, forbidArgv: [],
      });
      const choices = () => {
        const facts = resourceFacts({ ledgerPath: path, fresh: true });
        return factGet({ ...facts, hosts: facts.hosts.filter(h => hosts.includes(h.host)) }, 'hosts.pregate', host => ({
          host, reachable: true, load1: 0, ncpu: 16, diskFreeMb: 300_000,
        }));
      };

      // Both hosts are one failed probe away from being held under the old per-host rule.
      live.writeState({ unreachable: { 'sim-gate-a': 2, 'sim-gate-b': 2 }, excluded: [] });
      const ledgerBefore = readFileSync(path, 'utf8');
      sweep();
      const stateAfterOutage = live.readState();
      const choicesAfterOutage = choices();
      const ledgerUnchanged = readFileSync(path, 'utf8') === ledgerBefore;
      const outageLog = readFileSync(join(homeoRoot(ctx.universeRoot), 'emergency.jsonl'), 'utf8')
        .trim().split('\n').map(line => JSON.parse(line)).filter(row => row.kind === 'observer-fault')
        .map(row => row.hosts);

      reachable.add('sim-gate-b');
      sweep();
      const held = live.readState().excluded;
      const choicesWhileHeld = choices();
      // The ordinary host pulse replaces the public note while the maintenance hold is active.
      recordWorldEvents([{
        event: 'world-actor', at: new Date().toISOString(), by: 'sim-pulse', actor: {
          id: 'host:sim-gate-a', kind: 'host', mode: 'owner', meta: { healthNote: 'maintenance window' },
        },
      }], path);
      reachable.add('sim-gate-a');
      sweep();
      const released = live.readState().excluded;
      const maintenance = foldWorld(readResourceLedger(path), new Date()).actors
        .find(actor => actor.id === 'host:sim-gate-a')?.meta.maintenance;
      const checks = [
        ['placement ledger unchanged', ledgerUnchanged, true],
        ['state unchanged', stateAfterOutage, { unreachable: { 'sim-gate-a': 2, 'sim-gate-b': 2 }, excluded: [] }],
        ['observer-fault hosts', outageLog, [['sim-gate-a', 'sim-gate-b']]],
        ['pregate facts after observer outage', choicesAfterOutage, ['sim-gate-a', 'sim-gate-b']],
        ['single dark host held', held, ['sim-gate-a']],
        ['pregate facts while held', choicesWhileHeld, ['sim-gate-b']],
        ['reach recovery with unknown disk clears hold', released, []],
        ['persisted maintenance cleared', maintenance, null],
        ['pregate facts after recovery', choices(), ['sim-gate-a', 'sim-gate-b']],
      ] as const;
      for (const [check, actual, expected] of checks) {
        ctx.recorder.event('guardian.reach-check', { check, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          return { ok: false, diff: `${check}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
        }
      }
      return { ok: true };
    },
  },
];
