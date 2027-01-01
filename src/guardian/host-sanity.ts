import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withOpsValuesText } from '../kit/ops-values/reader.js';
import { parse } from 'yaml';
import { readDeclaration } from '../cli/federation-command-inputs.js';
import { elsHostsPath, loadHostRegistry } from '../els/hosts.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { spawnElanous } from '../instance/spawn-elanous.js';
import { loadElanLedgerPolicy, rxPath } from '../kit/elan-ledger/policy.js';
import { appendRxOnce, rxRow } from '../kit/elan-ledger/rx.js';
import { loadReadinessPolicy, readinessCurrent } from '../kit/host-readiness/index.js';
import { loadReadinessContract } from '../kit/host-readiness/contract.js';
import type { SweepReport } from '../kit/host-readiness/live.js';
import { raise, readIncidents, resolve, type IncidentIo } from '../kit/incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../kit/incident/live.js';
import { LADDER_MARK } from '../kit/res-organs/situation-board.js';
import { readPolicyFile, resolveFacts } from '../kit/resource-facts/facts.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { healthReasonOf, hostRowOf, writeHost, type ReconcileReport } from '../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEventsWith, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { readWorldView } from '../resource-ledger/room-view.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import type { WorldActor } from '../resource-ledger/world-types.js';
import { viewAgentOf } from '../federation/up-plan.js';
import { seatOfFolder } from '../seat/seat-identity.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { OVER_BUDGET, stepBudget, type StepBudget } from '../loops/step-budget.js';

import { busyHosts, hygiene, type Bodies } from './heal-body.js';

import { repairSanity, type RepairPorts } from './heal-sanity.js';
import { startedHere } from '../version/node-script.js';
import { retireInProcess } from './host-sanity-retire-process.js';
import { liveLedgerCheck } from './ledger-check.js';

type Policy = { idle_min: number; watch_min: number; pinned_hours: number; pinned_cpu: number; interval_min: number; disk_passes: number; pane_timeout_ms: number; budget_ms: number; mirror_seed_timeout_ms: number; max_age_min: number; roles: Record<string, string[]> };
function policy(): Policy {
  const p: Policy = parse(withOpsValuesText('guardian-host-sanity.yaml', readFileSync(join(import.meta.dir, '../../graphs/policies/guardian-host-sanity.yaml'), 'utf8')));
  const clamp = (v: number, min: number, max: number) => {
    if (!Number.isFinite(v)) throw Error('Invalid guardian sanity policy');
    return Math.max(min, Math.min(max, Math.floor(v)));
  };
  return { ...p, idle_min: clamp(p.idle_min, 1, 1440), watch_min: clamp(p.watch_min, 1, 1440),
    pinned_hours: clamp(p.pinned_hours, 1, 168), pinned_cpu: clamp(p.pinned_cpu, 90, 100),
    roles: loadReadinessPolicy().roleChecks ?? {}, interval_min: clamp(p.interval_min, 1, 1440), disk_passes: clamp(p.disk_passes, 2, 100),
    pane_timeout_ms: clamp(p.pane_timeout_ms, 100, 60000), budget_ms: clamp(p.budget_ms, 1000, 400000),
    mirror_seed_timeout_ms: clamp(p.mirror_seed_timeout_ms, 1000, 900000), max_age_min: clamp(p.max_age_min, 1, 1440) };
}

/** A pane that can be one of two bodies of a seat. The folder alone does not say so: the CEO's own Claude tab and the organ screen
 *  sit in the same seat folder, and the repair asked els to close that tab 235 times in two days (12-23 ~ 12-25). A tab a person
 *  has open or has typed in, a session that is not an Elanous TUI, and a read-only `loop view` are never a duplicate. */
export function seatBody(p: Pick<Pane, 'kind' | 'command' | 'viewerCount' | 'personKeyAt'>): boolean {
  return !p.viewerCount && p.personKeyAt === undefined && (p.kind === undefined || p.kind === 'eln') && !viewAgentOf(p.command);
}

type Pane = { pid?: number; host: string; address: string; state: string; cwd?: string; title?: string; reach?: string;
  kind?: string; command?: string[]; viewerCount?: number; personKeyAt?: number };
type Disk = { at: string; status: string; freeMbNow: number | null; freedBytes: number };
export type Sources = {
  policy: Policy; registry?: readonly HostFact[]; actors?: readonly WorldActor[];
  federation?: { hosts: string[]; seats: Record<string, string>; path: string };
  els?: { hosts: string[]; path: string }; panes?: Pane[];
  census?: ReconcileReport; readiness?: SweepReport; disks: Map<string, Disk[]>;
  stale?: ReadonlySet<string>; // hosts whose readiness row is too old to say anything
};
type Kind = 'ghost-vm-actor' | 'shadow-actor' | 'declared-not-registered' | 'registered-not-declared'
  | 'retired-still-running' | 'untagged-provider' | 'readiness-gap' | 'disk-gc-stuck' | 'seat-ambiguous' | 'census-unavailable';
export type Finding = { kind: Kind; host: string; detail: string; command?: string; action?: 'off' | 'degrade' | 'tag' | 'retire'; instance?: string };
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const retired = (state?: string) => state === 'retired' || state === 'removed';

/** A comparison of a declaration file with the registry that has no meaning, so it is not a finding:
 *  «local» is a seat's word for «this computer», no machine name · a standby row (kept stopped or apart on purpose) need not be
 *  declared anywhere · a rented server (a spot, any cloud machine) need not stand in els/hosts.json. An owned computer that is
 *  registered and missing in a file, and every name a file declares that the registry has retired, stay findings. */
