// The homeostasis scene pack — ONE sim world (`eln --test sim run --pack homeostasis` · 내부 문서 `FEDERATION-HOMEOSTASIS` §6
// `fed/HOMEOSTASIS`) that doubles as the weekly chaos drill (graphs/triggers/homeostasis-drill.yaml). Every scene runs the REAL kit
// (spec from the repo agent.yaml · judge · ladder · lease · playbooks · inner sample · fold over a real msg store) inside its own test
// universe; S1 · S2 · E1 run the REAL inner sidecar as a separate process (hung turn · killed · busy-hung). Only the outside world is
// a port: hosts' disks/loads, product doors, the Telegram send. Expectations are literals (OP rule 11 — never the product's own
// constants or renderers).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import type { DailyRegressionScenario } from '../../ux-sim/sim-world/daily-regression/scenarios.js';
import { loadAgentHomeostasis, parseHomeostasis, parseKitPolicy, readKitPolicyRaw, type HomeostasisSpec, type KitPolicy } from './spec.js';
import { readFact, readJson, readQueue, appendJsonl, heartbeatPath, queueIndexPath, selfHealedRatio, writeJsonAtomic, type Heartbeat } from './ledger.js';
import { innerSample, type InnerPorts, type InnerState } from './inner.js';
import { judgeDuty, ladderStep, type LadderState, type FactRead } from './judge.js';
import { outerPass, type FindingRow, type OuterPorts } from './outer.js';
import { acquireLease, leaseDir, leaseHolder, releaseLease, renewLease } from './lease.js';
import { loadRoomPolicy } from '../../guardian/host-room.js';
import { runPlaybook, repoText, type KitPorts, type KitState } from './playbook.js';
import { probePushWith } from './probe-live.js';
import { buildPulse } from './probe.js';
import { gateRow } from './gate.js';

const REPO = resolve(import.meta.dir, '../../..');
const MIN = 60_000;
type Ctx = Parameters<DailyRegressionScenario['run']>[0];
type Outcome = Awaited<ReturnType<DailyRegressionScenario['run']>>;

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
class Expect {
  readonly fails: string[] = [];
  constructor(private readonly ctx: Ctx) {}
  eq(label: string, got: unknown, want: unknown): void {
    const g = JSON.stringify(got); const w = JSON.stringify(want);
    this.ctx.note('check', { label, got: g, want: w, ok: g === w });
    if (g !== w) this.fails.push(`${label}: got ${g} want ${w}`);
  }
  raw(label: string, value: unknown): void { this.ctx.note('raw', { label, value }); }
  done(): Outcome { return this.fails.length ? { ok: false, diff: this.fails.join('\n') } : { ok: true }; }
}
const policy = (): KitPolicy => parseKitPolicy(readKitPolicyRaw()).policy!;
const agentBlock = (id: string): Record<string, unknown> => (parse(readFileSync(join(REPO, 'graphs', 'loop-agents', id, 'agent.yaml'), 'utf8')) as { homeostasis: Record<string, unknown> }).homeostasis;
const repoSpec = (id: string): HomeostasisSpec => { const r = loadAgentHomeostasis(id); if (!r.spec) throw new Error(`${id}: ${r.errors.join(' · ')}`); return r.spec; };
const home = (u: string, id: string): string => { const d = join(u, 'loop-agents', id); mkdirSync(d, { recursive: true }); return d; };
const iso = (ms: number): string => new Date(ms).toISOString();
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const cmdline = (pid: number): string => { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/gu, ' '); } catch { return spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout ?? ''; } };

/** Every GUARDIAN duty fact fresh at `atMs` (the agent is healthy) — scenes then age the ones they break. */
function seedGuardian(u: string, atMs: number): void {
  const h = home(u, 'guardian');
  writeFileSync(join(h, 'last-pulse.json'), JSON.stringify({ at: iso(atMs), world: [], kpi: [] }));
  for (const duty of ['disk-pressure', 'credential-expiry']) { appendJsonl(join(u, 'homeostasis', 'emergency.jsonl'), { at: iso(atMs), kind: 'playbook-done', duty, by: 'GUARDIAN' }); writeJsonAtomic(join(u, 'homeostasis', 'duty-facts', `guardian.${duty}.GUARDIAN.json`), { at: iso(atMs), by: 'GUARDIAN', duty }); }
  appendJsonl(join(u, 'resource-ledger', 'events.jsonl'), { event: 'world-actor', at: iso(atMs), by: 'loop:guardian/lease', actor: { id: 'host:host-b' } });
  // the auditor's prescription ledger exists and holds nothing open (a missing ledger is «unmeasured» — MF3)
  mkdirSync(join(u, 'coord-homeostasis'), { recursive: true }); appendFileSync(join(u, 'coord-homeostasis', 'prescriptions.jsonl'), '');
}
function heartbeatAt(agent: string, atMs: number, extra: Partial<Heartbeat> = {}): Heartbeat {
  return { schema: 'homeostasis.heartbeat/1', agent, at: iso(atMs), pid: 1, seq: 1, startedAt: iso(atMs), status: 'ok', duties: [], vitals: [], healed: { action: null, line: null, at: null }, restarts: 0, restartsExhausted: false, ...extra };
}

// ── the outside world of the kit (hosts · doors · cards) ───────────────────────────────────────────────────────────────────
interface FakeKit {
  ports: KitPorts; disk: Record<string, number | null>; load: Record<string, number | null>; relief: Record<string, number>; health: Record<string, string>;
  doors: string[]; cards: string[]; rows: Array<Record<string, unknown>>; briefs: Record<string, string>; rx: Array<Record<string, unknown>>; consumed: Array<Record<string, unknown>>; reaped: string[];
  texts: Record<string, string | null>; procs: Record<number, string>; state: KitState; reticks: string[];
  deputies: string[]; restarts: string[]; measures: Record<string, string[]>;
}
function fakeKit(hosts: string[], o: { now: () => Date; knowhow?: string | null } = { now: () => new Date() }): FakeKit {
  const k: FakeKit = {
    disk: {}, load: {}, relief: {}, health: Object.fromEntries(hosts.map(h => [h, 'healthy'])), doors: [], cards: [], rows: [], briefs: {}, rx: [], consumed: [], reaped: [], texts: {}, procs: {}, reticks: [], deputies: [], restarts: [], measures: {},
    state: { unreachable: {}, excluded: [] }, ports: null as unknown as KitPorts,
  };
  const cardSeen = new Set<string>();
  k.ports = {
    now: o.now,
    hosts: () => hosts.map(h => ({ host: h, hq: h === hosts[0], health: k.health[h]!, note: null })),
    reachable: () => true,
    diskSpace: h => k.disk[h] == null ? null : ({ freeGb: (100 - k.disk[h]!) * 10, totalGb: 1000 }),
    roomPolicy: () => ({ ...loadRoomPolicy(), homeostasis_hq_apply: true }),
    runDoor(h, argv) { k.doors.push(`${h}: ${argv.join(' ')}`); if (argv.includes('--worktrees') && k.relief[h] !== undefined) k.disk[h] = k.relief[h]!; return { ok: true, line: 'ok' }; },
    setHealth(h, health) { k.health[h] = health; return true; },
    creds: () => [],
    retick: a => { k.reticks.push(a); return { ok: true, line: `retick ${a}` }; },
    deputy: a => { k.deputies.push(a); return { ok: true, line: `deputy for ${a}` }; },
    restart: a => { k.restarts.push(a); return { ok: true, line: `restart ${a}` }; },
    measure: a => (k.measures[a]?.length ? k.measures[a]!.shift()! : null),
    card(key, line) { if (!cardSeen.has(key)) { cardSeen.add(key); k.cards.push(line); } },
    row: r => { k.rows.push(r); },
    readState: () => k.state, writeState: s => { k.state = s; },
    readText: rel => (rel in k.texts ? k.texts[rel]! : repoText(rel)),
    knowhow: owner => (o.knowhow !== undefined ? o.knowhow : repoText(`graphs/loop-agents/${owner}/knowhow.md`)),
    brief: (owner, duty, text) => { k.briefs[`${owner}.${duty}`] = text; },
    prescriptions: () => k.rx.filter(r => !k.consumed.some(c => c.finding === r.finding)),
    consume: (row, r) => { k.consumed.push({ finding: row.finding, agent: row.agent ?? null, owner: r.owner ?? null, executed: r.executed, by: r.by, trail: r.trail, ...(r.before !== undefined ? { before: r.before, after: r.after } : {}) }); },
    reap(h, pid, match) { const c = k.procs[pid]; if (c === undefined) return { ok: true, line: 'gone' }; if (!c.includes(match)) return { ok: false, line: 'mismatch' }; k.reaped.push(`${h}:${pid}`); delete k.procs[pid]; return { ok: true, line: 'reaped' }; },
    loadRatio: h => k.load[h] ?? null,
  };
  return k;
}
const runOpts = (by: string, duty: string, degraded = true) => ({ by, degraded, forbidArgv: ['release', 'cut', 'publish', 'tag', 'push', 'merge', 'land'], owner: 'guardian', duty });

// ── the outer pass ports over a universe (facts and heartbeats are real files · cards/doors are recorded) ─────────────────────
interface FakeOuter {
  ports: OuterPorts; now: { ms: number }; cards: string[]; digests: string[]; records: string[]; kills: number[]; spawns: string[]; doors: string[]; playbooks: string[];
  ladder: Record<string, LadderState>; peers: Record<string, string | null>; trig: Record<string, boolean | null>;
  marks: Record<string, Record<string, string>>; findings: FindingRow[]; order: string[]; seats: Record<string, string | null>;
}
function fakeOuter(u: string, kit: FakeKit, specs: Record<string, HomeostasisSpec>, o: { isInner?: (id: string, pid: number) => boolean; duringRun?: (f: FakeOuter) => void } = {}): FakeOuter {
  const f: FakeOuter = { now: { ms: Date.now() }, cards: [], digests: [], records: [], kills: [], spawns: [], doors: [], playbooks: [], ladder: {}, peers: {}, trig: {}, marks: {}, findings: [], order: [], seats: {}, ports: null as unknown as OuterPorts };
  const lastCard: Record<string, number> = {};
  f.ports = {
    now: () => new Date(f.now.ms),
    spec: id => specs[id] ?? null,
    fact: (id, ob) => readFact(ob, u, join(u, 'loop-agents', id), f.now.ms, specs[id]?.skewToleranceMin ?? 5),
    heartbeat: id => readJson<Heartbeat>(heartbeatPath(u, id)),
    innerPid: id => { const p = join(u, 'homeostasis', 'inner', `${id}.pid`); return existsSync(p) ? Number(readFileSync(p, 'utf8')) : null; },
    isInner: (id, pid) => (o.isInner ? o.isInner(id, pid) : false),
    kill: pid => { f.kills.push(pid); try { process.kill(pid, 'SIGKILL'); return true; } catch { return false; } },
    spawnInner: id => { f.spawns.push(id); return { ok: true, line: 'scene spawn' }; },
    door: argv => { f.doors.push(argv.join(' ')); f.order.push(`door ${argv.join(' ')}`); return { ok: true, line: 'ok' }; },
    readLadder: () => ({ ...f.ladder }), writeLadder: s => { f.ladder = { ...s }; },
    acquire: (key, holder, ttl) => acquireLease(leaseDir(u), key, holder, ttl, new Date(f.now.ms)),
    renew: (key, holder, gen, ttl) => renewLease(leaseDir(u), key, holder, gen, ttl, new Date(f.now.ms)),
    release: (key, holder, gen) => releaseLease(leaseDir(u), key, holder, gen),
    playbook: (owner, duty, by, degraded, _spec, onStep) => {
      f.playbooks.push(`${by}:${owner}/${duty.id}`); f.order.push(`playbook ${duty.id}`); o.duringRun?.(f);
      const r = runPlaybook(duty.playbook, duty.recipe, onStep ? { ...kit.ports, row: row => { kit.ports.row(row); onStep(); } } : kit.ports, { ...runOpts(by, duty.id, degraded), owner });
      kit.rows.push({ kind: 'playbook-done', duty: duty.id, by }); return r;
    },
    card: (key, line, repeat) => { const l = lastCard[key]; if (l !== undefined && f.now.ms - l < repeat * MIN) return false; lastCard[key] = f.now.ms; f.cards.push(line); f.order.push('card'); return true; },
    digest: line => { f.digests.push(line); },
    record: (agent, _kind, subject, why, extra) => { f.records.push(`${agent} ${subject} ${String(extra.rung ?? '')}`); void why; },
    facts: () => { /* duty facts are covered by the inner scenes */ },
    outerBeat: (as, at) => { f.peers[as] = at; },
    peerBeat: as => f.peers[as] ?? null,
    address: id => (specs[id]?.address ?? id.toUpperCase()),
    triggerRegistered: id => (id in f.trig ? f.trig[id]! : true),
    readMarks: as => ({ ...(f.marks[as] ?? {}) }), writeMarks: (as, m) => { f.marks[as] = { ...m }; },
    finding: row => { f.findings.push(row); },
    seatPulse: seat => f.seats[seat] ?? null,
  };
  return f;
}
const ringFresh = (f: FakeOuter, ...watchers: string[]) => { for (const w of watchers) f.peers[w] = iso(f.now.ms); };

