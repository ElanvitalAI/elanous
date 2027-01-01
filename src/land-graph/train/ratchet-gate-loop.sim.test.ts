// supervisors/TRAIN-RATCHET-HOST-NOT-ALLOWED-LOOP · 12-20 ledger replay through the live shard command.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFacts } from '../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../kit/resource-facts/host-tags.js';
import { createTrainCheck } from './check.js';
import { ratchetPool, runShard, splitGates, type LivePaths } from './live.js';
import { loadLandChecksPolicy } from '../land-checks-remote.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const cars: Car[] = [{ pr: 7, head: 'abc', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }];
const spot = { host: 'spot-aws-1', spot: true };

async function replay(gates: string[], sameCars = true) {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-gate-'));
  try {
    const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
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
          gates: allowed, signal, resources: { ranked: gates, slots: null,
            facts: facts.hosts.map(f => ({ ...f, ncpu: 32, load1: 0, loadAt: new Date().toISOString(), memAvailGb: 64 })) },
          execute: async (_, args) => {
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

test('recorded host disagreement isolates only the red host until the bench window expires', () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-host-dissent-'));
  const realNow = Date.now;
  try {
    const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
    const at = Date.parse('2026-12-23T11:09:25.148Z');
    Date.now = () => at + 1000;
    const main = '1a3e25a7b51c95b0119e4e5be18ac704e14ece77';
    const carsKey = '[[49475,"03ac785cd6969992c4574d794fd51ec2dbe2f0c1"]]';
    writeFileSync(paths.ledgerFile, [
      { at: '2026-12-23T11:07:37.629Z', event: 'train.shard-attempt', shard: 'ratchet', host: 'aws3', rc: 0, verdict: 'green', carsKey, main },
      { at: '2026-12-23T11:09:25.148Z', event: 'train.shard-attempt', shard: 'ratchet', host: 'aws11', rc: 1, verdict: 'red', carsKey, main },
    ].map(x => JSON.stringify(x)).join('\n') + '\n');
    const hosts = Object.fromEntries(['aaa', 'aws3', 'aws11'].map(host => [host, { roles: ['gate'], health: 'healthy' }]));
    const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: loadHostTagSchema() });
    const config = { ...policy, check: { ...policy.check, hostUnmeasuredBench: { after: 2, windowMin: 45 } } };
    const pool = () => ratchetPool(paths, config, [], facts.hosts, ['aws11', 'aws3']).map(x => x.host);
    expect(pool()).toEqual(['aws3']);
    expect(pool()).toEqual(['aws3']);
    Date.now = () => at + 45 * 60_000;
    expect(pool()).toEqual(['aws11', 'aws3']);
    Date.now = () => at + 45 * 60_000 + 1;
    expect(pool()).toEqual(['aws11', 'aws3']);
  } finally { Date.now = realNow; rmSync(root, { recursive: true, force: true }); }
});

test('ratchet pool reports an unreadable ledger rather than assuming no attempts', () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-unreadable-'));
  try {
    const paths = { stateRoot: root, ledgerFile: root, tools: root, repo: root } as LivePaths;
    expect(() => ratchetPool(paths, policy, [], [], [])).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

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
test('MAIN-STATUS-LIVE-WIRING · the main lane borrows a train gate when its reserved gate is short on memory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-main-lane-'));
  try {
    const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
    const names = ['gate-a', 'gate-b'];
    const hosts = Object.fromEntries(names.map(host => [host, { roles: ['gate'], health: 'healthy' }]));
    const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: loadHostTagSchema() });
    const { main: [reserved], train: [other] } = splitGates(root, names);
    const pool = (lane: 'main' | 'train') => ratchetPool(paths, policy, [], facts.hosts, [reserved!, other!], lane).map(h => h.host);
    expect(pool('main')).toEqual([reserved!, other!]);
    expect(pool('train')).toEqual([other!]);
    const commands: string[] = [];
    const slots = loadLandChecksPolicy().slots ?? null;
    expect(slots).not.toBeNull();
    const result = await runShard(paths, policy, 'ratchet', { host: reserved!, spot: false }, 'main', 'main', [], undefined, undefined, {
      gates: pool('main'), resources: { ranked: [], slots, facts: facts.hosts.map(f => ({ ...f, ncpu: 32, load1: 0,
        loadAt: new Date().toISOString(), memAvailGb: f.host === reserved ? 4 : 64 })) },
      execute: async (_, args) => { commands.push(args[args.indexOf('--hosts') + 1]!); return { rc: 0, out: 'RATCHET_OK' }; },
    });
    expect(commands).toEqual([other!]);
    expect(result.verdict).not.toBe('unmeasured');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('MAIN-STATUS-LIVE-WIRING · a cold gate still backs the main lane when the warm reserved gate is short on memory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-main-cold-'));
  try {
    const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
    const names = ['gate-a', 'gate-b'];
    const hosts = Object.fromEntries(names.map(host => [host, { roles: ['gate'], health: 'healthy' }]));
    const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: loadHostTagSchema() });
    const { main: [reserved], train: [other] } = splitGates(root, names);
    const row = JSON.stringify({ at: new Date().toISOString(), event: 'train.shard-attempt', shard: 'ratchet',
      host: other, carsKey: '[]', verdict: 'unmeasured', sec: 299, rc: 2 });
    writeFileSync(paths.ledgerFile, row + '\n' + row + '\n');
    const config = { ...policy, check: { ...policy.check, hostUnmeasuredBench: { after: 2, windowMin: 45 } } };
    const pool = (lane: 'main' | 'train') => ratchetPool(paths, config, [], facts.hosts, [reserved!, other!], lane).map(h => h.host);
    expect(pool('main')).toEqual([reserved!, other!]);
    const commands: string[] = [];
    const result = await runShard(paths, config, 'ratchet', { host: reserved!, spot: false }, 'main', 'main', [], undefined, undefined, {
      gates: pool('main'), resources: { ranked: [], slots: loadLandChecksPolicy().slots ?? null, facts: facts.hosts.map(f => ({ ...f,
        ncpu: 32, load1: 0, loadAt: new Date().toISOString(), memAvailGb: f.host === reserved ? 4 : 64 })) },
      execute: async (_, args) => { commands.push(args[args.indexOf('--hosts') + 1]!); return { rc: 0, out: 'RATCHET_OK' }; },
    });
    expect(commands).toEqual([other!]);
    expect(result.verdict).not.toBe('unmeasured');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('MAIN-ASKS-THE-FREEST · the check of main goes to the free gate, not to the first name of the alphabet', () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-main-free-'));
  try {
    const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
    const names = ['gate-a', 'gate-b', 'gate-c'];
    const hosts = Object.fromEntries(names.map(host => [host, { roles: ['gate'], health: 'healthy' }]));
    const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: loadHostTagSchema() });
    const pool = (ranked: string[], lane: 'main' | 'train') => ratchetPool(paths, policy, [], facts.hosts, ranked, lane).map(h => h.host);
    expect(splitGates(root, names).main).toEqual(['gate-a']);
    expect(pool(['gate-c', 'gate-b', 'gate-a'], 'main')).toEqual(['gate-c', 'gate-b', 'gate-a']);   // gate-a is busy: the ranking has it last
    expect(pool(['gate-c'], 'main')).toEqual(['gate-c', 'gate-a', 'gate-b']);                      // without a reading: after the ranked ones, never gone
    expect(pool(['gate-a', 'gate-c', 'gate-b'], 'train')).toEqual(['gate-c', 'gate-b']);          // still kept free of the train
  } finally { rmSync(root, { recursive: true, force: true }); }
});