export function noDifference(file: 'els' | 'federation', host: string, row: Pick<HostFact, 'health' | 'tags'> | undefined, active: boolean): boolean {
  if (host === 'local') return true;
  if (!active) return false;                       // declared, and the registry has no such active machine: a real difference
  if (row?.health === 'reserved') return true;     // standby
  return file === 'els' && (row?.tags ?? []).some(t => t === 'billing:spot' || t.startsWith('cloud:'));
}

export function hostLedgerSanity(s: Omit<Sources, 'policy'> & {
  policy: Pick<Policy, 'roles' | 'disk_passes'> & Partial<Policy>;
}): Finding[] {
  const out: Finding[] = [];
  const mirrorRoles = new Set([...loadReadinessContract().bundles?.values() ?? []]
    .filter(b => b.enforced && b.requires.includes('gate_mirror')).flatMap(b => b.roles));
  const byId = new Map(s.actors?.map(a => [a.id, a]));
  const rows = new Map(s.registry?.map(h => [h.host, h]));
  const blind = new Set(s.census?.unavailable);
  for (const provider of blind) out.push({ kind: 'census-unavailable', host: '*', detail: provider });
  const measured = (provider: string) => !blind.has(provider) && s.census?.measured.includes(provider);
  for (const source of [s.federation, s.els]) {
    if (!source || !s.registry) continue;
    const seats = Object.entries(source === s.federation ? s.federation.seats : {});
    const declared = new Set([...source.hosts, ...seats.map(([, h]) => h)]);
    for (const host of new Set([...declared, ...rows.keys()])) {
      const row = rows.get(host);
      const active = !!row && !retired(row.state);
      if (active === declared.has(host) || (source === s.els && row?.hq && active)) continue;
      // A-DIFFERENCE-IS-SAID-ONCE (12-31: 53,267 rows in a week said that a rented server is not in els/hosts.json, a file that
      // lists the computers a person's terminal reaches; 1,361 that the seat word «local» is no registered machine; and as many
      // each that the two stopped standby machines are «not declared»). These three are no differences:
      if (noDifference(source === s.els ? 'els' : 'federation', host, row, active)) continue;
      const bound = seats.filter(([, h]) => h === host).map(([seat]) => seat);
      out.push({ kind: active ? 'registered-not-declared' : 'declared-not-registered', host,
        detail: [source.path, ...bound].join(' '), command: `vi ${quote(source.path)} && eln federation lint` });
    }
  }
  for (const [host, h] of rows) {
    const actors = [byId.get('host:' + host), byId.get('vm:' + host)].filter((a): a is WorldActor => !!a)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const tags = h.tags ?? [];
    const hits = s.census?.matches?.filter(i => i.host === host && measured(i.provider)) ?? [];
    const hit = hits.length === 1 ? hits[0] : undefined;
    if (retired(h.state)) {
      for (const a of actors) if (a.state === 'live' || a.declaredState === 'live')
        out.push({ kind: 'ghost-vm-actor', host, detail: a.id, action: 'off' });
      for (const d of s.census?.drift ?? []) {
        if (d.host !== host || d.kind !== 'retired-still-running' || !measured(d.provider)) continue;
        if (hits.length && !hits.some(i => i.provider === d.provider && i.state.toLowerCase() === 'running')) continue;
        const spot = tags.includes('billing:spot') && !tags.some(t => t === 'billing:owned' || t === 'billing:ondemand') && hit?.provider === d.provider && (hit.provider === 'gcp' ? hit.name ?? hit.id : hit.id); // what a launch answers: aws an id, gcp a name
        out.push({ kind: d.kind, host, detail: d.provider, ...(spot ? { action: 'retire', instance: spot } : {}) });
      }
      continue;
    }
    const [winner, older] = actors;
    // A standby machine is stopped on purpose: its two rows differ by design (12-31: «retire-review … terminated» for both, each round).
    if (winner && older && h.health !== 'reserved' && (winner.declaredState !== older.declaredState || JSON.stringify(winner.meta) !== JSON.stringify(older.meta)))
      out.push({ kind: 'shadow-actor', host, detail: older.id, command: `eln world show ${quote(older.id)}` });
    if (tags.includes('billing:spot') && !tags.some(t => t.startsWith('cloud:'))) {
      const safe = hit && !blind.size && !tags.includes('billing:ondemand') && !tags.includes('billing:owned') && hit.state.toLowerCase() === 'running';
      out.push({ kind: 'untagged-provider', host, detail: safe ? hit.provider : 'unknown', ...(safe ? { action: 'tag' } : {}) });
    }
    // Route reservations can already read as degraded while the actual registry still says ready.
    const health = hostRowOf(actors, host)?.health;
    const degrade = !health || health === 'ready' ? 'degrade' : undefined;
    const newest = older && winner ? winner.meta : undefined;
    const roles = new Set(newest && (Array.isArray(newest.roles) || Array.isArray(newest.tags))
      ? [...(Array.isArray(newest.roles) ? newest.roles : []), ...(Array.isArray(newest.tags) ? newest.tags : [])
        .filter(t => typeof t === 'string' && t.startsWith('role:')).map(t => t.slice(5))]
      : [...h.roles, ...tags.filter(t => t.startsWith('role:')).map(t => t.slice(5))]);
    const required = new Set([...roles].flatMap(role => s.policy.roles[role] ?? []));
    if ([...roles].some(role => mirrorRoles.has(role))) required.add('gate_mirror');
    const row = s.stale?.has(host) ? undefined : readinessCurrent(h);
    const gaps = row?.passed ? [...required].filter(id => !row.passed!.includes(id)) : [];
    if (row?.verdict === 'not-ready') out.push({ kind: 'readiness-gap', host, detail: row.failed.join(', '), action: degrade });
    else if (gaps.length)
      // READINESS-GAP-LANE-ONLY (12-21): a role-check gap closes that role's lanes (readinessBlocks · lane contract) — the whole host is
      // degraded only when no role it serves is left (12-21 08:56 gh·codex for role:hand degraded all 5 gate spots → land train 0 hosts).
      out.push({ kind: 'readiness-gap', host, detail: gaps.join(', '),
        ...([...roles].every(role => (s.policy.roles[role] ?? []).some(id => (gaps as readonly string[]).includes(id))) ? { action: degrade } : {}) });
    const passes = s.disks.get(host)?.slice(-s.policy.disk_passes);
    if (passes?.length === s.policy.disk_passes && passes.every((d, i) => d.freedBytes === 0 && d.freeMbNow !== null
      && ['held', 'pressure'].includes(d.status) && (!i || d.freeMbNow < passes[i - 1]!.freeMbNow!)))
      out.push({ kind: 'disk-gc-stuck', host, detail: passes.map(d => d.freeMbNow).join(' > ') + ' MiB', action: degrade });
  }
  const seats = new Map<string, Set<string>>();
  for (const p of s.panes ?? []) {
    if (!seatBody(p)) continue;
    if (!p.host || !p.address || p.reach === 'down' || !['working', 'idle', 'blocked'].includes(p.state)) continue;
    const seat = seatOfFolder(p.cwd ?? '') ?? /\|\s*([\w-]+)\s*$/.exec(p.title ?? '')?.[1]?.toUpperCase();
    if (!seat) continue;
    const key = p.host + '/' + seat;
    if (!seats.has(key)) seats.set(key, new Set());
    seats.get(key)!.add(p.address);
  }
  for (const [key, ids] of seats) if (ids.size > 1) out.push({ kind: 'seat-ambiguous', host: key.split('/')[0]!,
    detail: key + ' ' + [...ids].join(' '), command: [...ids].map(id => 'els pane read ' + quote(id)).join(' && ')
      + ' && printf \'Enter the stale pane address to close, or press Enter to cancel > \' && read -r stale && case "$stale" in ' + [...ids].map(quote).join('|') + ') els pane close "$stale" ;; esac' });
  return out;
}

