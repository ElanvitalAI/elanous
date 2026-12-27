import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy } from '../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { fencedRetirement, sanityTick } from './host-sanity.js';
import { retireInProcess } from './host-sanity-retire-process.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

test('merged host-check replay executes both refusal and hung-worker paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sanity-merged-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy',
      only: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12231739-4E9490F3-2612270032', stateRoot: root,
      runId: 'merged-host-check', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]?.verdict).toBe('pass');
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('merged AWS host-check replay preserves both sides', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sanity-merged-aws-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy',
      only: 'HEAL-FIX-HOST-CHECK-OF-SPOT-AWS-12260459-3889FA38-2612262257-REST-REMAINING', stateRoot: root,
      runId: 'merged-aws-host-check', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]?.verdict).toBe('pass');
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

async function fixture(run: (f: { root: string; ledger: string; now: Date; census: (running: boolean) => void }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'sanity-retirement-'));
  const ledger = resourceLedgerPath(root), now = new Date();
  try {
    recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
      id: 'host:spot-a', host: 'spot-a', kind: 'host', mode: 'owner', registered: true, declaredState: 'off',
      meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
    } }], ledger);
    const dir = join(root, 'host-registry/reconcile');
    mkdirSync(dir, { recursive: true });
    const census = (running: boolean) => writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(),
      measured: ['gcp'], unavailable: [], matches: running ? [{ host: 'spot-a', provider: 'gcp', id: 'instance-a', state: 'RUNNING' }] : [],
      drift: running ? [{ kind: 'retired-still-running', host: 'spot-a', provider: 'gcp' }] : [] }));
    census(true);
    await run({ root, ledger, now, census });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const opts = (root: string, ledger: string, now: Date) => ({ root, ledger, now, apply: true,
  io: { stateRoot: root, policy: loadIncidentPolicy().policy! },
  federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }), panes: () => [] });
const journal = (root: string) => JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8'));

test('retirement fence retries failure and consumes a successful receipt only once', () => fixture(async ({ root }) => {
  const dir = join(root, 'host-registry');
  let calls = 0;
  const retire = async () => {
    calls++;
    if (calls === 1) throw Error('provider unavailable');
  };
  await expect(fencedRetirement(dir, 'instance-a', 'spot-a', 'gcp', 'instance-a', retire)).rejects.toThrow('provider unavailable');
  expect(calls).toBe(1);
  await fencedRetirement(dir, 'instance-a', 'spot-a', 'gcp', 'instance-a', retire);
  await fencedRetirement(dir, 'instance-a', 'spot-a', 'gcp', 'instance-a', retire);
  expect(calls).toBe(2);
}));

