import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { canary } from './canary-pr-waits-limit-walk.js';

test('a canary whose PR meets the limit waits, opens it, and passes without doing the work again', async () => {
  const r = await canary({ create: 2, close: 1, waitMs: 240_000 });
  expect([r.stage, r.reason, r.runs, r.closed, r.waited]).toEqual(['S10', 'ok', 1, 1, 720_000]);
}, 120_000);

test('a limit that outlasts the wait is named, and a draft it leaves open does not fail finished work', async () => {
  const r = await canary({ create: 99, close: 0, waitMs: 900_000 });
  expect([r.reason, r.waited]).toEqual(['pr/open-failed', 900_000]);
  expect(r.detail).toContain("not measured, GitHub's limit outlasted the wait");
  const c = await canary({ create: 0, close: 99, waitMs: 900_000 });
  expect([c.stage, c.reason, c.closed]).toEqual(['S10', 'ok', 0]);
}, 240_000);

test('an observing canary whose time ends during the wait opens no draft afterwards', async () => {
  const r = await canary({ create: 1, close: 0, waitMs: 30000, late: true });
  expect([r.reason, r.created, r.remainingRefusals]).toEqual(['observe/late', 0, 0]);
  expect(r.waited).toBeTruthy();
}, 120_000);

test('a second harvest does not take over when the work, the slow calls after it and the wait for GitHub outlast one lease', async () => {
  const r = await canary({ create: 1, close: 0, waitMs: 900_000, busyMin: loadFleetBatchPolicy().goalTimeoutMin + 10 });
  expect([r.stage, r.reason, r.runs, r.created, r.rows]).toEqual(['S10', 'ok', 1, 1, 1]);
  expect(r.again).toContain('Canary harvest incomplete');
}, 120_000);

test('the retry on another host renews the lease, and starts nothing once another harvest has taken over', async () => {
  const busyMin = loadFleetBatchPolicy().goalTimeoutMin + 10;
  const r = await canary({ create: 1, close: 0, waitMs: 900_000, busyMin, firstHost: 'fails' });
  expect([r.stage, r.reason, r.runs, r.created]).toEqual(['S10', 'ok', 2, 1]);
  expect(r.again).toContain('Canary harvest incomplete');
  const s = await canary({ create: 0, close: 0, waitMs: 0, busyMin, firstHost: 'stolen' });
  expect([s.runs, s.created]).toEqual([1, 0]);
  expect(s.detail).toContain('Canary harvest lease lost');
}, 240_000);

test('a draft that cannot be closed for another reason still fails the canary', async () => {
  const r = await canary({ create: 0, close: 0, waitMs: 0, denied: true });
  expect(r.reason).toBe('harvest/receipt-unparsed');
}, 120_000);

test('a refusal that is not the limit is not one because another caller hit the limit meanwhile', () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-deny-')), bin = join(root, 'bin'), state = join(root, 'state');
  try {
    mkdirSync(bin); mkdirSync(join(state, 'gh-governor'), { recursive: true });
    const now = Date.now(), cooldown = JSON.stringify({ until: now + 600_000, at: now, durationSec: 600, reason: 'gh: API rate limit exceeded', hits: 1, firstHitBy: 'sim', firstHitAt: now });
    writeFileSync(join(bin, 'gh'), `#!/bin/sh
echo '${cooldown}' > '${state}/gh-governor/cooldown.json'
echo 'Resource not accessible by personal access token (HTTP 403)' >&2
exit 1
`);
    chmodSync(join(bin, 'gh'), 0o755);
    const child = spawnSync(process.execPath, ['-e', `import { canaryGh } from ${JSON.stringify(join(import.meta.dir, '../../../worker/fleet-canary.ts'))};
      const ask = () => { try { canaryGh(${JSON.stringify(root)}, 10000, ['pr','close','7']); return null; } catch (e) { return [e.message, e.retryAfterMs ?? 0]; } };
      console.log(JSON.stringify([ask(), ask()]));`],
      { encoding: 'utf8', env: { ...process.env, PATH: bin + delimiter + process.env.PATH, ELN_GH_REAL: join(bin, 'gh'), ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    const [denied, held] = JSON.parse(child.stdout.trim().split('\n').at(-1)!) as [string, number][];
    expect(denied![0]).toContain('Resource not accessible');
    expect(denied![1]).toBe(0);
    expect(held![1]).toBeGreaterThan(500_000); // the cooldown was really there: the next call was held
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

// remaining = what GitHub's counter shows after the refusal: some left is the burst limit, none is the hourly quota.
test.each([[1800, 5_000, 16_000], [0, 1_000_000, 3_700_000]])('the live door says how long to wait, for GitHub\'s own refusal and for a call held before it leaves (%i left)', (remaining, least, most) => {
  const root = mkdtempSync(join(tmpdir(), 'canary-gh-')), bin = join(root, 'bin'), state = join(root, 'state');
  try {
    mkdirSync(bin); mkdirSync(state);
    const counter = { limit: 5000, remaining, reset: Math.floor(Date.now() / 1000) + 1800 };
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nif [ "$2" = rate_limit ]; then echo '${JSON.stringify({ resources: { core: counter, graphql: counter } })}'; exit 0; fi
echo "$1 $2" >> '${root}/calls'\necho 'gh: API rate limit exceeded for user ID 1 (HTTP 403)' >&2\nexit 1\n`);
    chmodSync(join(bin, 'gh'), 0o755);
    const child = spawnSync(process.execPath, ['-e', `import { canaryGh } from ${JSON.stringify(join(import.meta.dir, '../../../worker/fleet-canary.ts'))};
      let now = Date.now(); Date.now = () => now++;
      const wait = () => { try { canaryGh(${JSON.stringify(root)}, 10000, ['pr','close','7']); return null; } catch (e) { return e.retryAfterMs ?? 0; } };
      console.log(JSON.stringify([wait(), wait()]));`],
      { encoding: 'utf8', env: { ...process.env, PATH: bin + delimiter + process.env.PATH, ELN_GH_REAL: join(bin, 'gh'), ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    const waits = JSON.parse(child.stdout.trim().split('\n').at(-1)!) as number[];
    expect(waits.length).toBe(2);
    for (const ms of waits) { expect(ms).toBeGreaterThan(least); expect(ms).toBeLessThan(most); }
    expect(readFileSync(join(root, 'calls'), 'utf8').split('\n').filter(l => l === 'pr close').length).toBe(1); // the second never left (`api -i` reads the second REST counter)
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
