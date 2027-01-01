// TRAIN-SLOT-FULL-SHORT-BENCH — 12-23 07:09 KST: three check hosts were each running one job of 1 to 4 minutes. Each said «slots full»
// once, and the landing train left all three out for 45 minutes: 30 times «no capable host» in half an hour.
// Real: runShard, the pool's eligibility, the bench in the world ledger, the shipped policies. Replaced: the remote runner's words, and
// the clock (the ledger rows are moved back in time).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { hostDispatchLedgerPath } from '../../../kit/resource-facts/host-spread.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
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
  const says = (out: Words, every = false, gate?: { entered: (host: string) => void; wait: Promise<void> }) => runShard(paths, policy, 'tsc', { host: HOSTS[0]!, spot: false }, 'commit', 'main', [], undefined, undefined, {
    slotReserve: { acquire: async (hosts: readonly string[]) => ({ ok: true, host: hosts[0]!, id: 'slot', release: () => {}, confirmStarted: () => {} }) } as never,
    execute: async (_cmd, args, o) => { const host = (o?.env?.LAND_TSC_HOSTS ?? args[args.indexOf('--hosts') + 1]!).split(' ')[0]!; first ||= host; if (gate) { gate.entered(host); await gate.wait; } return every || host === first ? { rc: 2, out: out(host) } : { rc: 0, out: '' }; } });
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
  const takenAt = async (elapsedMs: number) => {
    const rows = readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const refusal = rows.find(r => r.event === 'train.shard-resource-refusal' && r.host === first);
    if (!refusal) return { error: 'no refusal recorded' };
    const clock = Date.now;
    try { Date.now = () => Date.parse(refusal.at) + elapsedMs; return await taken(); }
    finally { Date.now = clock; }
  };
  return { says, cold, pass, taken, takenAt, unwell, root, first: () => first, end: () => { for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v; resetResourceFactsCache(); } };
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
  'MEMORY-THEN-FULL': async x => {
    let release!: () => void, entered!: (host: string) => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<string>(resolve => { entered = resolve; });
    const full = x.says(FULL, false, { entered, wait });
    const fullHost = await started;
    const memory = await x.says(MEMORY); x.pass(10); release();
    const fullResult = await full; x.pass(4); const eligible = await x.taken();
    return (memory.verdict === 'unmeasured' && fullResult.verdict === 'unmeasured' && memory.measuredHost === fullHost && fullResult.measuredHost === fullHost && eligible === false) || { fullHost, memory, fullResult, eligible };
  },
  // edge: the operator's value wins over the shipped one
  'LEDGER-VALUE': async x => { const w = await setOpsValue({ key: 'land-train-check.yaml#check.host_unmeasured_bench.slot_full_min', value: '10', by: 'GUARDIAN', why: 'sim' }, { stateRoot: x.root });
    const r = await after(x, FULL, 4, 11); return (w.ok && r === 'false,false,true') || { w, r }; },
  // a full slot says nothing about the health of a host. No memory does, as before
  'HEALTH': async x => { const full = await x.unwell(FULL), memory = await x.unwell(MEMORY); return (full === 0 && memory > 0) || { full, memory }; },
  // nor is it a host that cannot start a check, or one that failed these cars twice
  'COLD': async x => { const full = await x.cold(FULL), memory = await x.cold(MEMORY); return (full === 'true,0,0' && memory === 'true,1,1') || { full, memory }; },
};
export const CASE_NAMES = Object.keys(CASES);
const EXPECTED: Record<string, string> = {
  FULL: 'eligibility false,false,true at 0, 2, 4 minutes',
  MEMORY: 'eligibility false,false,false,true at 0, 4, 44, 46 minutes',
  UNSAID: 'eligibility false,false,false,true at 0, 4, 44, 46 minutes',
  'MEMORY-THEN-FULL': 'eligibility false four minutes after the full refusal',
  'LEDGER-VALUE': 'successful override and eligibility false,false,true at 0, 4, 11 minutes',
  HEALTH: 'zero unwell hosts for full slots and more than zero for memory',
  COLD: 'true,0,0 for full slots and true,1,1 for memory',
};
export async function redOf(name: string, _root: string): Promise<string | null> {
  // The sim universe can be inside ~/.elanous, where the test ledger guard correctly refuses writes.
  // Use a fresh OS temp directory outside that production tree, even when TMPDIR points inside it.
  const root = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'slot-bench-world-'));
  let x: W | undefined;
  try { x = await world(root); const r = await CASES[name]!(x); return r === true ? null : `${name} has the wrong result: expected ${EXPECTED[name]}, observed ${JSON.stringify(r)}.`; }
  finally { x?.end(); rmSync(root, { recursive: true, force: true }); }
}
export async function selectionCoverage(root: string): Promise<string | null> {
  const x = await world(root);
  try {
    const at = new Date().toISOString();
    const facts: HostFact[] = HOSTS.map((host, i) => ({ host, roles: ['gate'], preemptible: true, paid: false, paidApproved: true,
      hq: false, health: 'healthy', priority: i, ncpu: 8, load1: i, loadAt: at, memAvailGb: 128,
      readiness: { at, verdict: 'ready', failed: [], passed: ['base', 'gate_mirror', 'pty_spawn'] }, note: null, source: 'ledger', guardian: { capacity: { memGb: 128 } } }));
    const slots = { memReserveGb: 16, memReserveGateSpotGb: 8, memGb: { tsc: 9, isolation: 3 } };
    const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'train') };
    const seen: string[] = [];
    const result = await runShard(paths, parseLandTrainPolicy(loadLandTrainPolicyFile()), 'tsc', { host: 'check-0', spot: false }, 'commit', 'main', [], undefined, undefined, {
      fast: true, resources: { facts: [{ ...facts[0]!, host: 'aaa-main-gate', priority: -1 }, ...facts], ranked: HOSTS, slots, evidence: facts },
      slotReserve: { acquire: async (hosts: readonly string[]) => ({ ok: true, host: hosts[0]!, id: 'slot', release: () => {}, confirmStarted: () => {} }) } as never,
      execute: async (_cmd, args) => { seen.push(args[args.indexOf('--hosts') + 1]!); return { rc: 2, out: 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot' }; },
    });
    const ledger = hostDispatchLedgerPath(root);
    const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line).host as string).sort() : [];
    if (result.verdict !== 'unmeasured' || JSON.stringify(seen.sort()) !== JSON.stringify(['check-0', 'check-1']) || JSON.stringify(rows) !== JSON.stringify(['check-0', 'check-1']))
      return `slot selections: expected ["check-0","check-1"], observed ${JSON.stringify(rows)}; executed=${JSON.stringify(seen)} result=${JSON.stringify(result)}`;
    writeFileSync(hostDispatchLedgerPath(root), '');
    writeFileSync(paths.ledgerFile, '');
    const other = await runShard(paths, parseLandTrainPolicy(loadLandTrainPolicyFile()), 'tsc', { host: 'check-0', spot: false }, 'commit', 'main', [], undefined, undefined, {
      fast: true, resources: { facts: [{ ...facts[0]!, host: 'aaa-main-gate', priority: -1 }, ...facts], ranked: HOSTS, slots, evidence: facts },
      slotReserve: { acquire: async (hosts: readonly string[]) => ({ ok: true, host: hosts[1]!, id: 'slot', release: () => {}, confirmStarted: () => {} }) } as never,
      execute: async () => ({ rc: 0, out: 'TSC_PREFLIGHT result=passed' }),
    });
    const actual = readFileSync(hostDispatchLedgerPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line).host as string);
    if (other.measuredHost !== 'check-1' || JSON.stringify(actual) !== JSON.stringify(['check-1']))
      return `actual slot selection: expected ["check-1"], observed ${JSON.stringify(actual)}; result=${JSON.stringify(other)}`;
    // A directory at the ledger path makes appending fail independently of OS permission rules.
    rmSync(ledger); mkdirSync(ledger);
    let released = 0; let executed = 0;
    const refused = await runShard(paths, parseLandTrainPolicy(loadLandTrainPolicyFile()), 'tsc', { host: 'check-0', spot: false }, 'commit', 'main', [], undefined, undefined, {
      fast: true, resources: { facts: [{ ...facts[0]!, host: 'aaa-main-gate', priority: -1 }, ...facts], ranked: HOSTS, slots, evidence: facts },
      slotReserve: { acquire: async (hosts: readonly string[]) => ({ ok: true, host: hosts[0]!, id: 'slot', release: () => { released++; }, confirmStarted: () => {} }) } as never,
      execute: async () => { executed++; return { rc: 0, out: 'TSC_PREFLIGHT result=passed' }; },
    });
    return refused.verdict === 'unmeasured' && refused.signature === 'tsc:selection-unmeasured' && released === 1 && executed === 0
      ? null : `unwritable selection ledger: expected unmeasured, one release and no execution; observed ${JSON.stringify({ refused, released, executed })}`;
  } finally { x.end(); }
}
// Separate worlds keep each wrong input independent and make the returned verdict part of the proof.
export async function rowRed(row: 'E1-MEMORY' | 'E1-UNSAID' | 'U1'): Promise<string | null> {
  const root = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'slot-bench-row-'));
  let x: W | undefined;
  try {
    x = await world(root);
    const result = await x.says(row === 'U1' ? FULL : row === 'E1-MEMORY' ? MEMORY : UNSAID, true);
    const before = await x.takenAt(row === 'U1' ? 179_999 : 4 * 60_000);
    const at = await x.takenAt(row === 'U1' ? 180_000 : 45 * 60_000);
    const observed = { verdict: result.verdict, host: result.measuredHost, slotsFull: !!result.slotsFull, before, at };
    const expected = { verdict: 'unmeasured', host: x.first(), slotsFull: row === 'U1', before: false, at: true };
    return HOSTS.includes(x.first()) && JSON.stringify(observed) === JSON.stringify(expected) ? null
      : `${row} has the wrong real train response: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`;
  } finally { x?.end(); rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `TRAIN-SLOT-FULL-SHORT-BENCH-${name}`, title: `A check host that was only full comes back in minutes: ${name}`,
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}));
