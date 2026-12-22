// Lifecycle setsid/double-fork/sync-busy/reaper/Windows/inherited-fd: N/A; no new process ownership.
// 12-22 04:17–11:1x KST: the shared open-PR list asked for merge state, GitHub cut the page at 10 s, no snapshot was written and
// every landing reader stopped · the lead and the land graph also waited behind ordinary ticks at 6/6 children.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openPrsFromSnapshot, readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const PRS = 655; // measured open set
const head = (n: number) => n.toString(16).padStart(40, '0');

/** A gh child with GitHub's wall: merge state for more than 60 PRs in one answer is a 502 with an empty body. */
function fakeGh(root: string, mergeDown: boolean): string {
  const file = join(root, 'gh');
  writeFileSync(file, `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const a = process.argv.slice(2), all = a.join(' ');
appendFileSync(${JSON.stringify(join(root, 'calls'))}, (all.includes('mergeable') ? 'merge ' : '') + a.slice(0, 2).join(' ') + '\\n');
const head = n => n.toString(16).padStart(40, '0');
const asked = [...all.matchAll(/pullRequest\\(number: (\\d+)\\)/g)].map(m => Number(m[1]));
if (all.includes('mergeable') && (${mergeDown} || a[0] === 'pr' || asked.length > 60)) { console.error('unexpected end of JSON input'); process.exit(1); }
if (a[0] === 'pr') console.log(JSON.stringify(Array.from({ length: ${PRS} }, (_, i) => ({ number: i + 1, headRefOid: head(i + 1), headRefName: 'b' + i,
  baseRefName: 'main', isDraft: false, state: 'OPEN', title: 't', body: '', labels: [], files: [{ path: 'src/a.ts' }] }))));
else if (asked.length) console.log(JSON.stringify({ data: { repository: Object.fromEntries(asked.map((n, i) => ['p' + n,
  { headRefOid: i ? head(n) : 'f'.repeat(40), mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }])) } }));
else console.log('{"resources":{"core":{"limit":5000,"remaining":5000,"reset":9999999999},"graphql":{"limit":5000,"remaining":5000,"reset":9999999999}}}');
`);
  chmodSync(file, 0o755);
  return file;
}

async function snapshotScene(ctx: SimWorldScenarioContext, mergeDown: boolean) {
  const root = ctx.universeRoot, target = { root: null, slug: 'sim/project' };
  const prior = process.env.LAND_GRAPH_GH;
  process.env.LAND_GRAPH_GH = fakeGh(root, mergeDown);
  try {
    const prs = openPrsFromSnapshot(target, root);
    assert.equal(prs.length, PRS, 'the open set is complete');
    assert(existsSync(snapshotPath(root, target)), 'the shared snapshot is on disk');
    const read = readLandTickSnapshot(root, {}, target, { cachedOnly: true });
    assert.equal(read.prs.length, PRS); assert(read.complete);
    const batch = liveGhGovernorPolicy()!.snapshot.mergeBatch;
    const hinted = prs.filter(p => p.mergeable);
    // One answer of the batch carries another head: it must not be attached. The last batch is shorter.
    assert(mergeDown ? hinted.length === 0 : hinted.length > 0 && hinted.length < batch, `hints ${hinted.length}`);
    assert.equal(hinted.length % 5, mergeDown ? 0 : 4, 'the moved head is left without a hint');
    const calls = readFileSync(join(root, 'calls'), 'utf8').trim().split('\n');
    assert.equal(calls.filter(c => c.startsWith('merge ')).length, 1, 'one merge-state call per refresh');
    ctx.recorder.event('land.snapshot', { prs: prs.length, hinted: hinted.length, calls });
  } finally { if (prior === undefined) delete process.env.LAND_GRAPH_GH; else process.env.LAND_GRAPH_GH = prior; }
}

async function slotScene(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, 'state'), repo = resolve(import.meta.dir, '../../../..');
  mkdirSync(root, { recursive: true });
  const db = openTriggerRegistry(root), now = new Date('2027-01-04T01:00:00Z');
  try {
    let pid = 1000;
    const timeouts = loadRunTimeoutPolicy();
    const deps = tickDeps({ now: () => now, postCard: async () => 'card', hqGate: null, isolate: null,
      launcher: { root: repo, timeouts: { ...timeouts, reserve: undefined, startRate: undefined, hqMax: 64 }, load: () => ({ load1: 48, ncpu: 28 }),
        alive: () => true, stop: () => 'stopped', async start() { return { pid: ++pid, pidStartedAt: now.toISOString() }; } } }, repo, root);
    deps.vars.seatState = root;
    const fire = async (graphId: string, decl = 'pr-triage') => {
      registerTrigger(db, { ...readTriggerDecl(`graphs/triggers/${decl}.yaml`, repo), graphId }, { now, packageRoot: repo });
      requestFire(db, graphId, now);
      return tickTriggers(db, deps, { only: graphId });
    };
    const launched = (events: Awaited<ReturnType<typeof fire>>) => events.some(e => e.event === 'launched');
    let held = 0;
    while (launched(await fire(`ordinary-${held}`))) held++;
    assert(held > 0, 'ordinary ticks fill the shared slots');
    assert(launched(await fire('train-manager-agent', 'train-manager-agent')), 'the landing lead starts while ordinary slots are full');
    assert(launched(await fire('land-graph', 'land-graph')), 'the land graph starts while ordinary slots are full');
    assert(!launched(await fire('one-more')), 'ordinary ticks still wait');
    assert(timeouts.startRate!.priorityReserve!.includes('train-manager-agent'), 'the start reserve names the trigger, not the agent');
    ctx.recorder.event('land.slots', { held });
  } finally { db.close(); }
}

const scene = (id: string, title: string, run: (ctx: SimWorldScenarioContext) => Promise<void>): SimWorldScenario =>
  ({ id, title, run: async ctx => { await run(ctx); return { ok: true }; } });
export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('LAND-TICK-COMPLETES', '655 open PRs: the landing snapshot survives the merge-state wall', ctx => snapshotScene(ctx, false)),
  scene('LAND-TICK-COMPLETES-MERGE-DOWN', 'Merge state unreadable: the open set is still served', ctx => snapshotScene(ctx, true)),
  scene('LAND-TICK-COMPLETES-SLOT', 'Ordinary ticks at the cap do not hold the landing ticks', slotScene),
];
