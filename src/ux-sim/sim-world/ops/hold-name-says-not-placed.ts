// Synthetic ledger → guardian refresh → the real host list command.
import { join } from 'node:path';
import { Command } from 'commander';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { registerHostDoor } from '../../../cli/host-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOLD-NAME-SAYS-NOT-PLACED',
  title: 'Host list names indefinite holds and timed maintenance',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'holds.jsonl');
    const now = new Date('2026-11-27T10:00:00.000Z');
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    const previousState = process.env.ELANOUS_STATE_DIR;
    process.env.RESOURCE_FACTS_LEDGER = path;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      recordWorldEvents([
        { event: 'world-actor', at: now.toISOString(), by: 'CROWN', actor: {
          id: 'host:elangram', kind: 'host', mode: 'owner', host: 'elangram', registered: true,
          meta: { health: 'reserved', healthNote: 'Waiting for repair', maintenance: { phase: 'maintenance', note: 'Waiting for repair', by: 'CROWN' } },
        } },
        { event: 'world-actor', at: now.toISOString(), by: 'CROWN', actor: {
          id: 'host:webchat-host-seoul-1', kind: 'host', mode: 'owner', host: 'webchat-host-seoul-1', registered: true,
          meta: { health: 'reserved', maintenance: { phase: 'maintenance', windowEnd: '2026-11-27T12:00:00.000Z', by: 'CROWN' } },
        } },
      ], path);
      const humanOpened = readResourceLedger(path).some(event => event.event === 'world-actor' && event.by === 'CROWN'
        && event.actor.id === 'host:webchat-host-seoul-1'
        && JSON.stringify(event.actor.meta?.maintenance) === '{"phase":"maintenance","windowEnd":"2026-11-27T12:00:00.000Z","by":"CROWN"}');
      if (!humanOpened) return simWorldFailure('person-opened maintenance missing from the ledger', 'expected CROWN maintenance event for webchat-host-seoul-1');
      const list = async () => {
        const out: string[] = [];
        const cli = new Command().exitOverride();
        registerHostDoor(cli, { write: s => out.push(s) });
        resetResourceFactsCache();
        await cli.parseAsync(['host', 'list', '--ledger-only'], { from: 'user' });
        return out.join('\n');
      };
      const check = (text: string) => {
        const held = text.split('\n').find(line => line.startsWith('elangram\t')) ?? '';
        const timed = text.split('\n').find(line => line.startsWith('webchat-host-seoul-1\t')) ?? '';
        if (!held.includes('Not placed') || !held.includes('Waiting for repair')) return `indefinite hold: ${held}`;
        if (!timed.includes('Maintenance') || !timed.includes('2026-11-27T12:00:00.000Z')) return `timed maintenance: ${timed}`;
        return null;
      };
      const before = check(await list());
      if (before) return simWorldFailure('host list did not describe the maintenance', before);
      if (writeHostFacts([{ host: 'elangram', reachable: true, load1: 1, ncpu: 18 },
        { host: 'webchat-host-seoul-1', reachable: true, load1: 1, ncpu: 18 }], now, path) !== 2)
        return simWorldFailure('guardian facts were not written', 'expected two written facts');
      const maintained = foldWorld(readResourceLedger(path), now).actors.find(actor => actor.id === 'host:webchat-host-seoul-1');
      if (JSON.stringify(maintained?.meta.maintenance) !== '{"phase":"maintenance","windowEnd":"2026-11-27T12:00:00.000Z","by":"CROWN"}')
        return simWorldFailure('guardian changed the person-opened window', JSON.stringify(maintained?.meta.maintenance));
      const after = check(await list());
      if (after) return simWorldFailure('guardian refresh changed the list', after);
      ctx.recorder.event('guardian.maintenance.reason-preserved', { host: 'elangram' });
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previous;
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      resetResourceFactsCache();
    }
  },
}];