// ── the real inner sidecar ─────────────────────────────────────────────────────────────────────────────────────────────────
function startSidecar(u: string, agent: string, block: Record<string, unknown>, maxSamples: number, hangAfter?: number): ChildProcess {
  mkdirSync(join(u, 'homeostasis', 'inner'), { recursive: true }); home(u, agent);
  const specPath = join(u, `${agent}.spec.json`); writeFileSync(specPath, JSON.stringify(block));
  return spawn(process.execPath, [join(import.meta.dir, 'scene-sidecar.ts'), u, agent, specPath, String(maxSamples), ...(hangAfter ? [String(hangAfter)] : [])],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELANOUS_HOMEOSTASIS_NO_NOTIFY: '1' } });
}
const exited = (c: ChildProcess, ms: number) => new Promise<number | null>(r => { if (c.exitCode !== null) return r(c.exitCode); const t = setTimeout(() => r(null), ms); c.once('exit', code => { clearTimeout(t); r(code); }); });
const waitFor = async (pred: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await sleep(100); } return pred(); };
const innerActions = (u: string): string[] => existsSync(join(u, 'inner-actions.jsonl')) ? readFileSync(join(u, 'inner-actions.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => (JSON.parse(l) as { action: string }).action) : [];

// ── scenes ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const S1: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  writeFileSync(join(home(u, 'guardian'), 'last-pulse.json'), JSON.stringify({ at: iso(t0 - 30 * MIN) }));   // the main tick froze 30 min ago
  // … inside a turn that never ends (an orphaned sleep — init reaps it, so «gone» is real, not a zombie of this process)
  const hungPid = Number(spawnSync('sh', ['-c', 'nohup sleep 600 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout.trim());
  const lock = join(u, 'graph-runs', 'guardian', '.tick.lock'); mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner'), `${hungPid}\nscene\n`); utimesSync(join(lock, 'owner'), new Date(t0 - 30 * MIN), new Date(t0 - 30 * MIN));
  const c = startSidecar(u, 'guardian', { ...agentBlock('guardian'), inner: { sample_sec: 1 } }, 3);
  const code = await exited(c, 30_000);
  const hb = readJson<Heartbeat>(heartbeatPath(u, 'guardian'));
  x.raw('inner-actions', readFileSync(join(u, 'inner-actions.jsonl'), 'utf8').trim());
  x.raw('heartbeat', JSON.stringify({ status: hb?.status, duties: hb?.duties.map(d => `${d.id}:${d.state}`) }));
  x.eq('sidecar exit', code, 0);
  x.eq('self-heal actions in order', innerActions(u), ['cancel-turn', 're-tick']);
  x.eq('hung turn pid gone (exact SIGTERM)', await waitFor(() => !alive(hungPid), 3000), true);
  x.eq('pulse duty after re-tick', hb?.duties.find(d => d.id === 'pulse')?.state, 'ok');
  const kit = fakeKit(['host-b']); const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') }); ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN');
  const r = outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports);
  x.raw('outer rows', r.rows.map(row => `${row.duty} ${row.state} ${row.rung} ${row.actions.join(',')}`).join(' | '));
  x.eq('no deputy action', f.playbooks, []);
  x.eq('every guardian duty rung', r.rows.map(row => row.rung), ['ok', 'ok', 'ok', 'ok', 'ok']);
  try { process.kill(hungPid, 'SIGKILL'); } catch { /* gone */ }
  return x.done();
};

const S2: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  const c = startSidecar(u, 'guardian', { ...agentBlock('guardian'), inner: { sample_sec: 1 } }, 600);
  await waitFor(() => existsSync(heartbeatPath(u, 'guardian')), 15_000);
  const pid = Number(readFileSync(join(u, 'homeostasis', 'inner', 'guardian.pid'), 'utf8'));
  process.kill(pid, 'SIGKILL'); await exited(c, 5000);                                                         // the inner watchdog is killed
  x.eq('inner sidecar dead', alive(pid), false);
  const kit = fakeKit(['host-b', 'host-a']); kit.disk = { 'host-b': 100, 'host-a': 40 }; kit.relief = { 'host-b': 70 };
  const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') });
  // GUARDIAN stays busy: its pulse and its disk duty stop at t0
  const pass = (plusMin: number) => { f.now.ms = t0 + plusMin * MIN; ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN'); return outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports); };
  const disk = (r: ReturnType<typeof pass>) => r.rows.find(row => row.duty === 'disk-pressure')!;
  const seq: string[] = [];
  let r = pass(35); seq.push(disk(r).actions.join('+')); x.raw('pass +35', r.inner.join(' | '));
  x.eq('outer saw the dead inner and respawned it', f.spawns, ['guardian']);
  r = pass(51); seq.push(disk(r).actions.join('+'));
  x.eq('lease holder after takeover', leaseHolder(leaseDir(u), 'guardian.disk-pressure', new Date(f.now.ms))?.holder, 'RUN-DOCTOR');
  r = pass(54); seq.push(disk(r).actions.join('+'));
  // GUARDIAN recovers: pulse back in SLA ⊕ a fresh inner heartbeat (respawned) — three healthy passes → handback
  for (const plus of [57, 60, 63]) {
    writeFileSync(join(home(u, 'guardian'), 'last-pulse.json'), JSON.stringify({ at: iso(t0 + plus * MIN) }));
    writeJsonAtomic(heartbeatPath(u, 'guardian'), heartbeatAt('guardian', t0 + plus * MIN));
    r = pass(plus); seq.push(disk(r).actions.join('+'));
  }
  x.raw('disk ladder actions', seq.join(' → ')); x.raw('kit doors', kit.doors.join(' | '));
  x.eq('disk ladder', seq, ['self-heal', 'deputy-takeover', 'deputy-run', 'deputy-run', 'deputy-run', 'handback+resolve']);
  // GUARDIAN busy: the late duties with a playbook (disk 30m · host-facts 30m) are covered — credential-expiry (180m) is still in
  // SLA and is left alone · the pulse (its own brain) is never deputised
  x.eq('deputy ran only the late duties\' playbooks', [...new Set(f.playbooks)], ['RUN-DOCTOR:guardian/disk-pressure', 'RUN-DOCTOR:guardian/host-facts']);
  x.eq('relief doors on host-b only', kit.doors.filter(d => d.startsWith('host-b:')).slice(0, 2), ['host-b: hand workspace gc --apply', 'host-b: hand workspace gc --worktrees --apply']);
  x.eq('host-a untouched', kit.doors.filter(d => d.startsWith('host-a:')), []);
  x.eq('takeover brief carries the owner recipe', /K-GUARDIAN-DUTY-DISK/u.test(kit.briefs['guardian.disk-pressure'] ?? ''), true);
  x.eq('lease released at handback', leaseHolder(leaseDir(u), 'guardian.disk-pressure', new Date(f.now.ms)), null);
  return x.done();
};

function msgStore(u: string) {
  const { MsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
  mkdirSync(join(u, 'msg'), { recursive: true });
  return new MsgStore(join(u, 'msg', 'messages.db'), { addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
}
const unread = (store: ReturnType<typeof msgStore>, to: string): number[] => (store.db.query(`SELECT m.id FROM msg_messages m WHERE m.recipient = ? AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient) ORDER BY m.id`).all(to) as Array<{ id: number }>).map(r => r.id);

const S3: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const { liveFold } = await import('./live.js');
  const store = msgStore(u);
  const ids: number[] = [];
  for (let i = 0; i < 250; i++) ids.push(store.post({ from: 'OPC', to: 'GUARDIAN', kind: 'info', intent: 'info', body: `routine status ${i}` }, { dedupe: false }).id);
  const crown = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', intent: 'request', refs: ['crown:S3'], body: 'crown directive — keep' }, { dedupe: false }).id;
  for (let i = 250; i < 500; i++) ids.push(store.post({ from: 'OPC', to: 'GUARDIAN', kind: 'info', intent: 'info', body: `routine status ${i}` }, { dedupe: false }).id);
  const r = liveFold(repoSpec('guardian'), u, new Date(), store);
  const left = unread(store, 'GUARDIAN');
  const dg = readFileSync(join(u, 'homeostasis', 'digests.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { folded: number; protectedKept: number; reason: string });
  x.raw('fold', r.line); x.raw('digest row', JSON.stringify(dg[0]));
  x.eq('unread after fold (newest 30 ⊕ crown ⊕ the digest mail)', left.length, 32);
  x.eq('crown still unread', left.includes(crown), true);
  x.eq('newest 30 kept', ids.slice(-30).every(id => left.includes(id)), true);
  x.eq('one digest row · folded', [dg.length, dg[0]?.folded, dg[0]?.protectedKept], [1, 470, 1]);
  x.eq('receipt reason', dg[0]?.reason.startsWith('handled-by:digest:guardian-'), true);
  store.db.close();
  return x.done();
};

const S4: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx);
  const kit = fakeKit(['host-a', 'host-b', 'host-c']); kit.disk = { 'host-a': 40, 'host-b': 100, 'host-c': 95 }; kit.relief = { 'host-b': 98, 'host-c': 60 };
  const r = runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', 'K-GUARDIAN-DUTY-DISK', kit.ports, runOpts('RUN-DOCTOR', 'disk-pressure'));
  x.raw('trail', r.trail.join(' '));
  x.eq('trail', r.trail, ['host-a:recipe=ok', 'host-a:measure=recovered', 'host-a:include=skip', 'host-a:review=skip', 'host-a:done', 'host-b:recipe=ok', 'host-b:measure=pressure', 'host-b:relieve=done', 'host-b:after=low', 'host-b:exclude=done', 'host-b:review=held', 'host-b:done', 'host-c:recipe=ok', 'host-c:measure=pressure', 'host-c:relieve=done', 'host-c:after=ok', 'host-c:review=skip', 'host-c:done']);
  x.eq('excluded', kit.state.excluded, ['host-b']);
  x.eq('health', kit.health, { 'host-a': 'healthy', 'host-b': 'unhealthy', 'host-c': 'healthy' });
  x.eq('doors (#42812 gc · salvage inside)', kit.doors, ['host-b: hand workspace gc --apply', 'host-b: hand workspace gc --worktrees --apply', 'host-c: hand workspace gc --apply', 'host-c: hand workspace gc --worktrees --apply']);
  const brief = kit.briefs['guardian.disk-pressure'] ?? '';
  x.eq('brief: recipe forbids personal caches and the trash', /휴지통/u.test(brief) && /개인 앱 캐시/u.test(brief), true);
  x.eq('rows say degraded deputy', kit.rows.filter(row => row.kind === 'playbook-done').map(row => `${String(row.by)}:${String(row.degraded)}`), ['RUN-DOCTOR:true']);
  return x.done();
};

const S5: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY = '1';
  const { probeJudgeLocal } = await import('./probe-live.js');
  const now = Date.now();
  const pulse = buildPulse('host-a', iso(now - 2 * MIN), { guardian: heartbeatAt('guardian', now - 40 * MIN), 'run-doctor': heartbeatAt('run-doctor', now - 40 * MIN) });
  writeJsonAtomic(join(u, 'homeostasis', 'probe', 'hq-pulse.json'), pulse);
  const a = probeJudgeLocal(u); const b = probeJudgeLocal(u);
  const cards = readFileSync(join(u, 'homeostasis', 'cards.jsonl'), 'utf8').trim().split('\n');
  const digest = readFileSync(join(u, 'homeostasis', 'digest.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { to: string });
  x.raw('verdicts', `${a.verdict} ${a.carded} · ${b.verdict} ${b.carded}`); x.raw('card', cards[0]);
  x.eq('verdict', [a.verdict, b.verdict], ['agents-down', 'agents-down']);
  x.eq('one card (second deduped)', [a.carded, b.carded, cards.length], [true, false, 1]);
  x.eq('one COS digest row', digest.map(d => d.to), ['COS']);
  return x.done();
};

const S6: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  const kit = fakeKit(['host-b']); kit.disk = { 'host-b': 99 }; kit.relief = { 'host-b': 70 };
  const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') });
  const handbacks: number[] = []; let lastRuns = 0;
  const doubles: string[] = [];
  // 2 h 40 min · OP and RUN-DOCTOR both watch GUARDIAN every 3 min · GUARDIAN's pulse flaps healthy ⇄ stale every 4 passes
  for (let i = 0; i < 54; i++) {
    const plus = 20 + i * 3; f.now.ms = t0 + plus * MIN;
    const healthy = Math.floor(i / 4) % 2 === 1;
    if (healthy) { writeFileSync(join(home(u, 'guardian'), 'last-pulse.json'), JSON.stringify({ at: iso(f.now.ms) })); writeJsonAtomic(heartbeatPath(u, 'guardian'), heartbeatAt('guardian', f.now.ms)); }
    for (const as of ['RUN-DOCTOR', 'OP']) {
      ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN');
      const r = outerPass(as, ['guardian'], policy(), f.ports);
      const d = r.rows.find(row => row.duty === 'disk-pressure')!;
      if (d.actions.includes('handback')) handbacks.push(plus);
    }
    const runs = f.playbooks.filter(p => p.endsWith('/disk-pressure')).length; if (runs - lastRuns > 1) doubles.push(`+${plus}m ${runs - lastRuns}`); lastRuns = runs;
  }
  x.raw('handbacks at minutes', handbacks.join(',')); x.raw('kit runs', String(f.playbooks.length));
  x.eq('never two kit runs in one 3-min slot', doubles, []);
  x.eq('only the deputy watcher ran the kit', [...new Set(f.playbooks.map(p => p.split(':')[0]))], ['RUN-DOCTOR']);
  const perWindow = handbacks.map(h => handbacks.filter(o => o > h - 60 && o <= h).length);
  x.eq('at most one handback per 60-min window', Math.max(0, ...perWindow) <= 1, true);
  x.eq('handbacks happened', handbacks.length >= 1, true);
  return x.done();
};

const S7: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot; const dir = leaseDir(u);
  const t = Date.now();
  const g = acquireLease(dir, 'guardian.disk-pressure', 'GUARDIAN', 20, new Date(t));         // GUARDIAN's own survival run holds it
  const d = acquireLease(dir, 'guardian.disk-pressure', 'RUN-DOCTOR', 20, new Date(t + MIN)); // the deputy races in
  x.eq('first writer', g.ok, true); x.eq('deputy yields while held', d.ok, false);
  // the lease expires; GUARDIAN's version 2 lands first (someone published it) — RUN-DOCTOR reads it as held
  const d2 = acquireLease(dir, 'guardian.disk-pressure', 'GUARDIAN', 20, new Date(t + 30 * MIN));
  const d3 = acquireLease(dir, 'guardian.disk-pressure', 'RUN-DOCTOR', 20, new Date(t + 31 * MIN));
  const d4 = acquireLease(dir, 'guardian.disk-pressure', 'RUN-DOCTOR', 20, new Date(t + 60 * MIN));
  x.raw('acquire results', JSON.stringify([g, d, d2, d3, d4]));
  x.eq('expired → GUARDIAN re-granted gen 2 · deputy held off · next expiry won (gen 3)', [d2, d3.ok, d4], [{ ok: true, gen: 2, renewed: false }, false, { ok: true, gen: 3, renewed: false }]);
  // a real concurrent race: 8 processes started together on one expired lease → exactly one writer
  acquireLease(dir, 'guardian.race', 'OLD', 20, new Date(t - 30 * MIN));
  const outs = await Promise.all(Array.from({ length: 8 }, (_, i) => leaseProc(dir, `acquire('guardian.race','W${i}',20,${t})`)));
  const oks = outs.filter(o => o.ok === true).length;
  x.raw('racers', JSON.stringify(outs));
  x.eq('8 concurrent racers on an expired lease → exactly one ok', oks, 1);
  return x.done();
};

/** Run one lease call in its own process (real concurrency — not a loop in this process). */
function leaseProc(dir: string, call: string): Promise<Record<string, unknown>> {
  const code = `const L=require(${JSON.stringify(join(import.meta.dir, 'lease.ts'))});const d=${JSON.stringify(dir)};`
    + `const acquire=(k,h,ttl,t)=>L.acquireLease(d,k,h,ttl,new Date(t));const renew=(k,h,g,ttl,t)=>L.renewLease(d,k,h,g,ttl,new Date(t));const release=(k,h,g)=>({ok:L.releaseLease(d,k,h,g)});`
    + `console.log(JSON.stringify(${call}))`;
  return new Promise(res => {
    const c = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; let e = '';
    c.stdout!.on('data', b => { o += String(b); }); c.stderr!.on('data', b => { e += String(b); });
    c.on('exit', () => { try { res(JSON.parse(o.trim()) as Record<string, unknown>); } catch { res({ ok: 'crash', err: e.slice(0, 200) }); } });
  });
}

// ── review #42826 must-fix scenes (MF1–MF6) — each fix with its literal expectation ───────────────────────────────────────

/** MF1 — guardian-survival: a disk / credential fail still runs the later duties, and the run ends `failed`. */
const MF1: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx);
  const { nextNode } = await import('../../graph-runner/runner-routing.js');
  const g = readGraphFile(join(REPO, 'graphs', 'triggers', 'guardian-survival.yaml')) as { entry_node: string; terminal_nodes: string[]; nodes: Array<{ node_id: string; recipe?: string }>; edges: Parameters<typeof nextNode>[0] };
  const recipeOf = (id: string) => g.nodes.find(n => n.node_id === id)?.recipe ?? id;
  const walk = (outcomes: string[]): string[] => {
    const path: string[] = []; let cur: string | undefined = g.entry_node; let i = 0;
    while (cur && !g.terminal_nodes.includes(cur)) {
      path.push(recipeOf(cur).replace('cmd:homeostasis-kit-guardian-', ''));
      const o = outcomes[i++] ?? 'ok';
      cur = nextNode(g.edges, cur, o === 'ok' || o === 'yielded' ? 'ok' : 'fail', o);
    }
    return [...path, cur ?? 'NO-ROUTE'];
  };
  x.eq('all ok → done', walk(['ok', 'ok', 'ok']), ['disk', 'keys', 'rx', 'done']);
  x.eq('disk yielded (deputy holds it) → done', walk(['yielded', 'ok', 'ok']), ['disk', 'keys', 'rx', 'done']);
  x.eq('disk fail → keys ⊕ rx still run → failed', walk(['fail', 'ok', 'ok']), ['disk', 'keys', 'rx', 'failed']);
  x.eq('disk error → keys ⊕ rx still run → failed', walk(['error', 'yielded', 'ok']), ['disk', 'keys', 'rx', 'failed']);
  x.eq('keys error → rx still runs → failed', walk(['ok', 'error', 'ok']), ['disk', 'keys', 'rx', 'failed']);
  x.eq('rx fail → failed', walk(['ok', 'ok', 'fail']), ['disk', 'keys', 'rx', 'failed']);
  return x.done();
};

/** MF2 — the lease is fenced: a stale owner (other holder or the same holder name) neither renews nor releases a newer grant. */
const MF2: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot; const dir = leaseDir(u); const t = Date.now();
  const k = 'guardian.disk-pressure';
  const a = acquireLease(dir, k, 'GUARDIAN', 20, new Date(t));                       // GUARDIAN run A (gen 1)
  const b = acquireLease(dir, k, 'RUN-DOCTOR', 20, new Date(t + 30 * MIN));          // expired → the deputy takes over (gen 2)
  x.eq('takeover after expiry', [a, b], [{ ok: true, gen: 1, renewed: false }, { ok: true, gen: 2, renewed: false }]);
  // real concurrency: the stale GUARDIAN renews and releases with its old token while 4 deputy passes renew with their grant token
  const calls = [...Array.from({ length: 4 }, () => `renew('${k}','GUARDIAN',1,20,${t + 31 * MIN})`), ...Array.from({ length: 4 }, () => `release('${k}','GUARDIAN',1)`),
    ...Array.from({ length: 4 }, () => `renew('${k}','RUN-DOCTOR',2,20,${t + 31 * MIN})`)];
  const outs = await Promise.all(calls.map(c => leaseProc(dir, c)));
  x.raw('fenced race', JSON.stringify(outs));
  x.eq('stale GUARDIAN renew ×4 · release ×4 refused', outs.slice(0, 8).map(o => o.ok), [false, false, false, false, false, false, false, false]);
  x.eq('4 deputy renews with the grant token → all ok · token kept 2', outs.slice(8).map(o => [o.ok, o.gen]), [[true, 2], [true, 2], [true, 2], [true, 2]]);
  x.eq('the deputy holds grant 2', leaseHolder(dir, k, new Date(t + 32 * MIN)), { holder: 'RUN-DOCTOR', until: iso(t + 51 * MIN), gen: 2 });
  x.eq('release with the grant token after renews works', [renewLease(dir, k, 'RUN-DOCTOR', 2, 20, new Date(t + 33 * MIN)).ok, releaseLease(dir, k, 'RUN-DOCTOR', 2)], [true, true]);
  // … and those passes EXECUTE one at a time: each execution is a fresh `<key>.run` acquire (4 concurrent → exactly one runs)
  const runs = await Promise.all(Array.from({ length: 4 }, () => leaseProc(dir, `acquire('${k}.run','RUN-DOCTOR',20,${t + 34 * MIN})`)));
  x.eq('4 concurrent deputy passes → exactly one execution', runs.filter(o => o.ok === true).length, 1);
  // the same holder NAME: GUARDIAN run C takes the expired lease; run A (gen 1 · long gone) must not free it
  const c = acquireLease(dir, 'guardian.keys', 'GUARDIAN', 20, new Date(t));
  const c2 = acquireLease(dir, 'guardian.keys', 'GUARDIAN', 20, new Date(t + 30 * MIN));
  x.eq('same-name run after expiry = a new grant', [c.ok && c.gen, c2], [1, { ok: true, gen: 2, renewed: false }]);
  x.eq('stale same-name release (gen 1) refused · grant gen 2 kept', [releaseLease(dir, 'guardian.keys', 'GUARDIAN', 1), leaseHolder(dir, 'guardian.keys', new Date(t + 31 * MIN))?.gen], [false, 2]);
  x.eq('a token-less release (no gen at all) is refused', (await leaseProc(dir, `release('guardian.keys','GUARDIAN')`)).ok, false);
  x.eq('the grant own token releases', [releaseLease(dir, 'guardian.keys', 'GUARDIAN', 2), leaseHolder(dir, 'guardian.keys', new Date(t + 31 * MIN))], [true, null]);
  // renew ⊕ takeover racing on one expired lease (8 processes) → exactly one wins
  acquireLease(dir, 'guardian.mix', 'GUARDIAN', 20, new Date(t - 30 * MIN));
  const mix = await Promise.all([leaseProc(dir, `renew('guardian.mix','GUARDIAN',1,20,${t})`), ...Array.from({ length: 7 }, (_, i) => leaseProc(dir, `acquire('guardian.mix','T${i}',20,${t})`))]);
  x.raw('renew vs takers', JSON.stringify(mix));
  x.eq('renew vs 7 takers → exactly one ok', mix.filter(o => o.ok === true).length, 1);
  // two runs of ONE owner (same holder name) never both enter: a live grant refuses a token-less acquire · 6 concurrent re-entries
  const own = acquireLease(dir, 'guardian.own', 'GUARDIAN', 20, new Date(t));
  const again = await Promise.all(Array.from({ length: 6 }, () => leaseProc(dir, `acquire('guardian.own','GUARDIAN',20,${t + MIN})`)));
  x.eq('same-name re-entry ×6 refused while the first run holds gen 1', [own.ok && own.gen, again.map(o => o.ok)], [1, [false, false, false, false, false, false]]);
  x.eq('no crash in any racer', [...outs, ...mix].some(o => o.ok === 'crash'), false);
  return x.done();
};

