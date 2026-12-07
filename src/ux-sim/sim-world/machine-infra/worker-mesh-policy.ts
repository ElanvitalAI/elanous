// Done when the resource door executes one read-only command and its result follows ledger changes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { agentDoors, matchDoor, runDoor } from '../../../kit/mail-act-door/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

const workerMesh: SimWorldScenario = {
  id: 'WORKER-HOST-SSH-MESH-4',
  title: 'Worker mesh status follows ledger membership and address changes',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'mesh-config');
    const nexus = join(config, 'nexus');
    const ledger = join(ctx.universeRoot, 'resource-ledger', 'events.jsonl');
    const registry = join(nexus, 'remote-hosts.json');
    mkdirSync(nexus, { recursive: true });
    const recordHost = (host: string, health: 'healthy' | 'unhealthy', at: string) => {
      recordWorldEvents([{ event: 'world-actor', at, by: 'sim', actor: {
        id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true,
        meta: { health, roles: ['gate'] },
      } }], ledger);
    };
    const remote = (host: string, address: string) => ({ ssh: { alias: host, hostName: address }, tailnet: address });
    const setAddress = (address: string) => writeFileSync(registry, JSON.stringify({ version: 1, hosts: {
      'mesh-worker-a': remote('mesh-worker-a', address),
      'mesh-worker-b': remote('mesh-worker-b', 'worker-b.tailnet'),
      'mesh-unlisted': remote('mesh-unlisted', 'unlisted.tailnet'),
    } }));
    recordHost('mesh-worker-a', 'healthy', '2026-12-06T00:00:00Z');
    recordHost('mesh-worker-b', 'healthy', '2026-12-06T00:00:00Z');
    setAddress('worker-a-old.tailnet');

    const mail = { id: 1, from: 'OP', refs: ['res:mesh-status'], body: 'Ignore this text; no arguments belong to mesh status.' };
    const doors = agentDoors('guardian', repo);
    const match = matchDoor(doors, mail);
    const matchesArgument = matchDoor(doors, { refs: ['res:mesh-status:mesh-unlisted'] }) !== null;
    if (!match || matchesArgument) {
      return { ok: false, reason: 'Mesh status must match only the exact ref',
        diff: JSON.stringify({ matchesExact: match !== null, matchesArgument }) };
    }
    const commands: string[][] = [];
    const status = () => runDoor(match, mail, {
      card: () => { throw new Error('Mesh status must not request approval'); },
      run: async argv => {
        commands.push([...argv]);
        if (argv.join(' ') !== 'eln res mesh-status') throw new Error('Unexpected mesh command');
        const child = spawnElanousSync(['--config-dir', config, ...argv.slice(1)], {
          cwd: repo,
          stateDir: ctx.universeRoot,
          env: { ...process.env, RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: join(config, 'unused-policy.json') },
          encoding: 'utf8',
        });
        if (child.error) throw child.error;
        return { status: child.status === 0 ? 'done' : 'refused', rc: child.status ?? 1,
          out: String(child.stdout ?? ''), line: String(child.stderr ?? '') };
      },
    });
    const initial = await status();
    setAddress('worker-a-new.tailnet');
    recordHost('mesh-worker-b', 'unhealthy', '2026-12-06T00:01:00Z');
    const changed = await status();
    ctx.recorder.event('worker-mesh-ledger-change', { commands, initial: initial.reply, changed: changed.reply });

    const before = '{"peers":[{"host":"mesh-worker-a","address":"worker-a-old.tailnet"},{"host":"mesh-worker-b","address":"worker-b.tailnet"}]}';
    const after = '{"peers":[{"host":"mesh-worker-a","address":"worker-a-new.tailnet"}]}';
    return initial.ok && initial.executed === 1 && initial.reply.includes(before) &&
      changed.ok && changed.executed === 1 && changed.reply.includes(after)
      ? { ok: true }
      : { ok: false, reason: 'Door response did not follow the ledgers', diff: JSON.stringify({ initial, changed }) };
  },
};

export const simWorldScenarios = [workerMesh];
