// What is missing without the repair: at share 100 no server is left for the receipts, however few servers the landing checks use.
import { fixtureConfigRoot } from './fixture-config-root.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, liveScaleTick, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MAIN = 'a'.repeat(40);
const head = (n: number) => String(n).padStart(40, 'b');
const PASSED = ['base', 'gate_role', 'impl_role', 'unheld', 'disk', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'data_disk'];

function server(host: string, priority: number, at: string, ready: boolean, role = 'gate') {
  const cap = { ok: true, at, last_pass: at, probe: 'synthetic', detail: 'passed' };
  return { event: 'world-actor', at, by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', meta: {
    health: 'healthy', roles: [role], tags: [`role:${role}`, 'billing:fixed', 'capability:gate-mirror'], priority, paid: false, paidApproved: true, preemptible: false,
    ncpu: 16, load1: 0.5, loadAt: at, memAvailGb: 64, diskFreeMb: 100_000,
    readiness: ready ? { verdict: 'ready', at, passed: PASSED, failed: [] } : { verdict: 'not-ready', at, passed: PASSED.filter(p => p !== 'data_disk'), failed: ['data_disk'] },
    capability: { base: cap, gate_runtime: cap, gate_mirror: cap, pty_spawn: cap, data_disk: { ...cap, ok: ready } },
    guardian: { capacity: { cores: 16, memGb: 64, memTotalGb: 64 } },
  } } };
}

interface World { servers: string[]; notReady?: string[]; runningOn?: Record<string, number>; waiting: number; receipts: number; count: 'fresh' | 'old' | 'none' | object;
  /** Hand servers: they take landing checks too and never belong to the split. */ hands?: string[];
  /** Comparisons of the hand line that wait among the landing checks. */ comparisons?: number }
interface Seen { open: string[]; landing: string[]; receipts: string[]; both: string[]; busy: string[]; waitingReceipts: number }

