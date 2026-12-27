// PROMISE-KEPT-CLEAR-SUITE-LARGE-HOST — Full-suite shards run only on 64GB+ fixed servers or spot hosts, excluding 64GB Macs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearHosts, clearNode, type Piece } from '../../../land-graph/train/clear-sweep.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-CLEAR-SUITE-LARGE-HOST',
    title: 'Full-suite shards run only on 64GB+ fixed servers or spot hosts, excluding 64GB Macs',
    async run(ctx) {
      const facts = [
        { host: 'mac-64gb', tags: ['os:macos', 'billing:owned'], guardian: { capacity: { memGb: 64 } } },
        { host: 'mac-paid-64gb', paid: true, tags: ['os:macos', 'billing:fixed'], guardian: { capacity: { memGb: 64 } } },
        { host: 'small-mac', tags: ['os:macos', 'billing:owned'], guardian: { capacity: { memGb: 32 } } },
        { host: 'owned-linux-64gb', tags: ['os:linux', 'billing:owned'], guardian: { capacity: { memGb: 64 } } },
        { host: 'small-server', paid: true, tags: ['os:linux', 'billing:fixed'], guardian: { capacity: { memGb: 32 } } },
        { host: 'small-spot', preemptible: true, tags: ['os:linux', 'billing:spot'], spotProfile: { tailnetIp: null, ramGiB: 32 } },
        { host: 'large-server', paid: true, tags: ['os:linux', 'billing:fixed'], guardian: { capacity: { memGb: 128 } } },
        { host: 'large-spot', preemptible: true, tags: ['os:linux', 'billing:spot'], spotProfile: { tailnetIp: null, ramGiB: 64 } },
        { host: 'unknown', guardian: {} },
      ] as unknown as HostFact[];

      const landDir = join(ctx.universeRoot, 'land-graph');
      mkdirSync(landDir, { recursive: true });
      const runFile = join(landDir, 'clear-run.json');
      const now = new Date('2026-12-25T00:00:00.000Z');

      const writeQueuedRun = () => {
        const pieces: Piece[] = Array.from({ length: 3 }, (_, index) => ({
          check: 'suite',
          index,
          of: 3,
          state: 'queued',
          tries: 0,
        }));
        writeFileSync(runFile, JSON.stringify({
          at: now.toISOString(),
          main: 'abc123',
          batch: { outcome: 'ok', main: 'abc123' },
          pieces,
        }));
      };

      const launched: Array<{ index: number; host: string }> = [];
      let available = [
        'mac-64gb',
        'mac-paid-64gb',
        'small-mac',
        'owned-linux-64gb',
        'small-server',
        'small-spot',
        'large-server',
        'large-spot',
        'unknown',
      ];

      const ports = {
        pin: () => 'abc123',
        hosts: (p: Piece, main: string) => clearHosts(p, main, { placement: () => available, facts: () => facts }),
        launch: (p: Piece) => {
          launched.push({ index: p.index, host: p.host! });
          return { state: 'running' as const };
        },
        poll: () => ({ kind: 'pending' as const, why: 'running' }),
        collected: () => {},
        alarm: () => {},
        judge: async () => ({ outcome: 'ok', signed: undefined, why: '' }),
      };

      // 1. Mixed Mac/server host list through shipped clearNode('checks') entry
      writeQueuedRun();
      const first = await clearNode('checks', { input: { vars: { stateRoot: ctx.universeRoot } }, outputs: {} }, ports, now);
      ctx.recorder.event('mixed-placement', { first, launched });

      if (first.outcome !== 'pending') {
        return simWorldFailure(`Expected pending outcome after launching suite shards, got ${JSON.stringify(first)}`, 'clearNode outcome mismatch');
      }
      if (launched.length !== 3) {
        return simWorldFailure(`Expected 3 launched suite shards, got ${launched.length}: ${JSON.stringify(launched)}`, 'shard launch count mismatch');
      }
      const forbidden = launched.filter(l => !['large-server', 'large-spot'].includes(l.host));
      if (forbidden.length > 0) {
        return simWorldFailure(`Suite shards placed on ineligible hosts (Mac/owned/small/unknown): ${JSON.stringify(forbidden)}`, 'ineligible host placed');
      }

      // 2. Repeated clearNode('checks') on running shards does not re-launch
      const second = await clearNode('checks', { input: { vars: { stateRoot: ctx.universeRoot } }, outputs: {} }, ports, now);
      if (second.outcome !== 'pending' || launched.length !== 3) {
        return simWorldFailure(`Expected repeated checks tick to keep 3 running shards without re-launching, got ${launched.length}`, 'duplicate launch on repeat');
      }

      // 3. When only Macs (even 64 GB), owned Linux, small servers/spots, or unknown hosts exist, all shards wait
      available = ['mac-64gb', 'mac-paid-64gb', 'small-mac', 'owned-linux-64gb', 'small-server', 'small-spot', 'unknown'];
      writeQueuedRun();
      const waiting = await clearNode('checks', { input: { vars: { stateRoot: ctx.universeRoot } }, outputs: {} }, ports, now);
      const savedRun = JSON.parse(readFileSync(runFile, 'utf8')) as { pieces: Piece[] };
      ctx.recorder.event('wait-when-no-eligible', { waiting, states: savedRun.pieces.map(p => p.state), launchedCount: launched.length });

      if (launched.length !== 3 || savedRun.pieces.some(p => p.state !== 'queued')) {
        return simWorldFailure(`Expected suite shards to wait in queued state when no 64GB+ fixed/spot server exists; launched=${JSON.stringify(launched)}`, 'failed to wait');
      }

      return { ok: true };
    },
  },
];