test('cut source reading reports the incomplete list and retires nothing', () => fixture(async ({ root, ledger, now }) => {
  let calls = 0;
  // not-policy: a tiny synthetic budget makes the reading deadline observable in this case.
  const budgetMs = 10; // source: #57539, a short reading time for this case
  const result = await sanityTick({ ...opts(root, ledger, now), budgetMs, federation: () => {
    const until = Date.now() + budgetMs * 2;
    while (Date.now() < until) { /* a slow synchronous source */ }
    return { hosts: [], seats: {}, path: root };
  }, retire: async () => { calls++; } });
  expect(calls).toBe(0);
  expect(result.unknown.join(' ')).toContain('incomplete list; no servers retired');
  expect(JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8')).readingCut).toBe(true);
}));

test('a timed out retirement stays fenced and late success is consumed without a duplicate', () => fixture(async ({ root, ledger, now }) => {
  let started!: () => void, finish!: () => void, calls = 0;
  const began = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const retire = async () => { calls++; started(); await gate; };
  const budgetMs = 1000; // source: #57539, a short reading time for this case
  const options = { ...opts(root, ledger, now), budgetMs, retire };
  const tick = sanityTick(options);
  await Promise.race([began, tick.then(() => { throw Error('retirement did not start'); })]);
  expect(journal(root).pending).toMatchObject([{ host: 'spot-a', instance: 'instance-a' }]);
  expect(journal(root).pending).toMatchObject([{ host: 'spot-a', uncertain: true }]);
  expect((await tick).errors).toEqual(['spot-a: Error: retire(over budget)']);
  const second = await sanityTick(options);
  expect(second.errors.join()).toContain('acquireLockAsync: timed out');
  expect(calls).toBe(1);
  finish();
  await new Promise(resolve => setTimeout(resolve, 20));
  const third = await sanityTick(options);
  expect(third.errors).toEqual([]);
  expect(calls).toBe(1);
  expect(journal(root).pending).toEqual([]);
  expect(journal(root).done).toHaveLength(1);
}));

test('a killed retirement holder is recovered in the very next round', () => fixture(async ({ root, ledger, now }) => {
  const marker = join(root, 'started');
  const script = `import { sanityTick } from ${JSON.stringify(new URL('./host-sanity.ts', import.meta.url).href)};
import { loadIncidentPolicy } from ${JSON.stringify(new URL('../kit/incident/index.ts', import.meta.url).href)};
import { writeFileSync } from 'node:fs';
await sanityTick({root: ${JSON.stringify(root)}, ledger: ${JSON.stringify(ledger)}, now: new Date(${JSON.stringify(now.toISOString())}), apply:true,
  io:{stateRoot:${JSON.stringify(root)},policy:loadIncidentPolicy().policy!}, panes:()=>[],
  federation:()=>({hosts:[],seats:{},path:${JSON.stringify(root)}}),
  retire:async()=>{ writeFileSync(${JSON.stringify(marker)}, 'started'); await new Promise(()=>{}); }});`;
  const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
  try {
    const deadline = Date.now() + 20_000;
    while (!existsSync(marker) && Date.now() < deadline && child.exitCode === null) await new Promise(r => setTimeout(r, 25));
    expect(existsSync(marker)).toBe(true);
    child.kill('SIGKILL');
    await new Promise<void>(resolve => child.once('exit', () => resolve()));
    const calls: string[] = [];
    const result = await sanityTick({ ...opts(root, ledger, now), retire: async host => { calls.push(host); } });
    expect(result.errors).toEqual([]);
    expect(calls).toEqual(['spot-a']);
    expect(journal(root).pending).toEqual([]);
    expect(journal(root).done).toHaveLength(1);
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
}), 30_000);
test('a hung retirement process is stopped, reported, and left pending', () => fixture(async ({ root, ledger, now }) => {
  const worker = join(root, 'hung-worker.js');
  writeFileSync(worker, "setInterval(() => {}, 1000);\n");
  const begin = performance.now();
  const result = await sanityTick({ ...opts(root, ledger, now), budgetMs: 1200, retireWorker: worker }); // 출처: 내부 문서 `SIMKIT` §4 — shorter fixture budget for the bounded-exit check
  expect(performance.now() - begin).toBeLessThan(3500); // 출처: 내부 문서 `SIMKIT` §4 — bounded process exit with scheduling headroom
  expect(result.errors).toEqual(['spot-a: Error: retire(over budget)']);
  expect(journal(root).pending).toMatchObject([{ host: 'spot-a', instance: 'instance-a' }]);
  expect(journal(root).done).toEqual([]);
  expect(JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8')).failedItems['spot-a'].why).toBe('Error: retire(over budget)');
}));

test('a confirmed external retirement is not run again on the next tick', () => fixture(async ({ root, ledger, now }) => {
  const worker = join(root, 'confirmed-worker.js');
  const calls = join(root, 'worker-calls');
  writeFileSync(worker, `require('node:fs').appendFileSync(${JSON.stringify(calls)}, 'called\\n'); console.log('SANITY_RETIRE_RESULT {"ok":true}');`);
  const first = await sanityTick({ ...opts(root, ledger, now), budgetMs: 10000, retireWorker: worker });
  const second = await sanityTick({ ...opts(root, ledger, now), budgetMs: 10000, retireWorker: worker });
  expect(first.errors).toEqual([]);
  expect(second.errors).toEqual([]);
  expect(readFileSync(calls, 'utf8')).toBe('called\n');
  expect(journal(root).pending).toEqual([]);
  expect(journal(root).done).toHaveLength(1);
}));

test('retirement child rejects a refusal and an empty answer, rather than recording success', () => fixture(async ({ root }) => {
  const worker = join(root, 'worker.js');
  writeFileSync(worker, `console.log('SANITY_RETIRE_RESULT ' + JSON.stringify({ok:false,why:'Error: unknown: the fleet list still uses it (ready)'})); process.exitCode=1;`);
  await expect(retireInProcess('spot-a', 'gcp', 'instance-a', 2000, worker)).rejects.toThrow('unknown: the fleet list still uses it (ready)');
  writeFileSync(worker, '');
  await expect(retireInProcess('spot-a', 'gcp', 'instance-a', 2000, worker)).rejects.toThrow('No retirement confirmation');
}));

test('retirement child uses the last receipt and rejects a malformed last receipt', () => fixture(async ({ root }) => {
  const worker = join(root, 'multiple-receipts.js');
  writeFileSync(worker, `console.log('SANITY_RETIRE_RESULT {"ok":true}'); console.log('SANITY_RETIRE_RESULT {"ok":false,"why":"last refusal"}');`);
  await expect(retireInProcess('spot-a', 'gcp', 'instance-a', 2000, worker)).rejects.toThrow('last refusal');
  writeFileSync(worker, `console.log('SANITY_RETIRE_RESULT {"ok":true}'); console.log('SANITY_RETIRE_RESULT broken');`);
  await expect(retireInProcess('spot-a', 'gcp', 'instance-a', 2000, worker)).rejects.toThrow('No retirement confirmation');
}));

test('the real retirement child preserves the ready fleet refusal', () => fixture(async ({ root }) => {
  const seat = join(root, 'seat'), dir = join(seat, 'RES/graph-state/spot-workers');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ workers: [{ host: 'spot-gcp-12231739-4e9490f3', provider: 'gcp', market: 'spot', instanceId: 'instance-a', state: 'ready' }] }));
  const path = fileURLToPath(new URL('./host-sanity-retire-process.ts', import.meta.url));
  const code = `import { retireInProcess } from ${JSON.stringify(path)}; try { await retireInProcess('spot-gcp-12231739-4e9490f3','gcp','instance-a',12000); console.log('UNEXPECTED SUCCESS'); } catch (e) { console.log('RESULT '+String(e)); }`;
  const child = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 20000, env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_SEAT_STATE: seat } });
  expect(child.status).toBe(0);
  expect(child.stdout).toContain('RESULT Error: unknown: the fleet list still uses it (ready)');
  expect(child.stdout).not.toContain('UNEXPECTED SUCCESS');
}), 30000);