type Options = {
  repair?: RepairPorts;
  apply?: boolean; scheduled?: boolean; now?: Date; root?: string; ledger?: string; io?: IncidentIo;
  federation?: () => Sources['federation']; panes?: () => Pane[];
  retire?: (host: string, provider: string, instance: string) => Promise<void>;
  /** External retirement worker to use in an isolated test universe. */
  retireWorker?: string;
  budgetMs?: number; body?: typeof hygiene;
  /** opens the one repair goal of an item that failed twice in a row · returns its cell id */
  goal?: (item: string, why: string, now: Date) => string | Promise<string>;
};

/** One item that could not be worked: what, why, how many runs in a row, and its repair goal. */
type FailedItem = { why: string; runs: number; cell?: string };

type FleetRow = { host: string; provider: string; market?: string; instanceId: string | null; state: string };
/** Why this server must not be retired · null = the fleet list knows this very server and no longer uses it. */
export function notToRetire(workers: readonly FleetRow[], live: readonly string[], host: string, provider: string, instance: string): string | null {
  const own = workers.filter(w => w.host === host), w = own[0];
  if (own.length !== 1 || !w || w.market !== 'spot' || w.provider !== provider) return 'unknown: the fleet list has no single spot row for it';
  if (w.instanceId !== instance) return 'unknown: another server answers to this name';
  return live.includes(w.state) ? `unknown: the fleet list still uses it (${w.state})` : null;
}
export async function retireSpot(host: string, provider: string, instance: string) {
  const spot = await import('../res-graphs/spot-workers.js');
  const d = spot.liveDeps();
  const no = notToRetire(spot.loadFleet(d.root).workers, spot.LIVE_SPOT, host, provider, instance);
  if (no) throw Error(no);
  const result = await spot.nodeRetire(d, host);
  if (result.outcome !== 'ok' || !Array.isArray(result.done) || !result.done.includes(host)) throw Error('Retirement unconfirmed');
}

/** One slow answer costs its own result only: past the budget it is «unknown» and the report is still written. */
export async function within<T>(work: Promise<T>, budget: StepBudget, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  work.catch(() => { /* a late failure belongs to an answer nobody waits for */ });
  try {
    return await Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(Error(`${name}(${OVER_BUDGET})`)), budget.timeout(2 ** 31 - 1)); })]);
  } finally { clearTimeout(timer); }
}