const rxDuty = () => { const d = repoSpec('guardian').duties.find(x => x.id === 'consume-prescriptions')!; return { ...d, observe: d.observe as Extract<typeof d.observe, { kind: 'queue' }> }; };
const rxFile = (u: string) => join(u, 'coord-homeostasis', 'prescriptions.jsonl');
const rxConsumed = (u: string) => join(u, 'coord-homeostasis', 'prescriptions-consumed.jsonl');

/** MF3 — a missing or unreadable prescription ledger is unmeasured, never an empty (healthy) queue. */
const MF3: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot; const d = rxDuty(); const t0 = Date.now();
  const judge = () => { const f = readFact(d.observe, u, home(u, 'guardian'), t0, 5); return [f.atMs, f.why, judgeDuty(d, f, null, t0).state]; };
  x.eq('ledger missing → unmeasured', judge(), [null, 'missing', 'unmeasured']);
  x.eq('readQueue says why · no rows', readQueue(d.observe, u, u, t0), { why: 'missing', open: [], oldestOverdueMs: null });
  mkdirSync(rxFile(u), { recursive: true });                                           // the ledger path is unreadable (a directory)
  x.eq('ledger unreadable → unmeasured', judge(), [null, 'unparsable', 'unmeasured']);
  rmSync(rxFile(u), { recursive: true });
  appendJsonl(rxFile(u), { finding: 'a', deadline: iso(t0 + 60 * MIN), state: 'open' });
  x.eq('ledger present · consumed ledger absent → measured, in SLA', judge(), [t0, 'ok', 'ok']);
  mkdirSync(rxConsumed(u), { recursive: true });                                       // the consumed ledger exists but cannot be read
  x.eq('consumed ledger unreadable → unmeasured', judge(), [null, 'unparsable', 'unmeasured']);
  rmSync(rxConsumed(u), { recursive: true });
  // a corrupt COMPLETE row (prescription or consumption ledger) = unmeasured · the consumer gets no rows to execute
  appendFileSync(rxFile(u), '{"finding":"b","deadline":\n');
  x.eq('corrupt prescription row → unmeasured · no rows', [...judge(), readQueue(d.observe, u, u, t0).open.length], [null, 'unparsable', 'unmeasured', 0]);
  writeFileSync(rxFile(u), `${JSON.stringify({ finding: 'a', deadline: iso(t0 - MIN), state: 'open' })}\n`);
  writeFileSync(rxConsumed(u), `${JSON.stringify({ finding: 'a' })}\nnot json\n`);
  x.eq('corrupt consumption row → unmeasured (never re-execute a)', [...judge(), readQueue(d.observe, u, u, t0).open.length], [null, 'unparsable', 'unmeasured', 0]);
  return x.done();
};

