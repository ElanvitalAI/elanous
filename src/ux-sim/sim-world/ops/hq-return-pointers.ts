import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { runHqReturnPointers } from '../../../hq/return-pointers-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-RETURN-POINTERS',
  title: 'HQ handback verifies persisted pointers and remote hand visibility',
  async run(ctx) {
    const run = async (fault: 'none' | 'remote-read' | 'write') => {
      const root = join(ctx.universeRoot, fault);
      const remoteConfig = join(root, 'remote.json');
      const holder = 'office-hq';
      const previous = 'temporary-hq';
      const peers = ['hand-a', 'hand-b', 'hand-c', 'hand-d'];
      const handSpace = 'HND';
      mkdirSync(join(root, 'els'), { recursive: true });
      writeFileSync(join(root, 'federation.yaml'), stringify({
        version: 1, hosts: Object.fromEntries([holder, previous, ...peers].map(host => [host, { ssh: host }])),
        hq: { authorityLocation: previous },
        spaces: { [handSpace]: { coordinator: 'HAND', seats: ['HAND'] } },
        seats: { HAND: { remote: { allowed: true }, host: peers[0], cwd: '/tmp', runtime: 'shell', title: 'Hand' } },
      }));
      writeFileSync(join(root, 'config.json'), JSON.stringify({
        llm: { codexTokenOwnerHost: previous }, hq: { tailnetDomain: 'test.ts.net' },
      }));
      writeFileSync(join(root, 'els', 'hosts.json'), '{"hosts":[]}');
      writeFileSync(remoteConfig, JSON.stringify({ taskAgent: { parentHost: [{ host: previous, cwd: '/tmp' }] } }));
      const list: NonNullable<Parameters<typeof runHqReturnPointers>[0]['list']> = async registry => ({
        exitCode: 0,
        message: JSON.stringify({ panes: registry.hosts.map(host => ({
          address: `${host.name}:w1/t1/p1`, workspace: 'remote-workspace', reach: 'up', seat: 'HAND',
        })) }),
      });
      const input = { configDir: root, stateRoot: root, remoteConfig, previous, peers, handSpace, list, leaseHeld: () => true, readLeaseHolder: () => holder,
        hands: { home: handSpace, isHand: (seat: string) => seat === 'HAND' } };
      if (fault === 'write') {
        // A failed lease check at the remote write boundary also simulates a write interrupted after local changes.
        input.leaseHeld = () => JSON.parse(readFileSync(join(root, 'els', 'hosts.json'), 'utf8')).hosts.length === 0;
      }
      let result = await runHqReturnPointers({ ...input, apply: true });
      if (fault === 'remote-read') {
        if (!result.ok) return false;
        renameSync(remoteConfig, join(root, 'unreachable.json'));
        result = await runHqReturnPointers({ ...input, apply: false });
      }
      ctx.recorder.event('hq.return-pointers', { fault, ...result });
      if (fault === 'none') return result.ok && result.lines.every(line => !line.includes(previous));
      if (fault === 'remote-read') return !result.ok && result.lines.includes('taskAgent.parentHost[0]=unavailable');
      return !result.ok && result.lines.includes(`taskAgent.parentHost[0]="${previous}" (mismatch)`);
    };
    for (const fault of ['none', 'remote-read', 'write'] as const) {
      ctx.recorder.step(fault);
      if (!await run(fault)) return { ok: false, reason: "Return receipt mismatch", diff: `Unexpected return receipt for ${fault}` };
    }
    return { ok: true };
  },
}];