// The worker owns the fence until the external operation settles, including after its caller exits.
export async function fencedRetirement(dir: string, key: string, host: string, provider: string, instance: string,
  retire: NonNullable<Options['retire']>): Promise<void> {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const hostLock = join(dir, `sanity-retire-${hash(host)}.lock`);
  const receipt = join(dir, `sanity-retired-${hash(key)}.json`);
  const guard = await acquireLockAsync(hostLock, { breakDeadHolder: true, maxTries: 2 });
  try {
    if (existsSync(receipt) && JSON.parse(readFileSync(receipt, 'utf8')).key === key) return;
    await retire(host, provider, instance);
    writeFileSync(receipt + '.tmp', JSON.stringify({ key }));
    renameSync(receipt + '.tmp', receipt);
  } finally { guard.release(); }
}

function retirementWorker(root: string, dir: string, key: string, host: string, provider: string, instance: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawnElanous([dir, key, host, provider, instance],
      { bin: fileURLToPath(new URL('./host-sanity-retire.ts', import.meta.url)), stateDir: root, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let diagnostic = '';
    child.stderr?.on('data', chunk => { diagnostic = (diagnostic + String(chunk)).slice(-2000); });
    (child.stderr as (typeof child.stderr & { unref?: () => void }))?.unref?.();
    child.once('error', reject);
    child.once('close', (code, signal) => code === 0 ? resolve() : reject(Error(`Retirement worker failed (${signal ?? code ?? 'unknown'}): ${diagnostic.trim()}`)));
    child.unref();
  });
}

