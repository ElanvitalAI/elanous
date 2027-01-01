import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isPaid, writeHostFacts, type HostProbe } from '../../../guardian-agent/hosts.js';
import { sweepHandDisk, type HandWtAgeAnswer, type HandWtAgeReceipt } from '../../../kit/reap/hand-wt-age.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = new Set(['minim5', 'mbp', 'minih']);
const up = (host: string): HostProbe => ({ host, reachable: true, load1: 1, ncpu: 14, diskFreeMb: 31000 });
const sweep = (hosts: string[], now: Date, path: string, ask: (h: string) => HandWtAgeAnswer | { error: string }) =>
  sweepHandDisk(hosts, {
    isLocal: () => false,
    actorOf: (h) => ({ id: `${isPaid(h) ? 'vm' : 'host'}:${h}`, kind: isPaid(h) ? 'vm' : 'host' }),
    now,
    path,
    ask,
  });
const routed = (path: string, at: Date) =>
  hostsFor('pregate', {
    facts: resolveFacts({
      actors: foldWorld(readResourceLedger(path), at).actors,
      policy: { hosts: { minim5: { roles: ['gate'] }, mbp: { roles: ['gate'] }, minih: { roles: ['gate'] } } },
      now: at,
    }),
    nowMs: +at,
    probe: up,
  })
    .filter((h) => SCENE.has(h))
    .sort();
const meta = (path: string, at: Date, id: string) => foldWorld(readResourceLedger(path), at).actors.find((a) => a.id === id)?.meta ?? {};
const pass = (freeMbAfter: number): HandWtAgeReceipt => ({
  schema: 'hand-wt-age-receipt/1',
  at: '2026-12-05T08:31:00.000Z',
  root: '/Users/x/elanous-hq/hands',
  apply: true,
  mode: 'pressure',
  cutoff: '2026-12-04T20:31:00.000Z',
  freeMbBefore: 116,
  freeMbAfter,
  freedBytes: (freeMbAfter - 116) * 1024 * 1024,
  trees: 41,
  removed: ['t1', 't2', 't3', 't4'],
  salvaged: ['t2'],
  kept: { busy: 2 },
  caches: [],
});
const answer = (freeMbNow: number, last: HandWtAgeReceipt | null): HandWtAgeAnswer => ({
  schema: 'hand-wt-age-answer/1',
  root: '/Users/x/elanous-hq/hands',
  freeMbNow,
  last,
  running: false,
  started: true,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-9D9F8E91B056955C1E65-REST-REMAINING',
    title: 'Macrophage holds a full host out of pregate placement and restores it on disk recovery',
    async run(ctx) {
      const ledgerPath = join(ctx.universeRoot, 'events.jsonl');
      writeFileSync(ledgerPath, '');

      const t0 = new Date('2026-12-05T08:15:00.000Z');
      const t1 = new Date('2026-12-05T08:45:00.000Z');
      const t2 = new Date('2026-12-05T10:15:00.000Z');
      const probes = [up('minim5'), up('mbp'), up('minih')];
      writeHostFacts(probes, t0, ledgerPath);
      assert.deepEqual(routed(ledgerPath, t0), ['mbp', 'minih', 'minim5']);

      // First spawn (with duplicate host input): starts pass without holding, asked once
      const calls: string[] = [];
      const s1 = sweep(['minih', 'minih', 'mbp'], t0, ledgerPath, (h) => {
        calls.push(h);
        return h === 'minih' ? answer(116, null) : answer(80000, null);
      });
      assert.deepEqual(calls, ['minih', 'mbp']);
      assert.deepEqual(
        s1?.map((r) => [r.host, r.status, r.change]),
        [
          ['minih', 'pressure', 'none'],
          ['mbp', 'ok', 'none'],
        ],
      );
      assert.deepEqual(routed(ledgerPath, t0), ['mbp', 'minih', 'minim5']);

      // Second spawn: 9000MB after pass -> reserved and excluded from pregate
      const s2 = sweep(['minih'], t1, ledgerPath, () => answer(9000, pass(9000)));
      assert.deepEqual(
        s2?.map((r) => [r.host, r.status, r.change]),
        [['minih', 'held', 'held']],
      );
      assert.equal(meta(ledgerPath, t1, 'host:minih').health, 'reserved');
      assert.deepEqual(routed(ledgerPath, t1), ['mbp', 'minim5']);

      // Recovery: 31000MB -> hold released and host restored to pregate
      const s3 = sweep(['minih'], t2, ledgerPath, () => answer(31000, pass(31000)));
      assert.deepEqual(
        s3?.map((r) => [r.host, r.status, r.change]),
        [['minih', 'released', 'released']],
      );
      assert.equal(meta(ledgerPath, t2, 'host:minih').diskHold, null);
      writeHostFacts(probes, new Date(t2.getTime() + 60_000), ledgerPath);
      assert.deepEqual(routed(ledgerPath, new Date(t2.getTime() + 60_000)), ['mbp', 'minih', 'minim5']);

      // Also verify the recorded regression file passes on this checkout
      const cwd = resolve(import.meta.dir, '../../../..');
      const result = spawnSync(process.execPath, ['test', 'src/guardian-agent/hand-disk.sim.test.ts'], {
        cwd,
        encoding: 'utf8',
        timeout: 60000,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      assert.equal(result.error, undefined, `hand-disk.sim.test.ts could not run: ${result.error}`);
      assert.equal(result.status, 0, `hand-disk.sim.test.ts failed: ${output}`);
      assert.match(output, /\b4 pass\b/);
      assert.match(output, /\b0 fail\b/);

      ctx.recorder.event('hand-disk-hygiene-verified', { calls: calls.length, testPass: 4 });
      return { ok: true };
    },
  },
];