/** MF4 — an unconsumed prescription is late AT its deadline (no max_lag_min on top). */
const MF4: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot; const d = rxDuty(); const t0 = Date.now();
  const at = (deadlineMs: number, nowMs: number) => {
    rmSync(join(u, 'coord-homeostasis'), { recursive: true, force: true }); rmSync(join(u, 'homeostasis', 'queue-index'), { recursive: true, force: true });
    appendJsonl(rxFile(u), { finding: 'p', deadline: iso(deadlineMs), state: 'open' });
    const r = judgeDuty(d, readFact(d.observe, u, home(u, 'guardian'), nowMs, 5), null, nowMs); return [r.state, r.lagMin];
  };
  x.eq('max_lag_min of the duty (literal)', d.maxLagMin, 15);
  x.eq('one minute before the deadline → ok', at(t0 + MIN, t0), ['ok', 0]);
  x.eq('exactly at the deadline → late', at(t0, t0), ['late', 0]);
  x.eq('one minute past (inside the old 15 min grace) → late', at(t0 - MIN, t0), ['late', 1]);
  return x.done();
};

/** MF5 — the queue is folded in full through the cursor index: an old open row is never missed, an old consumption never forgotten. */
const MF5: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot; const d = rxDuty(); const t0 = Date.now();
  const pad = 'x'.repeat(200);
  const lines = (rows: Array<Record<string, unknown>>) => rows.map(r => `${JSON.stringify(r)}\n`).join('');
  mkdirSync(join(u, 'coord-homeostasis'), { recursive: true });
  // the two old rows sit at the head · then ~5 MB of closed findings (far beyond any tail window)
  writeFileSync(rxFile(u), lines([{ finding: 'old:open', deadline: iso(t0 - 600 * MIN), state: 'open' }, { finding: 'old:consumed', deadline: iso(t0 - 600 * MIN), state: 'open' },
    ...Array.from({ length: 20_000 }, (_, i) => ({ finding: `pad:${i}`, deadline: iso(t0 - 600 * MIN), state: 'verified', pad }))]));
  writeFileSync(rxConsumed(u), lines([{ finding: 'old:consumed', executed: true }, ...Array.from({ length: 20_000 }, (_, i) => ({ finding: `padc:${i}`, executed: true, pad }))]));
  const q1 = readQueue(d.observe, u, u, t0);
  x.eq('full fold: the old open row found · the old consumption remembered', [q1.why, q1.open.map(r => r.finding), q1.oldestOverdueMs], ['ok', ['old:open'], t0 - 600 * MIN]);
  const ix = readJson<{ file: { off: number }; consumed: { off: number }; newest: Array<[string, unknown]> }>(queueIndexPath(u, rxFile(u), rxConsumed(u), d.observe.id))!;
  x.eq('cursor at each ledger end', [ix.file.off, ix.consumed.off], [statSync(rxFile(u)).size, statSync(rxConsumed(u)).size]);
  x.eq('compacted state keeps no closed row body', ix.newest.filter(([, v]) => v !== null).length, 2);
  // incremental: an appended row and a partial line (no newline yet) — only complete lines count
  appendJsonl(rxFile(u), { finding: 'new:open', deadline: iso(t0 + 60 * MIN), state: 'open' });
  appendFileSync(rxConsumed(u), JSON.stringify({ finding: 'old:open' }));
  const q2 = readQueue(d.observe, u, u, t0);
  x.eq('appended row read · partial consumption not yet', q2.open.map(r => r.finding), ['old:open', 'new:open']);
  appendFileSync(rxConsumed(u), '\n');
  x.eq('the consumption completes → old:open consumed', readQueue(d.observe, u, u, t0).open.map(r => r.finding), ['new:open']);
  // the auditor rotates its ledger (smaller · new inode) → re-folded from byte 0
  writeFileSync(`${rxFile(u)}.new`, lines([{ finding: 'rot:open', deadline: iso(t0 + 60 * MIN), state: 'open' }])); renameSync(`${rxFile(u)}.new`, rxFile(u));
  x.eq('rotated ledger re-folded', readQueue(d.observe, u, u, t0).open.map(r => r.finding), ['rot:open']);
  // an edited MIDDLE row with both ends unchanged (same inode · same size) → the whole-prefix hash catches it
  { const txt = readFileSync(rxFile(u), 'utf8'); writeFileSync(rxFile(u), txt.replace('"finding":"rot:open"', '"finding":"rot:OPEN"')); }
  x.eq('in-place edit of a folded row → re-folded', readQueue(d.observe, u, u, t0).open.map(r => r.finding), ['rot:OPEN']);
  // copy-truncate: the SAME inode is truncated and regrows past the cursor with other rows → the fingerprints catch it
  const before = statSync(rxFile(u)).ino; const size0 = statSync(rxFile(u)).size;
  writeFileSync(rxFile(u), lines([{ finding: 'ct:head', deadline: iso(t0 + 60 * MIN), state: 'open' }, ...Array.from({ length: 60 }, (_, i) => ({ finding: `ctpad:${i}`, state: 'verified', pad }))]));
  x.eq('copy-truncate regrown on the same inode past the cursor', [statSync(rxFile(u)).ino === before, statSync(rxFile(u)).size > size0], [true, true]);
  x.eq('… re-folded from 0 (no stale rows · head row found)', readQueue(d.observe, u, u, t0).open.map(r => r.finding), ['ct:head']);
  // rotated to a LARGER file (new inode · size past the old cursor) — the opened file's inode decides: re-folded from byte 0
  writeFileSync(`${rxFile(u)}.new`, lines([{ finding: 'big:head', deadline: iso(t0 + 60 * MIN), state: 'open' }, ...Array.from({ length: 50 }, (_, i) => ({ finding: `bigpad:${i}`, state: 'verified', pad }))]));
  renameSync(`${rxFile(u)}.new`, rxFile(u));
  x.eq('larger rotated ledger: the head row is not skipped', readQueue(d.observe, u, u, t0).open.map(r => r.finding), ['big:head']);
  // ids are arbitrary strings: `constructor` (open · not consumed) and `__proto__` (open · consumed) fold like any other id
  appendJsonl(rxFile(u), { finding: 'constructor', deadline: iso(t0 + 60 * MIN), state: 'open' });
  appendJsonl(rxFile(u), { finding: '__proto__', deadline: iso(t0 + 60 * MIN), state: 'open' });
  appendJsonl(rxFile(u), { finding: 'toString', deadline: iso(t0 + 60 * MIN), state: 'open' });
  appendJsonl(rxConsumed(u), { finding: '__proto__' });
  x.eq('prototype-named ids', readQueue(d.observe, u, u, t0).open.map(r => r.finding), ['big:head', 'constructor', 'toString']);
  x.eq('… and again from the saved index', readQueue(d.observe, u, u, t0).open.map(r => r.finding), ['big:head', 'constructor', 'toString']);
  return x.done();
};

