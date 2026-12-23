// TRAIN-SLOT-FULL-SHORT-BENCH — 12-23 07:09 KST: three check hosts were each running one job of 1 to 4 minutes. Each said «slots full»
// once, and the landing train left all three out for 45 minutes: 30 times «no capable host» in half an hour.
// Real: runShard, the pool's eligibility, the bench in the world ledger, the shipped policies. Replaced: the remote runner's words, and
// the clock (the ledger rows are moved back in time).
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { benchedColdHosts, livePaths, repeatedUnmeasuredHosts, livePorts, loadLandTrainPolicyFile, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { trainShardHealth } from '../../../land-graph/train/shard-health.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOSTS = ['check-0', 'check-1'];
const NO_SLOT = 'TSC_PREFLIGHT result=unmeasured main=m head=h host= secs=120 reason=no-free-slot waited=120s';
type Words = (host: string) => string;
const UNSAID: Words = () => NO_SLOT;
const FULL: Words = host => `LAND_CHECK_TRIED ${host}:skipped:slots_full:_1_tsc_⊕_0_isolation_≈_27_GB_of_30_GB\n${NO_SLOT}`;
const MEMORY: Words = host => `LAND_CHECK_TRIED ${host}:skipped:mem_available_16_GB_<_9_+_16_reserve\n${NO_SLOT}`;

async function world(root: string) {
  const at = new Date().toISOString();
  const env: Record<string, string> = { RESOURCE_FACTS_LEDGER: join(root, 'world'), RESOURCE_FACTS_POLICY: join(root, 'absent'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
  Object.assign(process.env, env); resetResourceFactsCache();
  recordWorldEvents(HOSTS.map(host => ({ event: 'world-actor' as const, at, by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host' as const, host, mode: 'owner' as const, registered: true, owner: 'RES',
    meta: { roles: ['gate'], preemptible: false, health: 'healthy', registryHealth: 'ready', factsAt: at, ncpu: 32, load1: 0, readiness: { at, verdict: 'ready', passed: ['base', 'gate_mirror', 'pty_spawn'], failed: [] },
      diskFreeMb: 65536, capacity: { memGb: 128 }, memAvailGb: 128 } } })), env.RESOURCE_FACTS_LEDGER!);
  const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train') };
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  policy.check.tscHosts = HOSTS.join(' '); policy.check.shards = ['tsc'];
  let first = '';
  /** the first host asked (or `every` host) refuses in these words; the check is bound to the host whose slot it holds, as on the real train */
  const says = (out: Words, every = false) => runShard(paths, policy, 'tsc', { host: HOSTS[0]!, spot: false }, 'commit', 'main', [], undefined, undefined, {
    slotReserve: { acquire: async (hosts: readonly string[]) => ({ ok: true, host: hosts[0]!, id: 'slot', release: () => {}, confirmStarted: () => {} }) } as never,
    execute: async (_cmd, args, o) => { const host = (o?.env?.LAND_TSC_HOSTS ?? args[args.indexOf('--hosts') + 1]!).split(' ')[0]!; first ||= host; return every || host === first ? { rc: 2, out: out(host) } : { rc: 0, out: '' }; } });
  /** the rows so far happened this many minutes earlier */
  const pass = (min: number) => writeFileSync(paths.ledgerFile, readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(l => { const r = JSON.parse(l); return JSON.stringify({ ...r, at: new Date(Date.parse(r.at) - min * 60_000).toISOString() }); }).join('\n') + '\n');
  const taken = async () => { const shards = livePorts(policy, paths).shards!; return shards.capable!('tsc', await shards.pool()).map(h => h.host).includes(first); };
  const bench = () => trainShardHealth(root, policy.check.hostUnmeasuredBench!);
  /** two whole checks that every host refuses in these words: which hosts the train then counts as unwell */
  const unwell = async (out: Words) => {
    const health = bench();
    for (const commit of ['one', 'two']) {
      await createTrainCheck({ now: Date.now, ledger: () => {}, check: async () => { throw Error('expected shards'); }, shards: { health, pool: () => HOSTS.map(host => ({ host, spot: false })),
        run: () => says(out, true) } } as unknown as Parameters<typeof createTrainCheck>[0], policy)(commit, 'main', [], false);
      writeFileSync(paths.ledgerFile, '');
    }
    return health.blocked().size;
  };
  /** two attempts of the same cars on one host, both refused in these words: the hosts left out as cold, and as failed twice for these cars */
  const cold = async (out: Words) => {
    writeFileSync(paths.ledgerFile, ''); await says(out, true);
    const rows = readFileSync(paths.ledgerFile, 'utf8').split('\n').filter(l => l.includes('"train.shard-attempt"')).join('\n'), twice = `${rows}\n${rows}`;
    return [rows.length > 0, benchedColdHosts(twice, 'tsc', policy.check.hostUnmeasuredBench, Date.now()).size, repeatedUnmeasuredHosts(twice, 'tsc', []).size].join();
  };
  return { says, cold, pass, taken, unwell, root, end: () => { for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v; resetResourceFactsCache(); } };
}
type W = Awaited<ReturnType<typeof world>>;
const after = async (x: W, out: Words, ...mins: number[]) => { await x.says(out); const seen: boolean[] = [await x.taken()]; let was = 0; for (const m of mins) { x.pass(m - was); was = m; seen.push(await x.taken()); } return seen.join(); };

const CASES: Record<string, (x: W) => Promise<unknown>> = {
  // out at once, still out after 2 minutes, asked again after 4
  'FULL': async x => { const r = await after(x, FULL, 2, 4); return r === 'false,false,true' || r; },
  // edge: too little memory is not a full slot
  'MEMORY': async x => { const r = await after(x, MEMORY, 4, 44, 46); return r === 'false,false,false,true' || r; },
  // edge: the runner did not say why
  'UNSAID': async x => { const r = await after(x, UNSAID, 4, 44, 46); return r === 'false,false,false,true' || r; },
  // edge: a full slot said after a memory refusal does not shorten that one
  'MEMORY-THEN-FULL': async x => { await x.says(MEMORY); const row = readFileSync(join(x.root, 'train'), 'utf8'); x.pass(10); const old = readFileSync(join(x.root, 'train'), 'utf8');
    const full = row.trim().split('\n').map(l => JSON.parse(l)).filter(r => r.event === 'train.shard-resource-refusal').map(r => JSON.stringify({ ...r, slotsFull: true })).join('\n');
    writeFileSync(join(x.root, 'train'), `${old}${full}\n`); x.pass(4); const r = await x.taken(); return (full.length > 0 && r === false) || { full, r }; },
  // edge: the operator's value wins over the shipped one
  'LEDGER-VALUE': async x => { const w = await setOpsValue({ key: 'land-train-check.yaml#check.host_unmeasured_bench.slot_full_min', value: '10', by: 'GUARDIAN', why: 'sim' }, { stateRoot: x.root });
    const r = await after(x, FULL, 4, 11); return (w.ok && r === 'false,false,true') || { w, r }; },
  // a full slot says nothing about the health of a host. No memory does, as before
  'HEALTH': async x => { const full = await x.unwell(FULL), memory = await x.unwell(MEMORY); return (full === 0 && memory > 0) || { full, memory }; },
  // nor is it a host that cannot start a check, or one that failed these cars twice
  'COLD': async x => { const full = await x.cold(FULL), memory = await x.cold(MEMORY); return (full === 'true,0,0' && memory === 'true,1,1') || { full, memory }; },
};
export const CASE_NAMES = Object.keys(CASES);
export async function redOf(name: string, root: string): Promise<string | null> {
  const x = await world(mkdtempSync(join(root, 'bench-')));
  try { const r = await CASES[name]!(x); return r === true ? null : JSON.stringify(r); } finally { x.end(); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `TRAIN-SLOT-FULL-SHORT-BENCH-${name}`, title: `A check host that was only full comes back in minutes: ${name}`,
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}));