const BLOCKED = 'heal:sanity-blocked';
let activeRetirements = 0;
const READING_MS = 180_000; // not-policy: the source-reading phase is cut at three minutes (DIRECTOR's ruling on #57539).
export async function sanityTick(o: Options = {}) {
  let now = o.now ?? new Date();
  const root = o.root ?? effectiveInstanceRoot(), ledger = o.ledger ?? resourceLedgerPath();
  const p = policy(), dir = join(root, 'host-registry'), file = join(dir, 'sanity.json');
  const unknown: string[] = [], errors: string[] = [];
  const total = o.budgetMs ?? p.budget_ms, budget = stepBudget(total);
  const share = total / 4; // Bound the wait for the lock so its holder can finish reporting.
  // not-policy: three minutes is the ruling for the source-reading phase, in milliseconds.
  let reading = stepBudget(Math.min(o.budgetMs ?? READING_MS, READING_MS));
  let readCut = false;
  const read = <T>(name: string, fn: () => T) => {
    if (reading.left() <= 0) { readCut = true; return undefined; }
    try { return fn(); } catch (e) { unknown.push(name + ': ' + String(e)); return undefined; }
    finally { if (reading.left() <= 0) readCut = true; }
  };
  const report = <T extends { at: string }>(name: string, valid: (r: T) => boolean): T | undefined => read(name, () => {
    const r: T = JSON.parse(readFileSync(join(root, name, 'last.json'), 'utf8'));
    if (!valid(r)) throw Error('Incomplete report');
    const age = (o.now?.getTime() ?? Date.now()) - Date.parse(r.at);
    if (!(age >= 0 && age <= p.max_age_min * 60000)) throw Error('Stale report');
    return r;
  });
  if (o.apply) mkdirSync(dir, { recursive: true });
  let lock: Awaited<ReturnType<typeof acquireLockAsync>> | undefined;
  if (o.apply) {
    const taking = acquireLockAsync(file + '.lock', { breakDeadHolder: true });
    try { lock = await within(taking, budget.slice(share), 'sanity-lock'); }
    catch (e) {
      taking.then(late => late.release(), () => {});
      // The run that holds it writes the report. If none came for watch_min, that run is stuck or gone, and somebody has to know.
      const holder = read('sanity-lock holder', () => readFileSync(file + '.lock', 'utf8').trim()) ?? 'unknown';
      const lastAt = read('last report', () => Date.parse(JSON.parse(readFileSync(file, 'utf8')).at));
      appendFileSync(join(dir, 'heal.jsonl'), JSON.stringify({ at: now, by: 'HEAL', kind: 'sanity-lock', host: '*', detail: holder, action: 'skipped' }) + '\n');
      const io = o.io ?? liveIncidentIo(root, msgStoreMail('GUARDIAN'));
      if (!(lastAt && +now - lastAt < p.watch_min * 60000) && (!io || raise(io, { key: BLOCKED, by: 'WATCH', owner: 'HEAL', severity: 'P1',
        detail: `No host sanity report since ${lastAt ? new Date(lastAt).toISOString() : 'ever'}; the lock is held by ${holder}` }, now).outcome === 'refused')) errors.push(BLOCKED + ': incident refused');
      return { outcome: errors.length ? 'fail' : 'ok', skipped: true, findings: [], unknown: [String(e), ...unknown], errors };
    }
  }
  reading = stepBudget(Math.min(o.budgetMs ?? READING_MS, READING_MS));
  try {
    let last: { readingCut?: boolean; since?: Record<string, number>; bodies?: Bodies; at?: string; retired?: string[]; failedItems?: Record<string, FailedItem> } = {};
    if (o.apply) try { last = JSON.parse(readFileSync(file, 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const journalFile = join(dir, 'sanity-retirements.json');
    type Retirement = { host: string; provider: string; instance: string; key: string; retryAt?: number; refusal?: string; uncertain?: boolean; retrying?: boolean };
    let journal: { pending: Retirement[]; done: string[]; released?: { host: string; provider: string; instance: string }[] } = { pending: [], done: [] };
    if (o.apply && existsSync(journalFile)) journal = JSON.parse(readFileSync(journalFile, 'utf8'));
    const saveJournal = () => {
      writeFileSync(journalFile + '.tmp', JSON.stringify(journal));
      renameSync(journalFile + '.tmp', journalFile);
    };
    if (o.scheduled && !last.readingCut && !journal.pending.length && last.at && now.getTime() - Date.parse(last.at) < p.interval_min * 60000)
      return { outcome: 'ok', skipped: true, findings: [], unknown, errors };
    // HEAL-SANITY-BOUNDED (12-23): the readiness graph measures every host each 5 minutes. Running that whole sweep here again waited for
    // its lock and passed this node's 420 s, so nothing below ever ran. Its rows are read below; an old report is «unknown».
    now = o.now ?? new Date();
    const federation = read('federation', o.federation ?? (() => {
      const { config, path } = readDeclaration();
      if (!config || !path) throw Error('Declaration unavailable');
      return { path, hosts: Object.keys(config.hosts), seats: Object.fromEntries(Object.entries(config.seats).map(([k, v]) => [k, v.host])) };
    }));
    const els = read('els', () => {
      const path = elsHostsPath(root);
      if (!existsSync(path)) throw Error('Missing hosts file');
      const r = loadHostRegistry(path);
      if (r.problem || r.rejected.length) throw Error('Invalid hosts file');
      return { path, hosts: r.hosts.filter(h => h.kind !== 'herdr').map(h => h.name) };
    });
    const panes = read('panes', o.panes ?? (() => {
      const left = reading.left(), r = spawnSync('els', ['ls', '--json'], { encoding: 'utf8', timeout: reading.timeout(p.pane_timeout_ms) });
      if (left <= p.pane_timeout_ms && r.error && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') readCut = true;
      if (r.status !== 0) throw r.error ?? Error('Pane list failed');
      const rows = JSON.parse(r.stdout).panes;
      if (!Array.isArray(rows)) throw Error('Invalid pane list');
      // A row that does not say what runs in it is unknown, never a duplicate. The body check keeps reading no pid from here, as before.
      return (rows as Pane[]).map(({ pid: _pid, ...p }) => ({ ...p, kind: p.kind ?? 'unknown' }));
    }));
    const disks = new Map<string, Disk[]>();
    const registryFacts = (actors: readonly WorldActor[]) => {
      const facts = o.ledger ? { policy: null, warning: null } : readPolicyFile();
      if (facts.warning) unknown.push(facts.warning);
      return resolveFacts({ actors, now, ledger: null, policy: facts.policy });
    };
    const world = read('registry', () => {
      const events = readResourceLedger(ledger);
      if (!events.length) throw Error('Empty ledger');
      for (const e of events) {
        if (e.event !== 'world-actor' || !['host', 'vm'].includes(e.actor.kind) || !e.actor.meta?.diskGc) continue;
        const host = e.actor.host ?? e.actor.id.slice(e.actor.id.indexOf(':') + 1);
        const d = e.actor.meta.diskGc as Disk;
        const history = disks.get(host) ?? [];
        const age = now.getTime() - Date.parse(d.at);
        if (history.at(-1)?.at !== d.at && age >= 0 && age <= p.max_age_min * 60000) history.push(d);
        disks.set(host, history.slice(-p.disk_passes));
      }
      const actors = foldWorld(events, now).actors.filter(a => a.kind === 'host' || a.kind === 'vm');
      const f = registryFacts(actors);
      return { actors, registry: [...f.hosts, ...f.retiredHosts ?? []] };
    });
    const census = report<ReconcileReport>('host-registry/reconcile', r =>
      [r.measured, r.unavailable, r.drift, r.matches ?? []].every(Array.isArray)
      && (r.matches ?? []).every(m => typeof m.state === 'string'));
    const cutReading = () => {
      unknown.push('reading(over budget): incomplete list; no servers retired');
      const result = { ...last, at: now.toISOString(), outcome: 'ok', findings: [] as Finding[], unknown, errors, readingCut: true };
      if (o.apply) { writeFileSync(file + '.tmp', JSON.stringify(result)); renameSync(file + '.tmp', file); }
      return result;
    };
    if (readCut || reading.left() <= 0) return cutReading();
    const stale = new Set((world?.registry ?? []).flatMap(h => {
      const row = h.state === 'active' ? readinessCurrent(h) : undefined;
      return row && !(+now - Date.parse(row.at) <= p.max_age_min * 60000) ? [h.host] : [];
    }));
    for (const host of stale) unknown.push('readiness ' + host + ': Stale report');
    const sources = { ...world, policy: p, disks, federation, els, panes, census, stale };
    const findings = hostLedgerSanity(sources);
    // A pending operation is retried even if the provider no longer reports the instance as running.
    // Its registry and fleet identity are checked again immediately before the call.
    if (census && world) for (const item of journal.pending) {
      if (!census.measured.includes(item.provider) || census.unavailable.includes(item.provider)) continue;
      if (!findings.some(f => f.action === 'retire' && f.host === item.host && f.detail === item.provider && f.instance === item.instance))
        findings.push({ kind: 'retired-still-running', host: item.host, detail: item.provider, action: 'retire', instance: item.instance });
    }
    if (reading.left() <= 0) return cutReading();
    // Retain a released identity only while this exact observed mismatch can recur.
    if (o.apply && census && world && journal.released?.length) {
      const before = journal.released.length;
      journal.released = journal.released.filter(r => !census.measured.includes(r.provider) || census.unavailable.includes(r.provider)
        || findings.some(f => f.action === 'retire' && f.host === r.host && f.detail === r.provider && f.instance === r.instance));
      if (journal.released.length !== before) saveJournal();
    }
    const result = { at: now.toISOString(), findings, unknown, errors };
    if (!o.apply) return { outcome: 'ok', ...result };
    const by = 'GUARDIAN', done = new Set([...(last.retired ?? []), ...journal.done]);
    // HEAL-ONE-SERVER-ONE-FAILURE (12-23): one spot whose identity did not match failed the whole run, while every other server had been
    // worked. Each error is one named item (`<item>: <why>`); the rest is worked to the end and the run is done.
    const io = o.io ?? liveIncidentIo(root, msgStoreMail(by));
    const open = new Set(io && readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key));
    const rx = loadElanLedgerPolicy();
    for (const kind of new Set(findings.map(f => f.kind))) try {
      const group = findings.filter(f => f.kind === kind), key = 'host-sanity:' + kind;
      const detail = group.map(f => f.host + ' ' + f.detail).join(', ');
      if (!open.has(key) && (!io || raise(io, { key, owner: by, by, severity: 'P1', detail: kind + ' ' + detail }, now).outcome === 'refused'))
        errors.push(key + ': incident refused');
      appendRxOnce(rxPath(root, 'guardian', {}, rx), group.flatMap(f => f.command ? [rxRow({
        id: key + ':' + f.host + ':' + f.detail, elan: by, actor: 'OP', kpi: kind, symptom: f.host + ' ' + f.detail,
        door: f.command, verify: kind + ' == 0', due: new Date(now.getTime() + rx.rx.handoffDueMin * 60000).toISOString(),
      }, now, rx)] : []));
    } catch (e) { errors.push(kind + ': ' + String(e)); }
    const ghosts = findings.filter(f => f.action === 'off');
    if (ghosts.length) recordWorldEventsWith(ledger, events => {
      const actors = foldWorld(events, now).actors;
      return ghosts.flatMap(f => {
        const a = actors.find(x => x.id === f.detail);
        if (!a || a.declaredState !== 'live' || !retired(hostRowOf(actors, f.host)?.state)) return [];
        return [{ event: 'world-actor' as const, at: result.at, by, actor: { id: a.id, kind: a.kind, mode: 'owner' as const, owner: by, declaredState: 'off' as const } }];
      });
    });
    const degraded = new Set<string>();
    const updated = new Map<string, readonly string[]>();
    let retireTimeouts = 0;
    let retirementsLeft = findings.filter(f => f.action === 'retire' && f.instance).length;
    const fallbackShare = budget.left() / (retirementsLeft + 1);
    for (const finding of findings) { const { host, kind, action, detail, instance } = finding; try {
      if (!action || action === 'off' || (action === 'degrade' && degraded.has(host))) continue;
      const current = hostRowOf(world?.actors ?? [], host);
      if (!current?.registered) throw Error('Missing registry actor');
      if (action === 'retire' && instance) {
        const share = budget.left() / (retirementsLeft-- + 1);
        const pending = journal.pending.find(r => r.host === host && r.provider === detail && r.instance === instance);
        const key = pending?.key ?? [host, detail, instance, census?.at].join('/');
        if (!done.has(key) && retired(current.state)) {
          const item: Retirement = pending ?? { host, provider: detail, instance, key };
          // Keep the refusal visible, but do not ask the same host again before its retry time.
          if (item.refusal && item.retryAt && +now < item.retryAt) { errors.push(host + ': ' + item.refusal); continue; }
          const actors = readWorldView(ledger, now).actors;
          const live = registryFacts(actors).retiredHosts?.find(h => h.host === host);
          if (!live?.tags?.includes('billing:spot') || !retired(hostRowOf(actors, host)?.state)
            || live.tags.some(t => t === 'billing:ondemand' || t === 'billing:owned' || (t.startsWith('cloud:') && t !== 'cloud:' + detail))) {
            const refusal = 'Error: Retirement requires a matching spot registry row';
            const released = journal.released ??= [];
            const same = (r: { host: string; provider: string; instance: string }) => r.host === host && r.provider === detail && r.instance === instance;
            if (pending && !item.uncertain && item.refusal === refusal && item.retryAt && +now >= item.retryAt) {
              journal.pending = journal.pending.filter(r => r !== item);
              if (!released.some(same)) released.push({ host, provider: detail, instance });
            } else if (pending || !released.some(same)) {
              item.refusal = refusal;
              item.retryAt = +now + p.interval_min * 60000;
              if (!pending) journal.pending.push(item);
            }
            saveJournal();
            throw Error('Retirement requires a matching spot registry row');
          }
          if (journal.released?.some(r => r.host === host && r.provider === detail && r.instance === instance)) {
            journal.released = journal.released.filter(r => !(r.host === host && r.provider === detail && r.instance === instance));
            saveJournal();
          }
          if (!pending) { journal.pending.push(item); saveJournal(); }
          if (item.refusal || item.retryAt) { delete item.refusal; delete item.retryAt; saveJournal(); }
          const hash = (value: string) => createHash('sha256').update(value).digest('hex');
          const hostLock = join(dir, `sanity-retire-${hash(host)}.lock`);
          const receipt = join(dir, `sanity-retired-${hash(key)}.json`);
          const hasReceipt = () => existsSync(receipt) && JSON.parse(readFileSync(receipt, 'utf8')).key === key;
          // A retried operation can have crossed the provider boundary before a crash.
          // A durable success receipt resolves that uncertainty without another call.
          if (item.uncertain && item.retrying && !hasReceipt())
            throw Error('Retirement outcome unknown; previous attempt may still be running');
          // A production retirement owns its fence in a separate process: a synchronous stall
          // cannot stop this tick, and a late provider call remains fenced after this parent exits.
          let work: Promise<void>;
          const retirementBudget = budget.left() > 0 ? budget.slice(share) : stepBudget(retireTimeouts ? 1 : fallbackShare);
          if (o.retire || o.retireWorker) {
            const guard = await acquireLockAsync(hostLock, { breakDeadHolder: true, maxTries: 2, retryBusyMs: 1 });
            try {
              const confirmed = hasReceipt();
              if (!confirmed) { item.uncertain = true; item.retrying = !!pending; saveJournal(); }
              work = confirmed ? Promise.resolve() : Promise.resolve().then(() => o.retire
                ? o.retire(host, detail, instance)
                : retireInProcess(host, detail, instance, Math.max(1, Math.floor(retirementBudget.timeout(2 ** 31 - 1) * 0.8)), o.retireWorker)).then(() => {
                writeFileSync(receipt + '.tmp', JSON.stringify({ key }));
                renameSync(receipt + '.tmp', receipt);
              });
            } catch (e) { guard.release(); throw e; }
            activeRetirements++;
            work = work.finally(() => { activeRetirements--; guard.release(); });
          } else {
            const confirmed = hasReceipt();
            if (!confirmed) { item.uncertain = true; item.retrying = !!pending; saveJournal(); }
            work = confirmed ? Promise.resolve() : retirementWorker(root, dir, key, host, detail, instance);
          }
          try { await within(work, retirementBudget, 'retire'); }
          catch (e) {
            if (!(e instanceof Error && e.message === `retire(${OVER_BUDGET})`) && item.uncertain) { delete item.uncertain; delete item.retrying; saveJournal(); }
            const refusal = String(e);
            if (refusal.includes(OVER_BUDGET)) retireTimeouts++;
            if (refusal.includes('unknown: the fleet list still uses it (ready)') || refusal.includes('unknown: the fleet list still uses it (draining)')) {
              item.refusal = refusal;
              item.retryAt = +now + p.interval_min * 60000;
              saveJournal();
            }
            throw e;
          }
          done.add(key);
          journal.pending = journal.pending.filter(r => r.key !== key);
          journal.done = [...new Set([...journal.done, key])];
          saveJournal();
        }
      } else if (current.state === 'active') {
        if (action === 'degrade' && current.health && current.health !== 'ready') continue;
        if (action === 'tag' && current.tags.some(t => t.startsWith('cloud:'))) continue;
        const plan = writeHost({ host, by, reason: kind + ' ' + detail, ...(action === 'tag'
          ? { op: 'tag', addTags: ['cloud:' + detail] } : { op: 'set', health: 'degraded' }) }, { ledgerPath: ledger, now,
          guard: row => !!row?.registered && row.state === 'active' && row.health === current.health
            && JSON.stringify(row.tags) === JSON.stringify(updated.get(host) ?? current.tags) });
        if (plan.result !== 'applied' && plan.result !== 'noop') throw Error(plan.why);
        if (plan.result === 'applied' && plan.after) updated.set(host, plan.after.tags);
        if (action === 'degrade') degraded.add(host);
      }
    } catch (e) { errors.push(host + ': ' + String(e)); } }
    // SERVER-CLOSE-REOPEN-DOOR: this step closes a server on one «not ready» and nothing opened it again: on 12-23 four servers stayed closed
    // after a ready check and missed an install, and on that morning people opened seven by hand. What this step closed for that reason, it
    // opens on a ready check measured after the closing. A server somebody else closed is not touched.
    const reopened: string[] = [], gap = new Set(findings.filter(f => f.kind === 'readiness-gap' || f.kind === 'disk-gc-stuck').map(f => f.host));
    const back = (world?.registry ?? []).filter(h => !h.hq && h.state === 'active' && (h.registryHealth === 'degraded' || h.registryHealth === 'down') && !stale.has(h.host) && !gap.has(h.host) && readinessCurrent(h)?.verdict === 'ready');
    let events: ReturnType<typeof readResourceLedger> | undefined;
    for (const h of back) try {
      events ??= readResourceLedger(ledger);
      // DOWN-SERVER-COMES-BACK: the ladder closes a server whose preparation failed as «down»; the ready check is what its class waits for (boot-failure.back).
      const why = healthReasonOf(events, h.host);
      if (!why?.startsWith(h.registryHealth === 'down' ? `${LADDER_MARK} boot-failure` : 'readiness-gap ')) continue;
      const plan = writeHost({ op: 'set', host: h.host, by, health: 'ready', reason: `readiness ready at ${readinessCurrent(h)!.at}, measured after the closing` },
          { ledgerPath: ledger, now, guard: row => row?.state === 'active' && row.health === h.registryHealth && row.registryHealthRevision === h.registryHealthRevision });
      if (plan.result === 'applied') reopened.push(h.host);
    } catch (e) { errors.push(h.host + ': reopen: ' + String(e)); }
    const since: Record<string, number> = {};
    // An unreadable input is not evidence that its previous findings closed.
    for (const [key, start] of Object.entries(last.since ?? {})) {
      const kind = key.split('/')[0]!;
      if (!world || kind === 'seat-ambiguous' && !panes || kind.includes('declared') && (!els || !federation)
        || kind === 'census-unavailable' && !census || kind === 'readiness-gap' && stale.has(key.split('/')[1]!)) since[key] = start;
    }
    const overdue: string[] = [];
    for (const f of findings) {
      const key = [f.kind, f.host, f.kind === 'seat-ambiguous' ? f.detail.split(' ')[0] :
        f.kind.includes('declared') || f.kind === 'census-unavailable' ? f.detail : ''].join('/');
      since[key] = last.since?.[key] ?? +now;
    }
    for (const [key, start] of Object.entries(since)) if (+now - start >= p.watch_min * 60000) overdue.push(key);
    if (io && open.has(BLOCKED)) resolve(io, BLOCKED, { by: 'WATCH', why: 'A run took the lock and reports' }, now);
    if (io) {
      const key = 'heal:sanity-overdue';
      if (overdue.length) {
        const told = raise(io, { key, by: 'WATCH', owner: 'HEAL', severity: 'P1', detail: overdue.join(', ') }, now);
        if (told.outcome === 'refused') errors.push(`${key}: incident refused: ${told.error}`);
      } else if (!unknown.length && open.has(key)) resolve(io, key, { by: 'WATCH', why: 'No overdue findings' }, now);
    }
    // The hosts are asked while the repairs run, so neither waits for the other.
    const bodies: Bodies = {};
    const asked = (async () => {
      if (!(o.body || !o.ledger) || !o.scheduled || !world) return;
      const queue = world.registry.filter(h => !h.hq && h.state === 'active' && h.health !== 'unhealthy');
      const lanes = loadReadinessPolicy().sweep.concurrency;
      const each = budget.left() / Math.ceil(queue.length / lanes); // silent hosts in every lane still leave the others their turn
      await Promise.all(Array.from({ length: Math.min(queue.length, lanes) }, async () => {
        while (queue.length) {
          const { host } = queue.shift()!;
          if (budget.skip(host, unknown)) continue;
          try { bodies[host] = await within((o.body ?? hygiene)(host, root, +now, p, last.bodies?.[host], () => busyHosts(root).has(host),
            undefined, undefined, (panes ?? []).flatMap(p => p.host === host && p.state === 'idle' && p.pid ? [p.pid] : [])), budget.slice(each), host); }
          catch (e) { unknown.push(host + ': ' + String(e)); }
        }
      }));
    })();
    if (findings.length && (!o.ledger || o.repair?.census && o.repair.seats && o.repair.close))
      await repairSanity(sources, findings, root, ledger, now, { io, ...o.repair }, errors, budget, total);
    else if (o.ledger && o.repair?.mirror)
      await repairSanity(sources, findings.filter(f => f.kind === 'readiness-gap'), root, ledger, now, { io, ...o.repair }, errors, budget, total);
    await asked;
    // THE-LEDGER-IS-CHECKED-AGAINST-THE-MACHINES: after the round's own work, in what is left of its time; it never stops the round.
    if (o.scheduled && !o.ledger && world) try { const said = await liveLedgerCheck(root, world.registry, census, () => Date.now(), () => budget.left()); if (typeof said === 'string') unknown.push(said); }
      catch (e) { unknown.push('ledger check: ' + String(e)); }
    const capabilityTagDrift = o.ledger ? undefined : report<SweepReport>('host-readiness', r =>
      Number.isInteger(r.capabilityTagDrift) && r.measured > 0)?.capabilityTagDrift ?? null;
    // Twice in a row = the next run will not cure it either: one repair goal for that item, and the run is still done.
    const failedItems: Record<string, FailedItem> = {}, goal = o.goal ?? (o.ledger ? undefined : async (item: string, why: string, at: Date) => (await import('../kit/director-catch/surgery-live.js')).liveRepairGoal(root, 'GUARDIAN')(`host check of ${item}`, why, at));
    for (const line of errors) {
      const cut = line.indexOf(': '), item = cut > 0 ? line.slice(0, cut) : line, before = last.failedItems?.[item];
      failedItems[item] ??= { why: line.slice(cut > 0 ? cut + 2 : 0), runs: (before?.runs ?? 0) + 1, ...(before?.cell ? { cell: before.cell } : {}) };
    }
    if (goal) for (const [item, f] of Object.entries(failedItems)) if (f.runs > 1 && !f.cell)
      try { f.cell = await goal(item, f.why, now); } catch (e) { unknown.push(`repair goal of ${item}: ${String(e)}`); } // no cell on the item: the next run asks again
    journal.done = journal.done.filter(k => !census || k.endsWith('/' + census.at));
    saveJournal();
    const saved = { ...result, readingCut: false, capabilityTagDrift, since, sanityOpen: Object.keys(since).length, overdue, bodies: o.scheduled ? bodies : last.bodies, failedItems, reopened, outcome: 'ok', retired: [...done].filter(k => !census || k.endsWith('/' + census.at)) };
    writeFileSync(file + '.tmp', JSON.stringify(saved));
    renameSync(file + '.tmp', file);
    return saved;
  } finally { lock?.release(); }
}

if (startedHere(import.meta)) {
  const r = await sanityTick({ apply: true, scheduled: true });
  console.log(JSON.stringify({ outcome: r.outcome, ...(r.errors.length ? { why: r.errors.join(' · ').slice(0, 300) } : {}), findings: r.findings.length, unknown: r.unknown, errors: r.errors }));
  if (!activeRetirements) process.exit(); // A late retirement must retain its fence and write its receipt.
}
