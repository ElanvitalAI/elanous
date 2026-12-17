import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFederation } from '../../../els/federation.js';
import { deriveHostsFromWorldLedger } from '../../../els/hosts.js';
import { renderUpdateAllWave, runUpdateAllStep, type UpdateAllGraphPorts } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export async function ledgerRoleWave(stateRoot: string, withPeer: boolean) {
  mkdirSync(stateRoot, { recursive: true });
  const ledgerPath = resourceLedgerPath(stateRoot);
  writeHost({ op: 'add', host: 'gate-vm', by: 'GUARDIAN', reason: 'gate only', addTags: ['role:gate', 'role:hand'] }, { ledgerPath });
  if (withPeer) writeHost({ op: 'add', host: 'peer', by: 'GUARDIAN', reason: 'ELS peer', addTags: ['role:els'] }, { ledgerPath });
  writeFileSync(join(stateRoot, 'federation.yaml'), [
    'version: 1', 'hosts:', '  gate-vm: { ssh: gate-vm }', ...(withPeer ? ['  peer: { ssh: 127.0.0.1 }'] : []),
    'spaces:', '  OP: { coordinator: OP, seats: [OP] }', 'seats:', '  OP: { runtime: shell, host: local, cwd: /tmp, title: OP }',
  ].join('\n'));

  const contacted = new Set<string>();
  const updates: string[] = [];
  const restarts: string[] = [];
  const desired = 'd'.repeat(40);
  const wave = fileWaveIo(stateRoot);
  const ports: UpdateAllGraphPorts = {
    wave, runId: 'ledger-role', now: () => new Date('2026-12-11T00:51:00Z'),
    input: { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: desired },
    liveActor: () => null, incidents: null,
    rail: { open: () => ({ ok: true, id: 'sim-rail' }), close: () => {} },
    deps: sender => ({
      sender, target: () => ({ desired, installed: desired }), seats: () => [],
      now: () => 0, sleep: async () => {},
      list: async () => {
        const fed = createFederation({
          localHost: 'hq', registry: deriveHostsFromWorldLedger({ stateRoot, selfHost: 'hq' }),
          askLocal: async request => {
            if (request.op !== 'ls') restarts.push(request.op);
            return { exitCode: 0, message: '{"workspaces":[],"tabs":[],"panes":[]}' };
          },
          fetchJson: async host => {
            contacted.add(host.name);
            return { status: 200, body: { host: host.name, panes: [
              { ws: 'w', tab: 't', pane: 'p', seat: 'TC', kind: 'eln', state: 'idle', cwd: '/seats/TC' },
            ] } };
          },
        });
        return JSON.parse((await fed.list()).message);
      },
      migrate: async seat => { restarts.push(seat); return { status: 'failed' }; },
      remoteUpdate: async (host, panes) => {
        updates.push(host.name);
        return { result: 'updated', detail: 'installed', requested: 1,
          panes: panes.map(p => ({ tab: p.address, seat: 'TC', result: 'updated' as const, detail: 'migrated' })) };
      },
    }),
  };
  for (const step of ['actor', 'install', 'enumerate', 'remote', 'migrate', 'baton', 'report'] as const) {
    const result = await runUpdateAllStep(step, ports);
    if (result.outcome !== 'ok') break;
  }
  const { rc, stdout } = renderUpdateAllWave(wave.read(), null, stateRoot);
  return { rc, skips: stdout.split('\n').filter(line => line.includes('| skipped |')), contacted: [...contacted], updates, restarts,
    migrated: stdout.includes('| peer:w/t/p | TC | eln | updated | migrated |') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-UPDATE-ALL-LEDGER-ROLE',
  title: 'Skip active hosts without an els URL during update-all',
  async run(ctx) {
    for (const withPeer of [false, true]) {
      const result = await ledgerRoleWave(join(ctx.universeRoot, withPeer ? 'mixed' : 'gate-only'), withPeer);
      ctx.recorder.event('els.update-all', { withPeer, ...result });
      if (result.rc !== 0 || result.skips.length !== 1 || result.skips[0] !== '| gate-vm:* |  | unknown | skipped | no els url |'
        || result.restarts.length || result.contacted.join() !== (withPeer ? 'peer' : '')
        || result.updates.join() !== (withPeer ? 'peer' : '') || result.migrated !== withPeer) {
        return { ok: false, reason: 'unexpected update-all receipt', diff: JSON.stringify(result) };
      }
    }
    return { ok: true };
  },
}];