test('a begun retirement is recorded before the call and times out without retrying an uncertain operation', () => fixture(async ({ root, ledger, now }) => {
  // Exercise recovery of a genuinely failed, persisted attempt through the real entry point.
  const failed = await sanityTick({ ...opts(root, ledger, now), retire: async () => { throw Error('interrupted'); } });
  expect(failed.errors.join()).toContain('interrupted');
  // not-policy: the short synthetic duration exercises a retirement longer than the reading budget.
  const budgetMs = 1000; // source: #57539, a short reading time for this case
  let started!: () => void, finish!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const tick = sanityTick({ ...opts(root, ledger, now), budgetMs, retire: async () => { started(); await gate; } });
  await Promise.race([began, tick.then(() => { throw Error('retirement did not start'); })]);
  expect(journal(root).pending).toMatchObject([{ host: 'spot-a', instance: 'instance-a' }]);
  const result = await tick;
  expect(result.errors).toEqual(['spot-a: Error: retire(over budget)']);
  expect(journal(root).pending).toMatchObject([{ host: 'spot-a', uncertain: true }]);
  let calls = 0;
  const retry = await sanityTick({ ...opts(root, ledger, now), budgetMs, retire: async () => { calls++; } });
  expect(retry.errors).toEqual(['spot-a: Error: Retirement outcome unknown; previous attempt may still be running']);
  expect(calls).toBe(0);
  finish();
  await gate;
  expect(journal(root).pending).toMatchObject([{ host: 'spot-a', uncertain: true }]);
  expect(journal(root).done).toEqual([]);
  const recovered = await sanityTick({ ...opts(root, ledger, now), budgetMs, retire: async () => { calls++; } });
  expect(recovered.errors).toEqual([]);
  expect(calls).toBe(0);
  expect(journal(root).pending).toEqual([]);
  expect(journal(root).done).toHaveLength(1);
}));
test('an unfinished retirement is retried on the next round even when the instance is no longer in the census', () => fixture(async ({ root, ledger, now, census }) => {
  const first = await sanityTick({ ...opts(root, ledger, now), retire: async () => { throw Error('interrupted'); } });
  expect(first.errors.join()).toContain('interrupted');
  expect(journal(root).pending).toHaveLength(1);
  census(false);
  const calls: string[] = [];
  await sanityTick({ ...opts(root, ledger, now), scheduled: true, retire: async host => { calls.push(host); } });
  expect(calls).toEqual(['spot-a']);
  expect(journal(root).pending).toEqual([]);
}));