/** MF6 — the fold DELIVERS the digest (readable lines ⊕ full list) before marking originals; a failed delivery folds nothing. */
const MF6: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const { liveFold } = await import('./live.js');
  const store = msgStore(u);
  const ids: number[] = [];
  for (let i = 0; i < 200; i++) ids.push(store.post({ from: i % 2 ? 'DSP' : 'BRD', to: 'GUARDIAN', kind: 'info', intent: 'info', body: `host-${i} needs disk check · ticket T${i}` }, { dedupe: false }).id);
  // ① delivery fails (the digest post throws) → ok:false · every original still unread
  const broken = Object.create(store) as typeof store;
  broken.post = () => { throw new Error('msg store locked'); };
  const f = liveFold(repoSpec('guardian'), u, new Date(), broken);
  x.eq('failed delivery → not ok · nothing folded', [f.ok, unread(store, 'GUARDIAN').length], [false, 200]);
  // ② delivery works → one digest mail to GUARDIAN from HOMEOSTASIS · 170 folded · newest 30 kept
  const r = liveFold(repoSpec('guardian'), u, new Date(), store);
  const left = unread(store, 'GUARDIAN');
  const digestId = left.find(id => !ids.includes(id))!;
  const dm = store.getMessage(digestId)!;
  const row = readFileSync(join(u, 'homeostasis', 'digests.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { folded: number; ids: number[]; digestMessageId: number; list: string; bySender: Record<string, number> })[0]!;
  const list = readFileSync(join(u, row.list), 'utf8');
  x.raw('fold', r.line); x.raw('digest mail', dm.body.split('\n').slice(0, 4).join(' / '));
  x.eq('unread = newest 30 ⊕ the digest mail', [left.length, ids.slice(-30).every(id => left.includes(id))], [31, true]);
  x.eq('digest mail from HOMEOSTASIS with its ref', [dm.from, dm.refs?.some(ref => ref.startsWith('homeostasis-digest:guardian-'))], ['HOMEOSTASIS', true]);
  x.eq('digest row: 170 folded · every id · the mail id · by sender', [row.folded, row.ids.length, row.ids[0], row.digestMessageId, row.bySender], [170, 170, ids[0], digestId, { BRD: 85, DSP: 85 }]);
  x.eq('mail shows readable lines (the newest folded one literal)', dm.body.includes(`#${ids[169]} DSP info `) && dm.body.includes('host-169 needs disk check · ticket T169'), true);
  x.eq('mail shows 60 lines and points to the full list', [dm.body.split('\n').filter(l => /^#\d/u.test(l)).length, dm.body.includes('… 110 older lines in the full list'), dm.body.includes(`{state}/${row.list}`)], [60, true, true]);
  x.eq('full list carries every folded mail', [list.includes('host-0 needs disk check · ticket T0'), list.split('\n').filter(l => /^#\d/u.test(l)).length], [true, 170]);
  // ③ the digest mail itself is never folded by the next fold
  for (let i = 0; i < 200; i++) store.post({ from: 'DSP', to: 'GUARDIAN', kind: 'info', intent: 'info', body: `second wave ${i}` }, { dedupe: false });
  liveFold(repoSpec('guardian'), u, new Date(Date.now() + 1000), store);
  x.eq('first digest mail still unread after the next fold', unread(store, 'GUARDIAN').includes(digestId), true);
  store.db.close();
  return x.done();
};

const E1: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  const c = startSidecar(u, 'guardian', { ...agentBlock('guardian'), inner: { sample_sec: 1 } }, 600, 1);   // alive, then busy-hung
  await waitFor(() => existsSync(heartbeatPath(u, 'guardian')), 15_000);
  const pid = Number(readFileSync(join(u, 'homeostasis', 'inner', 'guardian.pid'), 'utf8'));
  await sleep(1500);
  x.eq('hung sidecar still alive', alive(pid), true);
  const kit = fakeKit(['host-b']);
  const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') }, { isInner: (_id, p) => alive(p) && cmdline(p).includes('scene-sidecar.ts') && cmdline(p).includes('guardian') });
  f.now.ms = Date.now() + 3 * MIN; ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN');
  const r = outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports);
  await exited(c, 5000);
  x.raw('outer inner line', r.inner.join(' | '));
  x.eq('exact hung pid killed', f.kills, [pid]);
  x.eq('process gone', alive(pid), false);
  x.eq('respawned', f.spawns, ['guardian']);
  return x.done();
};

const E2: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  writeFileSync(join(home(u, 'guardian'), 'last-pulse.json'), JSON.stringify({ at: iso(t0 + 45 * MIN) }));   // a clock 45 min ahead
  rmSync(join(u, 'homeostasis', 'duty-facts', 'guardian.disk-pressure.GUARDIAN.json'));                      // the disk fact is gone
  const kit = fakeKit(['host-b']); const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') });
  const rungs: string[] = [];
  for (let i = 0; i < 8; i++) { f.now.ms = t0 + i * 5 * MIN; writeJsonAtomic(heartbeatPath(u, 'guardian'), heartbeatAt('guardian', f.now.ms)); ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN'); const r = outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports); rungs.push(r.rows.filter(row => row.duty === 'pulse' || row.duty === 'disk-pressure').map(row => `${row.duty}:${row.state}/${row.rung}`).join(',')); }
  x.raw('rungs', rungs.join(' | ')); x.raw('cards', f.cards.join(' | '));
  x.raw('findings', f.findings.map(r => `${r.kind}:${r.event} ${r.line}`).join(' | '));
  x.eq('first pass: inside the startup grace (no rung)', rungs[0], 'pulse:unmeasured/ok,disk-pressure:unmeasured/ok');
  x.eq('after one duty window each: unmeasured', rungs[7], 'pulse:unmeasured/unmeasured,disk-pressure:unmeasured/unmeasured');
  x.eq('no Telegram card for an unmeasured fact (8 passes)', f.cards.length, 0);
  x.eq('one finding for the fact producer\'s owner', f.findings.filter(r => r.kind === 'fact-producer').map(r => `${r.event}→${r.to}`), ['open→GUARDIAN']);
  x.eq('no deputy run', f.playbooks, []);
  return x.done();
};

const E3: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx);
  const kit = fakeKit(['host-c']); kit.disk = { 'host-c': 99 };
  const pb = 'scene/release-window.yaml';
  kit.texts[pb] = ['playbook_id: scene-release-window', 'duty: disk-pressure', 'owner: guardian', 'for_each: hosts', 'entry_node: relieve', 'nodes:',
    "  - { node_id: relieve, op: doors.run, doors: [['git', 'push', 'origin', 'release/0.4.6'], ['release', 'cut', '--resume'], ['hand', 'workspace', 'gc', '--apply']] }",
    '  - { node_id: done, kind: gate }', 'edges:', "  - { from: relieve, on: outcome, map: { '*': done } }"].join('\n');
  const r = runPlaybook(pb, null, kit.ports, runOpts('RUN-DOCTOR', 'disk-pressure'));
  const detail = String(kit.rows.find(row => row.node === 'relieve')?.detail ?? '');
  x.raw('relieve detail', detail);
  x.eq('the deputy still acts in a release window', kit.doors, ['host-c: hand workspace gc --apply']);
  x.eq('release branch and cut refused', [detail.includes('refused(push)'), detail.includes('refused(release)')], [true, true]);
  // a refused door did not run — the run is not a completed duty (GUARDIAN-DEPUTY-EXEC-FAIL r1)
  x.eq('trail', [r.trail, r.failed], [['host-c:relieve=fail', 'host-c:done'], ['host-c:relieve']]);
  return x.done();
};

const E4: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx);
  const spec = repoSpec('guardian'); const t0 = Date.now();
  let st: InnerState | null = null; let now = t0; const acts: string[] = []; let hb: Heartbeat | null = null;
  const p: InnerPorts = {
    now: () => new Date(now), pid: 1,
    fact: o => (o.kind === 'json' && o.file === 'last-pulse.json' ? { atMs: t0 - 30 * MIN, why: 'ok' } : { atMs: now, why: 'ok' }) as FactRead,   // the tick never comes back
    inbox: () => ({ depth: 0, oldestMin: 0 }), turn: () => null, proc: () => null,
    cancelTurn: () => ({ ok: true, line: '' }), fold: () => ({ ok: true, line: '' }), door: argv => ({ ok: true, line: argv.join(' ') }),
    readState: () => st, writeState: s => { st = s; }, heartbeat: h => { hb = h; }, facts: () => {}, record: a => { acts.push(a); },
  };
  for (let i = 0; i < 40; i++) { innerSample(spec, p); now += 11 * MIN; }
  x.raw('inner actions', acts.join(','));
  x.eq('request-restart count', acts.filter(a => a === 'request-restart').length, 2);
  x.eq('restartsExhausted on the heartbeat', (hb as Heartbeat | null)?.restartsExhausted, true);
  const L = spec.ladder; const late = { id: 'disk-pressure', state: 'late' as const, lagMin: 40, maxLagMin: 30, why: 'late' };
  const a = ladderStep(null, { duty: late, recovered: false, canDeputy: true, restartsExhausted: false }, L, new Date(t0));
  const b = ladderStep(a.next, { duty: late, recovered: false, canDeputy: true, restartsExhausted: true }, L, new Date(t0 + 3 * MIN));
  x.eq('restarts exhausted → straight to the deputy (no budget wait)', [a.actions, b.actions], [['self-heal'], ['deputy-takeover']]);
  return x.done();
};

const E5: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const { sendCard } = await import('./live.js');
  process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY = '1';
  const now = Date.now(); const pol = policy();
  const ports = {
    now: () => new Date(now), hq: 'host-a',
    hosts: () => [{ host: 'probe-1', hq: false, health: 'healthy', paid: false, paidApproved: false, preemptible: false, roles: ['test'], priority: 1 }],
    heartbeat: (id: string) => heartbeatAt(id, now - 50 * MIN),                    // GUARDIAN and RUN-DOCTOR both down
    push: () => ({ ok: false, line: 'ssh: connect to host probe-1 port 22: timed out' }),   // the probe host is unreachable too
    ensureScheduled: () => ({ ok: true, line: '' }),
    card: (key: string, line: string) => sendCard(u, key, line, pol.probe.cardRepeatMin, new Date(now), 'COS'),
  };
  const a = probePushWith(ports, pol); const b = probePushWith(ports, pol); const c = probePushWith(ports, pol);
  const cards = readFileSync(join(u, 'homeostasis', 'cards.jsonl'), 'utf8').trim().split('\n');
  x.raw('push lines', [a.line, b.line].join(' | ')); x.raw('card', cards[0]);
  x.eq('the remaining node cards once', [a.carded, b.carded, c.carded, cards.length], [true, false, false, 1]);
  return x.done();
};

const E6: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const { liveFold } = await import('./live.js');
  const store = msgStore(u);
  const ids: number[] = [];
  for (let i = 0; i < 300; i++) ids.push(store.post({ from: 'OPC', to: 'GUARDIAN', kind: 'info', intent: 'info', body: `routine ${i}` }, { dedupe: false }).id);
  const seen = new Set<number>(); let fired = false; let lateCrown = 0; let flipped = 0;
  const real = store.getMessage.bind(store);
  const proxy = Object.create(store) as typeof store;
  proxy.getMessage = (id: number) => {
    if (seen.has(id) && !fired) {                                                  // the fold's write phase reached its first mail
      fired = true; flipped = id;
      store.db.query('UPDATE msg_messages SET body = ? WHERE id = ?').run('👑 대표 지시 — 접지 말 것', id);          // became a crown mid-fold
      lateCrown = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', intent: 'request', refs: ['crown:E6'], body: 'crown arrives mid-fold' }, { dedupe: false }).id;
    }
    seen.add(id); return real(id);
  };
  const r = liveFold(repoSpec('guardian'), u, new Date(), proxy);
  const left = unread(store, 'GUARDIAN');
  x.raw('fold', r.line);
  x.eq('mid-fold crown (re-checked at write) kept', left.includes(flipped), true);
  x.eq('crown posted mid-fold kept', left.includes(lateCrown), true);
  x.eq('fold line', /skipped 1$/u.test(r.line), true);
  store.db.close();
  return x.done();
};