/** One pass of the shipped desk on a synthetic incident. The count that the split reads is written by the shipped scale tick. */
async function onePass(w: World): Promise<Seen> {
  const root = mkdtempSync(join(tmpdir(), 'receipts-keep-'));
  const ledger = join(root, 'resource-ledger.jsonl');
  const before = { state: process.env.ELANOUS_STATE_DIR, ledger: process.env.RESOURCE_FACTS_LEDGER };
  const restoreConfig = fixtureConfigRoot(root);
  const forget = () => { resetOpsValuesMemo(); resetResourceFactsCache(); };
  try {
    process.env.ELANOUS_STATE_DIR = root; process.env.RESOURCE_FACTS_LEDGER = ledger;
    const now = Date.now(), at = new Date(now).toISOString();
    writeFileSync(ledger, w.servers.map((h, i) => JSON.stringify(server(h, 10 + i, at, !w.notReady?.includes(h)))).concat((w.hands ?? []).map((h, i) => JSON.stringify(server(h, 90 + i, at, true, 'hand')))).join('\n') + '\n');
    const snap = stageSlotsSnapshotPath(root); mkdirSync(dirname(snap), { recursive: true });
    writeFileSync(snap, JSON.stringify({ at, stages: { test: { cap: 12, hostOrder: w.servers }, 'cheap-check': { cap: 8, hostOrder: [] } } }));
    forget();
    const share = await setOpsValue({ key: 'land-train.yaml#system_share_pct', value: 100, by: 'OP', why: 'synthetic incident' }, { stateRoot: root, now: new Date(now) });
    if (!share.ok) throw new Error(share.error);
    const store = liveDeskStore(root), kinds = loadJobKinds();
    let pr = 1000;
    for (const [host, n] of Object.entries(w.runningOn ?? {})) for (let i = 0; i < n; i++) {
      const job = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(++pr), head: head(pr), main: MAIN } }, now).job;
      store.write({ ...job, status: 'running', host, startedAt: at, updatedAt: at, runner: { host: 'another-headquarters', pid: null } } as unknown as Job);
    }
    for (let i = 0; i < w.waiting; i++) submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(++pr), head: head(pr), main: MAIN } }, now);
    for (let i = 0; i < (w.comparisons ?? 0); i++) submit(store, kinds, { kind: 'cheap-check', by: 'hand-line', params: { pr: String(++pr), head: head(pr), main: MAIN } }, now);
    for (let i = 0; i < w.receipts; i++) submit(store, kinds, { kind: 'pregate-light', by: 'hand-line', params: { pr: String(++pr), head: head(pr) } }, now);
    if (typeof w.count === 'object') writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify(w.count));
    else if (w.count !== 'none') {
      const report = liveScaleTick(root, { nowMs: now });
      if (w.count === 'old') writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({ ...report, at: new Date(now - 30 * 60_000).toISOString() }));
    }
    forget();
    // The servers that the route door names for a receipt, before the desk starts anything.
    const open = hostsFor('pregate', { facts: resourceFacts({ ledgerPath: ledger, now: new Date(now), fresh: true }), nowMs: now,
      probe: (host: string) => ({ host, reachable: true, load1: 0.5, ncpu: 16, diskFreeMb: 100_000 }) }).sort();
    const was = new Set(store.list().filter(j => j.status === 'running').map(j => j.key));
    liveDispatch(root, now + 1_000, { launch: () => process.pid });
    const started = store.list().filter(j => j.status === 'running' && !was.has(j.key));
    const on = (kind: string) => started.filter(j => j.kind === kind).map(j => j.host!).sort();
    const busy = Object.keys(w.runningOn ?? {}), landing = on('cheap-check'), receipts = on('pregate-light');
    return { open, landing, receipts, busy, both: [...new Set(receipts)].filter(h => landing.includes(h) || busy.includes(h)),
      waitingReceipts: store.list().filter(j => j.kind === 'pregate-light' && j.status === 'queued').length };
  } finally {
    if (before.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before.state;
    if (before.ledger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = before.ledger;
    restoreConfig(); forget(); rmSync(root, { recursive: true, force: true });
  }
}

const distinct = (hosts: string[]) => new Set(hosts).size;

export async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  // 2026-12-24 02:49Z: 15 servers, 16 landing checks on 9 of them, 12 more wait, 74 receipts wait.
  for (const prefix of ['check', 'renamed']) {
    const servers = Array.from({ length: 15 }, (_, i) => `${prefix}-${String(i + 1).padStart(2, '0')}`);
    // The busy ones stand last in the order, so «the first ones» and «the busy ones» differ.
    const runningOn = Object.fromEntries(servers.slice(6).map((h, i) => [h, i === 0 ? 5 : i < 4 ? 2 : 1]));
    const incident = { servers, runningOn, waiting: 12, receipts: 74, count: 'fresh' as const };
    const seen = await onePass(incident);
    if (distinct(seen.receipts) < 2 || seen.open.join() !== servers.slice(0, 6).join()) return fail('receipts-stand-still', seen);
    if (seen.both.length) return fail('receipt-on-a-landing-server', seen);
    // The length of the landing line does not decide: 113 wait, the lane still runs only what its cap allows.
    const jump = await onePass({ ...incident, waiting: 113 });
    if (distinct(jump.receipts) < 2 || jump.both.length || jump.open.join() !== seen.open.join()) return fail('a-long-line-takes-the-servers', jump);
    // Servers that can take nothing are not the ones left to the receipts.
    const sick = await onePass({ ...incident, notReady: servers.slice(0, 4) });
    if (sick.open.join() !== servers.slice(4, 6).join() || distinct(sick.receipts) !== 2) return fail('left-servers-cannot-check', sick);
    const old = await onePass({ ...incident, count: 'old' });
    if (JSON.stringify(old.receipts) !== JSON.stringify(seen.receipts)) return fail('an-old-count-changes-the-split', { old, seen });
    ctx.recorder.event('land.receipts-keep-a-server', { seen, jump, sick });
  }
  const servers = Array.from({ length: 6 }, (_, i) => `check-${i + 1}`);
  // Nothing runs: the landing checks that wait start too, and no server gets both.
  const both = await onePass({ servers, waiting: 12, receipts: 20, count: 'fresh' });
  if (distinct(both.receipts) < 2 || !both.landing.length || both.both.length) return fail('one-line-takes-all', both);
  const twoSick = await onePass({ servers, notReady: servers.slice(4), waiting: 12, receipts: 20, count: 'fresh' });
  if (twoSick.open.join() !== servers.slice(2, 4).join() || distinct(twoSick.receipts) !== 2 || !twoSick.landing.length) return fail('two-left-that-cannot-check', twoSick);
  // No count: half of the servers stays with the landing checks, not all.
  const none = await onePass({ servers, waiting: 0, receipts: 20, count: 'none' });
  if (JSON.stringify([...new Set(none.receipts)]) !== JSON.stringify(servers.slice(3))) return fail('no-count-is-not-half', none);
  // No landing check: every server but the one for the next takes receipts.
  const free = await onePass({ servers, waiting: 0, receipts: 40, count: 'fresh' });
  if (!free.receipts.length || free.receipts.includes(servers[0]!)) return fail('idle-servers-are-not-lent', free);
  // 2026-12-29 00:24Z, the desk's own count: 14 usable servers, 10 landing checks ran, 50 waited and 48 of those were comparisons, which start one at a
  // time. 700 light checks had two servers, both full, while the landing checks left 16 seats empty.
  const seats = [[1, 1], [0, 2], [2, 0], [0, 2], [0, 1], [0, 2], [1, 1], [0, 1], [0, 1], [1, 1], [1, 0], [1, 1], [1, 0]];
  const gates = Array.from({ length: 14 }, (_, i) => `gate-${String(i + 1).padStart(2, '0')}`), hands = ['hand-1', 'hand-2', 'hand-3', 'hand-4'];
  const row = (n: number[]) => ({ running: n[0], free: n[1] });
  const counted = (comparing: number) => ({ at: new Date().toISOString(), lanes: [
    { lane: 'cheap-check', queued: 50, comparing, running: 10, capRoom: 22, hosts: Object.fromEntries([...seats.map((n, i) => [gates[i], row(n)]), ...[[0, 1], [0, 2], [1, 0], [1, 0]].map((n, i) => [hands[i], row(n)])]) },
    { lane: 'pregate', queued: 696, running: 2, hosts: { [gates[13]!]: row([1, 0]) } }] });
  const morning = await onePass({ servers: gates, hands, waiting: 0, receipts: 1, count: counted(48) });
  if (morning.open.length !== 8) return fail('comparisons-keep-servers', morning);
  // The same line of real landing checks keeps what it needs: only two are left.
  const real = await onePass({ servers: gates, hands, waiting: 0, receipts: 1, count: counted(0) });
  if (real.open.length !== 2) return fail('real-landing-checks-lose-servers', real);
  // The shipped desk, its own count: the comparisons wait, the real landing checks start and more than two servers take light checks.
  const mixed = await onePass({ servers: gates, hands: [], runningOn: { [gates[0]!]: 1 }, waiting: 2, comparisons: 48, receipts: 40, count: 'fresh' });
  if (distinct(mixed.receipts) <= 2 || mixed.landing.length < 2 || mixed.both.length) return fail('comparisons-in-line', mixed);
  ctx.recorder.event('land.comparisons-keep-no-server', { morning, real, mixed });
  // One server: it has the landing check.
  const one = await onePass({ servers: ['only'], waiting: 1, receipts: 1, count: 'fresh' });
  if (one.receipts.length || one.landing.join() !== 'only') return fail('the-only-server-left-the-landing', one);
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'RECEIPTS-KEEP-A-SERVER',
  title: 'At a full landing share the waiting receipts keep servers that no landing check needs',
  run,
}];