test('a synchronous block past budgetMs in one host does not starve the next host', () => fixture(async ({ root, ledger, now }) => {
  recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
    id: 'host:spot-b', host: 'spot-b', kind: 'host', mode: 'owner', registered: true, declaredState: 'off',
    meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
  } }], ledger);
  writeFileSync(join(root, 'host-registry/reconcile/last.json'), JSON.stringify({
    at: now.toISOString(), measured: ['gcp'], unavailable: [],
    matches: [
      { host: 'spot-a', provider: 'gcp', id: 'instance-a', state: 'RUNNING' },
      { host: 'spot-b', provider: 'gcp', id: 'instance-b', state: 'RUNNING' },
    ],
    drift: [
      { kind: 'retired-still-running', host: 'spot-a', provider: 'gcp' },
      { kind: 'retired-still-running', host: 'spot-b', provider: 'gcp' },
    ],
  }));
  const retired: string[] = [];
  const budgetMs = 80; // source: #59534, synthetic budget for synchronous block test
  const result = await sanityTick({
    ...opts(root, ledger, now),
    budgetMs,
    retire: async host => {
      if (host === 'spot-a') {
        const until = Date.now() + 120;
        while (Date.now() < until) { /* synchronous block */ }
        throw Error('sync-blocked');
      }
      await new Promise(resolve => setTimeout(resolve, 10));
      retired.push(host);
    },
  });
  expect(retired).toEqual(['spot-b']);
  expect(result.errors).toEqual(['spot-a: Error: sync-blocked']);
}));

test('a process killed mid-retirement leaves dead locks that the next run breaks and retries', () => fixture(async ({ root, ledger, now }) => {
  const marker = join(root, 'entered-retire');
  const childBudgetMs = 5000; // not-policy: synthetic budget for interruption child
  const script = `
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { sanityTick } from ${JSON.stringify(join(process.cwd(), 'src/guardian/host-sanity.ts'))};
    import { loadIncidentPolicy } from ${JSON.stringify(join(process.cwd(), 'src/kit/incident/index.js'))};
    await sanityTick({
      root: ${JSON.stringify(root)},
      ledger: ${JSON.stringify(ledger)},
      now: new Date(${JSON.stringify(now.toISOString())}),
      apply: true,
      budgetMs: ${childBudgetMs},
      io: { stateRoot: ${JSON.stringify(root)}, policy: loadIncidentPolicy().policy! },
      panes: () => [],
      federation: () => ({ hosts: [], seats: {}, path: ${JSON.stringify(join(root, 'federation.yaml'))} }),
      retire: async () => { writeFileSync(${JSON.stringify(marker)}, String(process.pid)); await new Promise(() => {}); },
    });
  `;
  const child = spawn(process.execPath, ['-e', script], { cwd: process.cwd(), stdio: 'ignore' });
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
  const deadline = Date.now() + 10_000;
  while (!existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  expect(existsSync(marker)).toBe(true);
  child.kill('SIGKILL');
  await exited;

  const retired: string[] = [];
  const next = await sanityTick({ ...opts(root, ledger, now), scheduled: true, retire: async host => { retired.push(host); } });
  expect(next.errors).toEqual([]);
  expect(retired).toEqual(['spot-a']);
  expect(journal(root).pending).toEqual([]);
}));