const E7: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx);
  const kit = fakeKit(['host-a', 'host-b', 'host-c']); kit.disk = { 'host-a': 40, 'host-b': 99, 'host-c': 80 }; kit.relief = { 'host-b': 99 };
  kit.health['host-c'] = 'unhealthy';                                         // host-c was held out by someone else (not this kit)
  const pb = 'graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml';
  runPlaybook(pb, null, kit.ports, runOpts('RUN-DOCTOR', 'disk-pressure'));
  const after1 = { ...kit.health };
  kit.disk['host-b'] = 80;                                                   // host-b recovers below include_below_pct
  runPlaybook(pb, null, kit.ports, runOpts('RUN-DOCTOR', 'disk-pressure'));
  x.raw('health after run 1 / 2', `${JSON.stringify(after1)} / ${JSON.stringify(kit.health)}`);
  x.eq('run 1: only host-b excluded', after1, { 'host-a': 'healthy', 'host-b': 'unhealthy', 'host-c': 'unhealthy' });
  x.eq('run 2: host-b re-admitted · host-c (not ours) stays out', kit.health, { 'host-a': 'healthy', 'host-b': 'healthy', 'host-c': 'unhealthy' });
  x.eq('kit state', kit.state.excluded, []);
  return x.done();
};

const E8: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx);
  const kit = fakeKit(['host-a'], { now: () => new Date(), knowhow: null });
  const a = runPlaybook('graphs/loop-agents/guardian/homeostasis/no-such.yaml', 'K-NOPE', kit.ports, runOpts('RUN-DOCTOR', 'pulse'));
  kit.texts['scene/broken.yaml'] = 'nodes: [ {node_id: a, op: nope';
  const b = runPlaybook('scene/broken.yaml', null, kit.ports, runOpts('RUN-DOCTOR', 'host-facts'));
  x.raw('cards', kit.cards.join(' | '));
  x.eq('kit default used', [a.usedDefault, b.usedDefault, a.playbook], [true, true, 'homeostasis-default']);
  x.eq('cards: playbook missing ×2 · recipe missing ×2', [kit.cards.filter(c => c.includes('플레이북 문제')).length, kit.cards.filter(c => c.includes('레시피 없음')).length], [2, 2]);
  x.eq('default still reticks', a.trail.some(t => t.includes('retick=done')), true);
  return x.done();
};

const E9: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const repo = join(u, 'repo');
  for (const d of ['graphs/policies', 'graphs/triggers', 'graphs/loop-agents/twin', 'graphs/loop-agents/run-doctor', 'graphs/loop-agents/train-manager']) mkdirSync(join(repo, d), { recursive: true });
  writeFileSync(join(repo, 'graphs/policies/homeostasis.yaml'), readFileSync(join(REPO, 'graphs/policies/homeostasis.yaml')));
  writeFileSync(join(repo, 'graphs/triggers/twin-agent.yaml'), 'graph_id: twin-agent\n');
  for (const id of ['run-doctor', 'train-manager']) writeFileSync(join(repo, `graphs/loop-agents/${id}/agent.yaml`), `identity: { address: ${id.toUpperCase()} }\n`);
  writeFileSync(join(repo, 'graphs/loop-agents/twin/agent.yaml'), ['identity: { address: TWIN }', 'wake: { registered_as: twin-agent }', 'homeostasis:', '  deputy: [run-doctor, train-manager]',
    '  duties:', '    - { id: tick, observe: { kind: json, file: last-tick.json, path: at }, max_lag_min: 15 }'].join('\n'));
  const g = gateRow('twin', repo);
  const spec = parseHomeostasis('twin', 'TWIN', { deputy: ['run-doctor', 'train-manager'], duties: [{ id: 'tick', observe: { kind: 'json', file: 'last-tick.json', path: 'at' }, max_lag_min: 15 }] }, readKitPolicyRaw(), {}).spec;
  x.raw('gate', JSON.stringify(g));
  x.eq('exactly one deputy holds', spec?.deputy, 'run-doctor');
  x.eq('lint error names both', g.errors.some(e => e.includes('2 deputies (run-doctor, train-manager)')), true);
  x.eq('gate refuses', g.ok, false);
  const dir = leaseDir(u);
  x.eq('lease: one writer', [acquireLease(dir, 'twin.tick', 'RUN-DOCTOR', 20, new Date()).ok, acquireLease(dir, 'twin.tick', 'TRAIN-MANAGER', 20, new Date()).ok], [true, false]);
  return x.done();
};

const E10: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  const kit = fakeKit(['host-b']); const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') });
  const acts: string[] = [];
  for (let i = 0; i < 12; i++) {                                     // host-facts stops at t0 · the pulse keeps moving (progress)
    f.now.ms = t0 + (35 + i * 5) * MIN;
    writeFileSync(join(home(u, 'guardian'), 'last-pulse.json'), JSON.stringify({ at: iso(f.now.ms) }));
    writeJsonAtomic(heartbeatPath(u, 'guardian'), heartbeatAt('guardian', f.now.ms));
    for (const duty of ['disk-pressure', 'credential-expiry']) writeJsonAtomic(join(u, 'homeostasis', 'duty-facts', `guardian.${duty}.GUARDIAN.json`), { at: iso(f.now.ms), by: 'GUARDIAN', duty });
    ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN');
    const r = outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports);
    const h = r.rows.find(row => row.duty === 'host-facts')!; acts.push(`${h.state}:${h.actions.join('+') || '-'}`);
  }
  x.raw('host-facts', acts.join(' '));
  x.eq('every pass slow · slow-note only', [...new Set(acts)], ['slow:slow-note']);
  x.eq('no takeover', f.playbooks, []);
  return x.done();
};

/** 대표 08:50 — the auditor writes a prescription · GUARDIAN consumes it inside its SLA (one consumption row · never a verdict). */
const RX1: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const spec = repoSpec('guardian'); const duty = spec.duties.find(d => d.id === 'consume-prescriptions')!;
  const t0 = Date.now();
  appendJsonl(join(u, 'coord-homeostasis', 'prescriptions.jsonl'), { v: 1, finding: 'infra:host-b:disk', kind: 'infra', agent: '-', host: 'host-b', sign: 'disk', action: 'disk-pressure-gc', deadline: iso(t0 - 20 * MIN), state: 'open', restorer: 'GUARDIAN' });
  appendJsonl(join(u, 'coord-homeostasis', 'prescriptions.jsonl'), { v: 1, finding: 'dsp:responsive', kind: 'coord', agent: 'dsp', host: '-', sign: 'responsive', action: 'fold-backlog', deadline: iso(t0 + 60 * MIN), state: 'open', restorer: 'GUARDIAN' });
  // an older finding the auditor already verified (append-only: open → verified) — not the consumer's work
  appendJsonl(join(u, 'coord-homeostasis', 'prescriptions.jsonl'), { v: 1, finding: 'brd:alive', kind: 'coord', agent: 'brd', host: '-', sign: 'alive', action: 'restart-tick', deadline: iso(t0 - 90 * MIN), state: 'open' });
  appendJsonl(join(u, 'coord-homeostasis', 'prescriptions.jsonl'), { v: 1, finding: 'brd:alive', kind: 'coord', agent: 'brd', host: '-', sign: 'alive', action: 'restart-tick', deadline: iso(t0 - 90 * MIN), state: 'verified' });
  const before = readFact(duty.observe, u, home(u, 'guardian'), t0, 5);
  x.eq('overdue unconsumed prescription → duty fact 20 min lag', Math.round((t0 - before.atMs!) / MIN), 20);
  const kit = fakeKit(['host-a', 'host-b']); kit.disk = { 'host-a': 40, 'host-b': 96 }; kit.relief = { 'host-b': 70 };
  for (const row of readQueue(duty.observe as Extract<typeof duty.observe, { kind: 'queue' }>, u, u, t0).open) kit.rx.push(row);
  const r = runPlaybook(duty.playbook, duty.recipe, kit.ports, { ...runOpts('GUARDIAN', 'consume-prescriptions', false) });
  for (const c of kit.consumed) appendJsonl(join(u, 'coord-homeostasis', 'prescriptions-consumed.jsonl'), c);
  const after = readFact(duty.observe, u, home(u, 'guardian'), t0, 5);
  x.raw('trail', r.trail.join(' ')); x.raw('consumed', JSON.stringify(kit.consumed));
  x.eq('open rows only (verified brd:alive skipped)', kit.rx.map(r => String(r.finding)), ['infra:host-b:disk', 'dsp:responsive']);
  x.eq('consumption rows', kit.consumed.map(c => `${String(c.finding)}:${String(c.executed)}`), ['infra:host-b:disk:true', 'dsp:responsive:true']);
  x.eq('no verdict field on a consumption row', kit.consumed.some(c => 'verdict' in c || 'resolved' in c), false);
  x.eq('executed on the target host only', kit.doors, ['host-b: hand workspace gc --apply', 'host-b: hand workspace gc --worktrees --apply']);
  x.eq('duty back in SLA', after.atMs, t0);
  return x.done();
};

/** LOOP-ADDRESS-ROUTING (대표 12-08): the consumption receipt is addressed to the seat that OWNS the loop `agent` names — never the
 * raw agent id — and a readback card goes ONLY to windowed owners: MEMORY-STEWARD · GUARDIAN · LAND-GRAPH loops have no response
 * window, so a readback card to them can never be read (the consumption row alone is the receipt). */
const RX4: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx);
  const kit = fakeKit(['host-a']);
  const t0 = Date.now();
  kit.rx.push({ finding: 'f-dsp-wake', kind: 'coord', agent: 'dsp', host: '-', sign: 'wake', action: 'wake-with-outcome', deadline: iso(t0 + 60 * MIN), state: 'open', restorer: 'GUARDIAN' });
  kit.rx.push({ finding: 'f-ms-deputy', kind: 'coord', agent: 'memory-steward', host: '-', sign: 'duty', action: 'hand-duty-to-deputy', deadline: iso(t0 + 60 * MIN), state: 'open', restorer: 'GUARDIAN' });
  kit.rx.push({ finding: 'f-guard-swap', kind: 'coord', agent: 'guardian', host: '-', sign: 'brain', action: 'swap-brain', deadline: iso(t0 + 60 * MIN), state: 'open', restorer: 'GUARDIAN' });
  kit.rx.push({ finding: 'f-land-swap', kind: 'coord', agent: 'land-graph', host: '-', sign: 'brain', action: 'swap-brain', deadline: iso(t0 + 60 * MIN), state: 'open', restorer: 'GUARDIAN' });
  kit.rx.push({ finding: 'f-old-seat', kind: 'coord', agent: 'run-supervisor', host: '-', sign: 'duty', action: 'hand-duty-to-deputy', deadline: iso(t0 + 60 * MIN), state: 'open', restorer: 'GUARDIAN' });
  const spec = repoSpec('guardian'); const duty = spec.duties.find(d => d.id === 'consume-prescriptions')!;
  const r = runPlaybook(duty.playbook, duty.recipe, kit.ports, { ...runOpts('GUARDIAN', 'consume-prescriptions', false) });
  x.raw('trail', r.trail.join(' ')); x.raw('consumed', JSON.stringify(kit.consumed));
  // owner direct-address: each consumption row carries the OWNING seat, not the raw agent id — including the demoted
  // run-supervisor whose old seat RUN-SUPERVISOR belongs to RUN-DOCTOR
  x.eq('owner seat on every consumption row', kit.consumed.map(c => `${String(c.finding)}→${String(c.owner)}`),
    ['f-dsp-wake→DSP', 'f-ms-deputy→MEMORY-STEWARD', 'f-guard-swap→GUARDIAN', 'f-land-swap→LAND-GRAPH', 'f-old-seat→RUN-DOCTOR']);
  // readback: exactly ONE card — the windowed owner (DSP) of the unmapped wake-with-outcome; the three windowless loops got
  // none. The kit card() port stores the LINE (not the key), so count the marker «처방 소비 영수»; brain-key's own swap-brain
  // representative card ([homeostasis] GUARDIAN/swap-brain …) is a playbook card, not a readback — the marker excludes it.
  const readback = kit.cards.filter(c => c.includes('처방 소비 영수'));
  x.eq('readback cards: windowed owner only', [readback.length, readback.filter(c => c.includes('→ MEMORY-STEWARD')).length, readback.filter(c => c.includes('→ GUARDIAN')).length, readback.filter(c => c.includes('→ LAND-GRAPH')).length], [1, 0, 0, 0]);
  x.eq('the one readback names the owner seat', /처방 소비 영수 → DSP \(dsp 루프\)/u.test(readback[0] ?? ''), true);
  return x.done();
};

