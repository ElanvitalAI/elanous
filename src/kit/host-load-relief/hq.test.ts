// HQ-LOAD-WATCH-HEALS — origins of the load, the policy's reader and what the OP tick says with them.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hqReliefStatePath, loadHqReliefPolicy, maySpace, measureOrigins, parseHqReliefPolicy, readHqRelief, runHqLoadRelief } from './hq.js';

const table = (sec: number) => [
  '10 1 00:01.00 /usr/bin/bun /x/bin/elanous.mjs loop trigger run-launch 0a1b2c3d-0000 --x', `11 10 0:0${sec}.50 /usr/bin/git pack-objects`,
  '20 1 00:01.00 bun /x/holder-main.ts --title OP desk --env KEY=sim-word', `21 20 1-00:00:0${sec} node`,
  `30 1 0:0${sec}.00 python3 /tmp/s/pool.py --token sim-word`, `40 1 0:0${sec}.00 bun /x/bin/elanous.mjs --config-dir /tmp/sim-word land train`,
  ...(sec > 1 ? ['50 1 0:09.00 /bin/sort sim-word'] : []),
].join('\n');

test('a process counts for its nearest trigger, session or script; days are read; no argument is kept', () => {
  const got = measureOrigins([table(1), table(4)], id => (id === '0a1b2c3d-0000' ? 'repo-pack-maint' : null), 10);
  expect(got).toEqual([{ name: 'sort', cpuSec: 9, starts: 1 }, { name: 'elanous.mjs land train', cpuSec: 3, starts: 0 }, { name: 'pool.py', cpuSec: 3, starts: 0 },
    { name: 'session OP desk', cpuSec: 3, starts: 0 }, { name: 'trigger repo-pack-maint', cpuSec: 3, starts: 0 }]);
  expect(JSON.stringify(got)).not.toContain('sim-word');
  expect(measureOrigins([table(1), null], () => null, 10)).toBeNull();
});

test('reused pid with a different command counts the new process CPU and start', () => {
  expect(measureOrigins(['42 1 00:01.00 python3 /tmp/old.py', '42 1 00:04.00 python3 /tmp/new.py'], () => null, 8))
    .toEqual([{ name: 'new.py', cpuSec: 4, starts: 1 }]);
});

test('the shipped lists hold nothing that lands, places, reviews, releases or supervises', () => {
  const { steps, relief } = loadHqReliefPolicy(), all = [...steps.rest.graphs, ...steps.space.graphs];
  for (const id of ['land-graph', 'landing-repair', 'fleet-conductor', 'fleet-ship', 'fleet-refill', 'review-loop-agent', 'green-command', 'latest-refresh', 'release-rocket', 'rail-watch', 'guardian',
    'guardian-spot-workers', 'op-ceo-tick', 'judge-butler', 'vm-roster', 'hq-backup-chain-full', 'cron-hq-survival-backup-t1-d017', 'steward-mail']) expect([id, maySpace(all, id)]).toEqual([id, false]);
  expect(maySpace(all, 'cron-wt-hygiene-run-26f5')).toBe(true);
  expect(relief.recoverLoadPerCpu).toBeLessThan(relief.overLoadPerCpu);
  expect(() => parseHqReliefPolicy({ hq: { rest_graphs: ['*'] } })).toThrow();
});

test('an unread load or table does nothing and says so; a broken state file holds nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-relief-'));
  try {
    const rows: { action?: string }[] = [], policy = loadHqReliefPolicy();
    const organ = { observe: () => null, registry: () => [], kill: () => ({ killed: [], skipped: [] }), card: () => 1, record: (r: { action?: string }) => { rows.push(r); } };
    const pass = (min: number, load: { load5: number; ncpu: number } | null) => runHqLoadRelief({ stateRoot: root, host: 'hq', nowMs: min * 60_000, policy },
      { load: () => load, table: () => null, sleep: () => {}, graphOf: () => null, started: () => ['vm-roster'], organ }).hosts[0]!.status;
    expect([pass(0, null), pass(15, { load5: 90, ncpu: 18 }), pass(30, { load5: 90, ncpu: 18 })]).toEqual(['unmeasured', 'unmeasured', 'unmeasured']);
    expect(rows.map(r => r.action)).toEqual(['observe-failed', 'observe-failed', 'observe-failed']);
    mkdirSync(dirname(hqReliefStatePath(root)), { recursive: true }); writeFileSync(hqReliefStatePath(root), '{');
    expect(readHqRelief(root, 0).spacedMs.size).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
