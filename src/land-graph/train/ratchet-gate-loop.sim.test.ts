// supervisors/TRAIN-RATCHET-HOST-NOT-ALLOWED-LOOP · 12-20 ledger replay through the live shard command.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFacts } from '../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../kit/resource-facts/host-tags.js';
import { createTrainCheck } from './check.js';
import { ratchetPool, runShard, type LivePaths } from './live.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const cars: Car[] = [{ pr: 7, head: 'abc', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }];
const spot = { host: 'spot-aws-1', spot: true };

async function replay(gates: string[], sameCars = true) {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-gate-'));
  try {
    const paths = { ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
    const hosts = Object.fromEntries([spot.host, 'minih', ...gates].map(host =>
      [host, { roles: [gates.includes(host) ? 'gate' : 'test'], health: 'healthy' }]));
    const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: loadHostTagSchema() });
    const row = JSON.stringify({ at: new Date().toISOString(), event: 'train.shard-attempt', shard: 'ratchet',
      host: 'msb1', carsKey: JSON.stringify([[7, sameCars ? 'abc' : 'old']]), verdict: 'unmeasured', sec: 600, rc: 2 });
    writeFileSync(paths.ledgerFile, row + '\n' + row + '\n');
    const config = { ...policy, check: { ...policy.check, shards: ['ratchet' as const], hostUnmeasuredBench: { after: 2, windowMin: 30 } } };
    const commands: string[] = [];
    const events: Record<string, unknown>[] = [];
    const check = createTrainCheck({
      now: Date.now, ledger: e => events.push(e), check: async () => { throw Error('unexpected combined check'); },
      shards: {
        pool: async () => [spot, { host: 'minih', spot: false }],
        ratchetPool: cs => ratchetPool(paths, config, cs, facts.hosts, [spot.host, 'minih']),
        run: (kind, host, commit, main, cs, signal, allowed) => runShard(paths, config, kind, host, commit, main, cs, undefined, undefined, {
          gates: allowed, signal, execute: async (_, args) => {
            commands.push(args[args.indexOf('--hosts') + 1]!);
            return { rc: 2, out: 'wall-timeout-600s' };
          },
        }),
      },
    }, config);
    const result = await check('commit', 'main', cars, false);
    const ledger = readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    return { commands, result, events, waiver: ledger.find(e => e.event === 'train.ratchet-gate-exclusion-waived') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('E1/U1 · two msb1 timeouts and warm spots keep only the unranked gate', async () => {
  const { commands, events, waiver } = await replay(['msb1']);
  expect(commands).toEqual(['msb1']);
  expect(waiver).toMatchObject({ hosts: ['msb1'], cars: [7] });
  expect(events.some(e => e.event === 'train.shard-rehost')).toBeFalse();
  expect(events.find(e => e.event === 'train.shard')?.host).toBe('msb1');
});
test('cold alone cannot remove the last gate, but another warm gate wins', async () => {
  expect((await replay(['msb1'], false)).commands).toEqual(['msb1']);
  const { commands, waiver } = await replay(['msb1', 'gate2']);
  expect(commands).toEqual(['gate2']);
  expect(waiver).toBeUndefined();
});
test('E2 · zero gates yields one stable result without dispatch or rehost', async () => {
  const { commands, events, result, waiver } = await replay([]);
  expect(commands).toEqual([]);
  expect(events.filter(e => e.event === 'train.shard')).toHaveLength(1);
  expect(result).toEqual({ verdict: 'unmeasured', detail: 'ratchet: no gate host', signature: 'ratchet:no-gate-host' });
  expect(waiver).toBeUndefined();
});