/** 대표 08:54 §1b — infra hygiene classes through existing doors (exact-PID reap · load hold · allow-listed product doors). */
const RX2: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx);
  const kit = fakeKit(['host-a', 'host-b']); kit.load = { 'host-a': 0.5, 'host-b': 2.4 };
  kit.procs = { 4242: 'bun test src/foo.test.ts', 4343: 'zsh -l' };
  kit.rx.push({ finding: 'P-1', host: 'host-b', sign: 'leaked_processes', action: 'reap-exact-pid', pid: 4242, match: 'bun test', deadline: iso(Date.now()) });
  kit.rx.push({ finding: 'P-2', host: 'host-b', sign: 'leaked_processes', action: 'reap-exact-pid', pid: 4343, match: 'bun test', deadline: iso(Date.now()) });
  kit.rx.push({ finding: 'L-1', host: 'host-b', sign: 'load', action: 'move-heavy-work', deadline: iso(Date.now()) });
  kit.rx.push({ finding: 'S-1', host: 'host-a', sign: 'service_drift', action: 'restart-via-product-door', argv: ['nexus', 'restart'], deadline: iso(Date.now()) });
  kit.rx.push({ finding: 'S-2', host: 'host-a', sign: 'service_drift', action: 'restart-via-product-door', argv: ['sh', '-c', 'launchctl kickstart'], deadline: iso(Date.now()) });
  kit.rx.push({ finding: 'G-1', host: 'host-a', sign: 'git_refs', action: 'prune', deadline: iso(Date.now()) });
  kit.rx.push({ finding: 'G-2', host: 'host-a', sign: 'ledger', action: 'restore-ledger', argv: ['git', 'push', '--force'], deadline: iso(Date.now()) });
  kit.rx.push({ finding: 'A-1', agent: 'dsp', host: '-', sign: 'alive', action: 'restart-tick', deadline: iso(Date.now()) });
  kit.rx.push({ finding: 'H-1', host: 'host-z', sign: 'reach', action: 'hold-out-of-placement', deadline: iso(Date.now()) });
  const r = runPlaybook('graphs/loop-agents/guardian/homeostasis/consume-prescriptions.yaml', 'K-GUARDIAN-DUTY-RX', kit.ports, runOpts('GUARDIAN', 'consume-prescriptions', false));
  x.raw('trail', r.trail.join(' '));
  x.eq('restart-tick re-ticks the prescribed agent', kit.reticks, ['dsp']);
  x.eq('reaped exactly the matching pid', kit.reaped, ['host-b:4242']);
  x.eq('mismatching pid left alive', 4343 in kit.procs, true);
  x.eq('load: a busy host is not closed', [kit.health['host-b'], kit.health['host-a']], ['healthy', 'healthy']);
  x.eq('only allow-listed product doors ran', kit.doors, ['host-a: nexus restart', 'host-a: git worktree prune']);
  x.eq('every prescription consumed once', kit.consumed.map(c => String(c.finding)), ['P-1', 'P-2', 'L-1', 'S-1', 'S-2', 'G-1', 'G-2', 'A-1', 'H-1']);
  x.eq('reach hold on a host outside the fleet view → no write · consumed executed:false (no target · the auditor re-routes)', [kit.consumed.find(c => c.finding === 'H-1')?.executed, String(kit.consumed.find(c => c.finding === 'H-1')?.trail).includes('no-target:host-z')], [false, true]);
  return x.done();
};

const scene = (id: string, title: string, run: DailyRegressionScenario['run']): DailyRegressionScenario => ({ id, title, prs: [], run });
/** fed/HOMEOSTASIS — FEDERATION-HOMEOSTASIS.md §6 (S1–S7 · E1–E10 · RX = 대표 08:50/08:54 prescription consumer). */
// ── coord COORD-HOMEOSTASIS-NO-FALSE-ALARM ⊕ the 11:41 principle «alert → 인지 → 조치» ───────────────────────────────────────────────────
/** GUARDIAN's own facts written fresh at `ms` (pulse · heartbeat · disk/credential duty facts · host-facts lease row). */
function freshGuardian(u: string, ms: number, duties: readonly string[] = ['disk-pressure', 'credential-expiry']): void {
  writeFileSync(join(home(u, 'guardian'), 'last-pulse.json'), JSON.stringify({ at: iso(ms) }));
  writeJsonAtomic(heartbeatPath(u, 'guardian'), heartbeatAt('guardian', ms));
  for (const duty of duties) writeJsonAtomic(join(u, 'homeostasis', 'duty-facts', `guardian.${duty}.GUARDIAN.json`), { at: iso(ms), by: 'GUARDIAN', duty });
  appendJsonl(join(u, 'resource-ledger', 'events.jsonl'), { event: 'world-actor', at: iso(ms), by: 'loop:guardian/lease', actor: { id: 'host:host-b' } });
}
const noHints = (cards: readonly string[]): boolean => cards.every(c => !/\beln\b|확인:|재기동:|사다리:/u.test(c));

// the 02:38Z incident: the first evaluation after the ladder started — a peer that never beat yet · OP (a seat) · a duty whose
// producer has not run yet → nothing reaches Telegram; a peer still silent after one window is kicked first, carded only after that
const GR1: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  rmSync(join(u, 'homeostasis', 'duty-facts', 'guardian.credential-expiry.GUARDIAN.json'));   // keys has not run yet
  const kit = fakeKit(['host-b']); const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') });
  const W = policy().outerStaleAfterMin;
  const pass = (plus: number, o: { cred?: boolean; rd?: boolean } = {}) => {
    f.now.ms = t0 + plus * MIN; freshGuardian(u, f.now.ms, o.cred ? ['disk-pressure', 'credential-expiry'] : ['disk-pressure']);
    f.peers.GUARDIAN = iso(f.now.ms); f.seats.OP = iso(f.now.ms - 2 * MIN);                    // OP: no outer beat — its seat mail
    if (o.rd) f.peers['RUN-DOCTOR'] = iso(f.now.ms);
    return outerPass('GUARDIAN', ['guardian'], policy(), f.ports);
  };
  const r0 = pass(0);
  x.raw('first pass', r0.rows.map(r => `${r.duty}:${r.state}/${r.rung} ${r.line}`).join(' | '));
  x.eq('first evaluation: 0 cards · 0 findings · no kick', [f.cards.length, f.findings.length, f.doors.length], [0, 0, 0]);
  x.eq('credential-expiry: startup grace, not «unmeasured»', r0.rows.find(r => r.duty === 'credential-expiry')?.line.startsWith('startup grace'), true);
  pass(2, { cred: true });
  const r1 = pass(W + 1, { cred: true });
  x.eq('credential-expiry ok once keys ran (producer ⊕ reader agree)', r1.rows.find(r => r.duty === 'credential-expiry')?.state, 'ok');
  x.eq('RUN-DOCTOR silent one window → its outer pass kicked · still 0 cards', [f.doors, f.cards.length], [['loop homeostasis outer --as RUN-DOCTOR'], 0]);
  x.eq('OP alive by its seat mail pulse (never «no heartbeat»)', r1.peers.some(p => p.startsWith('OP')), false);
  pass(2 * W + 2, { cred: true });
  x.raw('card', f.cards.join(' | '));
  x.eq('still silent one window after the kick → exactly one decision card', f.cards.length, 1);
  x.eq('the card: what was tried · the result · the one decision · no command hints', [/시도: 바깥 패스 킥/u.test(f.cards[0] ?? ''), /결과:/u.test(f.cards[0] ?? ''), /결정 필요:/u.test(f.cards[0] ?? ''), noHints(f.cards)], [true, true, true, true]);
  pass(2 * W + 5, { cred: true, rd: true });
  x.eq('watcher findings: open → healed', f.findings.filter(r => r.kind === 'watcher').map(r => r.event), ['open', 'healed']);
  return x.done();
};

// transient pulse gap: the inner sidecar is gone and the pulse is 12 min old → the outer re-ticks through the product door ⊕ respawns
// the inner → the next pass is in SLA · 0 Telegram · the finding closes healed without a human
const SH1: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  const kit = fakeKit(['host-b']); const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') });
  f.now.ms = t0 + 12 * MIN; ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN');                          // no inner heartbeat · pulse 12m old
  const a = outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports);
  x.raw('gap pass', a.rows.filter(r => r.duty === 'pulse').map(r => `${r.state}/${r.rung} ${r.line}`).join(''));
  x.eq('auto tick through the door ⊕ inner respawn', [f.doors, f.spawns], [[repoSpec('guardian').doors.tick.join(' ')], ['guardian']]);
  f.now.ms = t0 + 15 * MIN; freshGuardian(u, f.now.ms); ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN'); // the tick landed
  const b = outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports);
  x.eq('pulse back: resolve', b.rows.find(r => r.duty === 'pulse')?.actions, ['resolve']);
  x.eq('0 Telegram cards', f.cards.length, 0);
  x.eq('finding open → healed (human=false)', f.findings.filter(r => r.kind === 'duty').map(r => `${r.event}:${r.human}`), ['open:false', 'healed:false']);
  x.eq('self-healed ratio 1/1', selfHealedRatio(f.findings as unknown as Array<Record<string, unknown>>, policy().kpi!).ratio, 1);
  return x.done();
};

// repeated failure: the disk duty stays late past the self-heal budget → the deputy RUN-DOCTOR covers it → GUARDIAN back for the
// hysteresis passes → handback · 0 Telegram · healed without a human
const SH2: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  const kit = fakeKit(['host-b']); kit.disk = { 'host-b': 99 }; kit.relief = { 'host-b': 70 };
  const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') });
  const acts: string[] = [];
  const pass = (plus: number, healthy: boolean) => {
    f.now.ms = t0 + plus * MIN;
    if (healthy) freshGuardian(u, f.now.ms); else { writeFileSync(join(home(u, 'guardian'), 'last-pulse.json'), JSON.stringify({ at: iso(t0) })); writeJsonAtomic(heartbeatPath(u, 'guardian'), heartbeatAt('guardian', f.now.ms)); }
    ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN');
    acts.push(outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports).rows.find(r => r.duty === 'disk-pressure')!.actions.join('+'));
  };
  pass(35, false); pass(42, false); pass(51, false); pass(54, false);
  for (const plus of [57, 60, 63]) pass(plus, true);
  x.raw('disk actions', acts.join(' → ')); x.raw('findings', f.findings.map(r => `${r.id} ${r.event}`).join(' | '));
  x.eq('self-heal → deputy → handback', [acts[0], acts.includes('deputy-takeover'), acts[acts.length - 1]], ['self-heal', true, 'handback+resolve']);
  x.eq('the deputy ran the disk playbook', f.playbooks.includes('RUN-DOCTOR:guardian/disk-pressure'), true);
  x.eq('0 Telegram cards', f.cards.length, 0);
  const disk = f.findings.filter(r => r.id.startsWith('guardian/disk-pressure'));
  x.eq('disk finding open → healed (human=false)', disk.map(r => `${r.event}:${r.human}`), ['open:false', 'healed:false']);
  x.eq('the heal line carries the trail', /① 재틱.*② 대리 RUN-DOCTOR/u.test(disk[1]?.line ?? ''), true);
  return x.done();
};

