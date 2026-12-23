// CANARY-PR-WAITS-LIMIT (12-22 19:52): the gating canary of an install had finished its work on msb1. GitHub's shared limit refused the
// draft PR, a second host met the same refusal, and the install went out «not measured».
import { expect, setSystemTime, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { harvestCanary, observeCanary, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from './capsule-e2e-chain.js';
import { git } from './spot-edge-conductor.js';

const limited = (retryAfterMs: number) => Object.assign(Error('PR open failed: API rate limit exceeded'), { retryAfterMs });

// refusals = how many times GitHub refuses the draft, then the closing call, before it answers.
// late = the observing canary's time ends during the last wait. busyMin = how long the work took before the draft; a second harvest asks
// for the same install at the end of the wait. firstHost = the draft fails on the first host after busyMin, and the work goes to another
// host; 'stolen' = another harvest has taken the install by then. denied = the closing call is refused for another reason.
async function canary(refusals: { create: number; close: number; waitMs: number; late?: true; busyMin?: number; denied?: true; firstHost?: 'fails' | 'stolen' }) {
  const root = mkdtempSync(join(tmpdir(), 'canary-limit-'));
  try {
    const devices: CapsuleDevice[] = [];
    await capsule(root, 'implement', 'bash', '', { spot: false, ready: d => devices.push(d) });
    if (refusals.firstHost) await capsule(root, 'implement', 'bash', '', { spot: false, origin: devices[0]!.origin, ready: d => devices.push(d) });
    const d = devices[0]!, sha = git(d.hq, ['rev-parse', 'HEAD']).trim(), left = { ...refusals }, slept: number[] = [];
    for (const { hq } of devices) { git(hq, ['config', 'user.name', 'SimKit']); git(hq, ['config', 'user.email', 'sim@example.invalid']); }
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!open.ok) throw Error(open.reason);
    closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha });
    let branch = '', runs = 0, closed = 0, created = 0, clock = 0, again: unknown = null, second = false;
    const ports: Ports = {
      ...(refusals.firstHost ? { observe: async () => {} } : {}), // the observing ones run elsewhere
      sleep: async ms => {
        slept.push(ms);
        if (refusals.late) await Bun.sleep(ms);
        if (!clock) return;
        setSystemTime(clock += ms);
        if (second || slept.reduce((a, b) => a + b, 0) < refusals.waitMs) return;
        second = true;
        again = await harvestCanary(root, open.id, ports).catch(String);
      },
      facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: devices.map(({ host }) => ({ host, preemptible: false, source: 'ledger', roles: ['hand'],
        readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
        hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 0, ncpu: 8, note: null })) } as unknown as Ports['facts'],
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
      device: host => { const d = devices.find(x => x.host === host)!, first = !!refusals.firstHost && runs === 0; runs++; return { repo: d.hq,
        seams: { ...d.seams, readPr: () => ({ state: 'OPEN', branch, head: git(d.origin, ['rev-parse', branch]).trim(), base: sha, crossRepository: false }) },
        gh: args => {
          if (args[1] === 'list') return '';
          if (args[1] === 'create') {
            if (first) {
              setSystemTime(clock = Date.now() + refusals.busyMin! * 60_000);
              const db = canaryLedger(root);
              try { if (refusals.firstHost === 'stolen') db.query('UPDATE installs SET started=started+1').run(); } finally { db.close(); }
              throw Error('PR open failed: the head is not there yet');
            }
            if (left.create-- > 0) {
              if (refusals.busyMin && !clock) setSystemTime(clock = Date.now() + refusals.busyMin * 60_000);
              throw limited(refusals.waitMs);
            }
            created++;
            branch = args[args.indexOf('--head') + 1]!; return 'https://sim.invalid/pull/7';
          }
          if (refusals.denied) throw Error('PR close failed: Resource not accessible by personal access token (HTTP 403)');
          if (left.close-- > 0) throw limited(refusals.waitMs);
          closed++; return '';
        } }; },
    };
    if (refusals.late) {
      const policy = parse(readFileSync(new URL('../../../../graphs/policies/fleet-canary.yaml', import.meta.url), 'utf8'));
      const row = await observeCanary(root, sha, d.host, 2, { ...ports, canaryPolicy: stringify({ ...policy, observe_min: 0.1 }) }, Promise.resolve());
      await Bun.sleep(refusals.waitMs + 2000); // the abandoned work wakes up
      return { stage: row.stage, reason: row.reason, detail: row.detail, rows: 1, runs, closed, created, again, waited: 0 };
    }
    const harvest = await harvestCanary(root, open.id, ports).catch(String);
    if (refusals.firstHost === 'stolen') return { stage: '', reason: '', detail: harvest, rows: 0, runs, closed, created, again, waited: 0 };
    const db = canaryLedger(root);
    try {
      const all = db.query('SELECT row FROM results').values() as [string][], row = JSON.parse(all[0]![0]);
      return { stage: row.stage, reason: row.reason, detail: row.detail as string, rows: all.length, runs, closed, created, again, waited: slept.reduce((a, b) => a + b, 0) };
    } finally { db.close(); }
  } finally { setSystemTime(); rmSync(root, { recursive: true, force: true }); }
}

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
  const r = await canary({ create: 1, close: 0, waitMs: 9000, late: true });
  expect([r.reason, r.created]).toEqual(['observe/late', 0]);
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
      const wait = () => { try { canaryGh(${JSON.stringify(root)}, 10000, ['pr','close','7']); return null; } catch (e) { return e.retryAfterMs ?? 0; } };
      console.log(JSON.stringify([wait(), wait()]));`],
      { encoding: 'utf8', env: { ...process.env, PATH: bin + delimiter + process.env.PATH, ELN_GH_REAL: join(bin, 'gh'), ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    const waits = JSON.parse(child.stdout.trim().split('\n').at(-1)!) as number[];
    expect(waits.length).toBe(2);
    for (const ms of waits) { expect(ms).toBeGreaterThan(least); expect(ms).toBeLessThan(most); }
    expect(readFileSync(join(root, 'calls'), 'utf8').split('\n').filter(l => l === 'pr close').length).toBe(1); // the second never left (`api -i` reads the second REST counter)
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