// ladder exhausted: GUARDIAN never comes back · re-tick → deputy → the sanctioned restart door → only then ONE decision card with
// the trail (what was tried · result · one decision) · no command hints
const SH3: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  const spec = repoSpec('guardian');
  const kit = fakeKit(['host-b']); kit.disk = { 'host-b': 99 }; kit.relief = { 'host-b': 98 };
  const f = fakeOuter(u, kit, { guardian: spec });
  for (let plus = 35; plus <= 35 + 180; plus += 5) {
    f.now.ms = t0 + plus * MIN; writeJsonAtomic(heartbeatPath(u, 'guardian'), heartbeatAt('guardian', f.now.ms));   // inner alive · agent stuck
    ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN');
    outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports);
  }
  x.raw('cards', f.cards.join(' | ')); x.raw('doors', f.doors.join(' | '));
  const firstRestart = f.order.indexOf(`door ${spec.doors.restart.join(' ')}`); const firstCard = f.order.indexOf('card');
  x.eq('the restart door ran before the card (one shared event order)', [firstRestart >= 0, firstCard > firstRestart], [true, true]);
  x.eq('exactly one decision card over 3 h', f.cards.length, 1);
  x.eq('the card carries the trail and one decision · no command hints', [/시도: .*① 재틱.*③ 재기동 문/u.test(f.cards[0] ?? ''), /결정 필요:/u.test(f.cards[0] ?? ''), noHints(f.cards)], [true, true, true]);
  x.eq('the finding escalated (human)', f.findings.some(r => r.event === 'escalated' && r.human), true);
  x.eq('self-healed ratio 0', selfHealedRatio(f.findings as unknown as Array<Record<string, unknown>>, policy().kpi!).ratio, 0);
  return x.done();
};

// the auditor-driven ladder (prescriptions): FED-AUDITOR writes the row → GUARDIAN runs step ① re-tick · ② deputy · ③ restart door
// for the prescribed agent and writes ONE consumption row each with the before/after receipt
const RX3: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx);
  const kit = fakeKit(['host-a']);
  kit.measures.dsp = ['late:pulse · unmeasured:- · ok:3', 'late:pulse · unmeasured:- · ok:3', 'late:pulse · unmeasured:- · ok:3', 'late:pulse · unmeasured:- · ok:3', 'late:pulse · unmeasured:- · ok:3', 'late:- · unmeasured:- · ok:4'];
  for (const [fid, action] of [['A-1', 'restart-tick'], ['A-2', 'hand-duty-to-deputy'], ['A-3', 'request-restart']] as const)
    kit.rx.push({ finding: fid, agent: 'dsp', host: '-', sign: 'alive', action, deadline: iso(Date.now()) });
  kit.rx.push({ finding: 'A-4', agent: 'gone', host: '-', sign: 'alive', action: 'restart-tick', deadline: iso(Date.now()) });   // its door fails
  const ports = { ...kit.ports, retick: (a: string) => (a === 'gone' ? { ok: false, line: 'no such agent' } : kit.ports.retick(a)) };
  const r = runPlaybook('graphs/loop-agents/guardian/homeostasis/consume-prescriptions.yaml', 'K-GUARDIAN-DUTY-RX', ports, runOpts('GUARDIAN', 'consume-prescriptions', false));
  x.raw('trail', r.trail.join(' ')); x.raw('consumed', JSON.stringify(kit.consumed));
  x.eq('① re-tick · ② deputy · ③ restart door — each once', [kit.reticks, kit.deputies, kit.restarts], [['dsp'], ['dsp'], ['dsp']]);
  x.eq('one consumption row each · executed · by GUARDIAN', kit.consumed.map(c => `${String(c.finding)}:${String(c.executed)}:${String(c.by)}`), ['A-1:true:GUARDIAN', 'A-2:true:GUARDIAN', 'A-3:true:GUARDIAN', 'A-4:false:GUARDIAN']);
  x.eq('a failed sub-run is never consumed as executed · the parent node reports failed', [String(kit.consumed[3]?.trail).includes('failed'), r.trail.some(t => t.endsWith(':consume=failed'))], [true, true]);
  x.eq('before/after receipt on every agent row', kit.consumed.slice(0, 3).map(c => `${String(c.before)} ⇒ ${String(c.after)}`), ['late:pulse · unmeasured:- · ok:3 ⇒ late:pulse · unmeasured:- · ok:3', 'late:pulse · unmeasured:- · ok:3 ⇒ late:pulse · unmeasured:- · ok:3', 'late:pulse · unmeasured:- · ok:3 ⇒ late:- · unmeasured:- · ok:4']);
  x.eq('no card (the system acted)', kit.cards, []);
  return x.done();
};

// review r8: the real deputy pass entry — while the deputy's playbook runs, a second deputy pass (same holder · same standing token)
// enters outerPass; it must yield on the `<key>.run` grant, so the playbook executes exactly once, and the run grant is renewed
// after every node (a run longer than lease_min keeps it)
const RUN1: DailyRegressionScenario['run'] = async ctx => {
  const x = new Expect(ctx); const u = ctx.universeRoot;
  const t0 = Date.now(); seedGuardian(u, t0);
  const kit = fakeKit(['host-b']); kit.disk = { 'host-b': 99 }; kit.relief = { 'host-b': 70 };
  const nested: string[] = []; let depth = 0;
  const f = fakeOuter(u, kit, { guardian: repoSpec('guardian') }, { duringRun: ff => { if (depth > 0) return; depth++; try { const r = outerPass('RUN-DOCTOR', ['guardian'], policy(), ff.ports); nested.push(...r.rows.filter(row => row.duty === 'disk-pressure').map(row => row.line)); } finally { depth--; } } });
  let runRenews = 0; const renew0 = f.ports.renew; f.ports = { ...f.ports, renew: (k, h, g, t) => { if (k.endsWith('.run')) runRenews++; return renew0(k, h, g, t); } };
  for (const plus of [35, 51, 54]) { f.now.ms = t0 + plus * MIN; writeJsonAtomic(heartbeatPath(u, 'guardian'), heartbeatAt('guardian', f.now.ms)); ringFresh(f, 'RUN-DOCTOR', 'OP', 'GUARDIAN'); outerPass('RUN-DOCTOR', ['guardian'], policy(), f.ports); }
  x.raw('nested lines', nested.join(' | '));
  const runs = f.playbooks.filter(p => p.endsWith('/disk-pressure')).length;
  x.eq('two deputy passes (+51 · +54) → each its playbook exactly once', runs, 2);
  x.eq('every nested pass during a run yielded on the run grant', nested.length >= 2 && nested.every(l => /deputy run in progress elsewhere|deputy yielded \(lease RUN-DOCTOR\)/u.test(l)), true);
  x.eq('run grant released after each run (no live run grant left)', leaseHolder(leaseDir(u), 'guardian.disk-pressure.run', new Date(f.now.ms)), null);
  x.raw('run renews', String(runRenews));
  x.eq('run grant renewed after the nodes of each run', runRenews >= 2, true);
  return x.done();
};

export const homeostasisScenarios: readonly DailyRegressionScenario[] = [
  scene('S1', 'GUARDIAN main tick frozen in a hung turn → the inner sidecar cancels it (exact pid) and re-ticks · no deputy', S1),
  scene('S2', 'inner sidecar killed ⊕ GUARDIAN busy · host-b 100% → outer respawns · deputy RUN-DOCTOR takes disk · hands back after 3 healthy', S2),
  scene('S3', '500 unread ⊕ 1 crown → one digest row · crown and newest 30 kept', S3),
  scene('S4', 'host-b 100% → deputy prunes through #42812 doors · still ≥ 97% → host-b excluded (others untouched)', S4),
  scene('S5', 'GUARDIAN ⊕ RUN-DOCTOR both down → off-HQ probe sends one card ⊕ one COS digest row', S5),
  scene('S6', 'recovery flapping · two watchers → never two kit runs per slot · ≤ 1 handback per window', S6),
  scene('S7', 'GUARDIAN and the deputy race for a duty → the lease yields exactly one writer', S7),
  scene('E1', 'inner sidecar alive but hung → outer catches it by heartbeat age · exact pid kill · respawn', E1),
  scene('E2', 'clock skew ⊕ missing fact → startup grace · then «unmeasured» = one finding for the producer\'s owner · no card · no deputy storm', E2),
  scene('E3', 'deputy in a release window still acts · release branch / cut argv refused', E3),
  scene('E4', 'restart loop → stops after max_restarts · the ladder climbs straight to the deputy', E4),
  scene('E5', 'GUARDIAN ⊕ RUN-DOCTOR ⊕ probe host unreachable → the remaining node cards once', E5),
  scene('E6', 'a crown arriving mid-fold is never folded', E6),
  scene('E7', 'exclusion and re-admission per host · a hold the kit did not set is left alone', E7),
  scene('E8', 'playbook / knowhow missing or malformed → kit default ⊕ cards · no crash', E8),
  scene('E9', 'two deputies declared → lint error ⊕ the lease picks one writer', E9),
  scene('E10', 'slow but progressing duty → slow-note only · no false takeover', E10),
  scene('RX1', 'auditor prescription overdue → duty late · GUARDIAN consumes (one row · no verdict) · duty back in SLA', RX1),
  scene('RX2', 'infra hygiene classes: exact-pid reap · load hold · allow-listed product doors only', RX2),
  scene('RX4', 'LOOP-ADDRESS-ROUTING: consumption rows carry the owning seat · readback cards only to windowed owners', RX4),
  scene('MF1', 'guardian-survival: a disk / credential fail still runs the later duties · the run ends failed (#42826 must-fix 1)', MF1),
  scene('MF2', 'lease fencing: a stale owner neither renews nor releases a newer grant · no same-name re-entry · no token-less release · real concurrent racers (must-fix 2)', MF2),
  scene('MF3', 'prescription ledger missing / unreadable → unmeasured, never an empty healthy queue (must-fix 3)', MF3),
  scene('MF4', 'an unconsumed prescription is late at its deadline · no max_lag_min on top (must-fix 4)', MF4),
  scene('MF5', 'queue folded in full through the cursor index · old open row found · old consumption kept · rotation re-folds (must-fix 5)', MF5),
  scene('MF6', 'the fold delivers a readable digest mail ⊕ full list before marking · failed delivery folds nothing (must-fix 6)', MF6),
  scene('GR1', 'first evaluation after start: peer never beat · OP seat · producer not run yet → 0 cards · silent peer kicked first, one decision card after (COORD-HOMEOSTASIS-NO-FALSE-ALARM)', GR1),
  scene('SH1', 'transient pulse gap → auto tick ⊕ respawn → ok · 0 Telegram · healed without a human (11:41)', SH1),
  scene('SH2', 'repeated failure → deputy covers → handback · 0 Telegram · healed without a human (11:41)', SH2),
  scene('SH3', 'ladder exhausted (re-tick · deputy · restart door) → exactly one decision card with its trail · no command hints (11:41)', SH3),
  scene('RUN1', 'a second deputy pass entering while the playbook runs yields on the run grant · exactly one execution · the grant renewed per node (review r8)', RUN1),
  scene('RX3', 'auditor prescriptions ① re-tick ② deputy ③ restart door → one consumption row each with a before/after receipt (11:41)', RX3),
];
