// SIM-WORLD supervisors · GATE-DESK (LOOP-AGENT-V4-FANOUT 2a · 내부 문서 `GATE-INTAKE` §9 · 대표 12-01 19:3x «쓰레드·자식 관리가
// 쉬운 것은 아니니 엣지 시나리오까지»). The product's desk kit (src/kit/gate-desk: submit · collect · dispatchOnce · finish ·
// requeueBusy over the real file ledger) and the product's judge butler tick (src/judge-butler/body.ts runTick with the desk
// port) over a minute-tick world. Only the outside is fake: the clock, the guardian's room, and the runner processes (a fleet of
// pids that finish · die · hang · lose their host). Shipped kinds = graphs/policies/job-kinds.yaml.
//   GATE-DESK-E1  orphan: the desk restarts while runners live → re-adopted by launchKey · launches = jobs (no duplicate)
//   GATE-DESK-E2  runner dies → automatic infra retry; hangs → lost (past timeout + grace, pid killed) → re-submit once → cap
//   GATE-DESK-E3  double harvest: two butler instances on one snapshot → one sign (cell CAS) · one collect per requester
//   GATE-DESK-E4  PR head moves while the scene runs → the old head's result is set aside · the new head is a new job
//   GATE-DESK-E5  flood 200 · room 0 → 0 launches, the age grows · room back → never above room · never the HQ host
//   GATE-DESK-E6  host drops mid-run → automatic infra retry on another host · the late result of the old try is dropped
//   GATE-DESK-E7  partial verification failure → the rest done · failures re-submitted · a second failure is a case (fail-closed)
//   GATE-DESK-E8  slow job + 10 fast requester ticks → reused 10 · launched 1 · status shows the running host
//   GATE-DESK-E9  an hour of jobs → no live runner of a finished job · no lock / tmp file left · gc after keep_done_min → empty
//   GATE-DESK-E10 the butler tick with 60 signable cells never waits: submits ≤ desk_submit_per_tick, the rest next tick
// Literal expectations (OPS-RULES 11) · LLM 0 · no ssh · no mail.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { collect, dispatchOnce, fileDeskStore, finish, parseJobKinds, requeueBusy, submit, type DeskStore, type Job, type JobKinds, type RoomHost } from '../../../kit/gate-desk/index.js';
import { buildAgentDump, childRunFactFromJob, parseLoopDumpPolicy, renderAgentMd } from '../../../loop-agent/v3/loop-dump.js';
import { runTick, type ButlerPorts, type ButlerView, type DeskPort } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const kinds: JobKinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
const dumpPolicy = parseLoopDumpPolicy(readFileSync(join(repo, 'graphs/policies/loop-dump.yaml'), 'utf8'));
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit)
const T0 = Date.UTC(2026, 11, 1, 10, 0);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const same = (reason: string, got: unknown, want: unknown): SimWorldScenarioOutcome | null => (JSON.stringify(got) === JSON.stringify(want) ? null : fail(reason, { got, want }));

type Behaviour = { mins: number; end: 'done' | 'fail' | 'fail-infra' | 'die' | 'hang' | 'busy'; rc?: number };
interface Runner { pid: number; key: string; attempt: number; host: string; until: number; b: Behaviour; dead: boolean; settled: boolean }

/** The world: a real file ledger in a scratch dir, a fake clock, the guardian's room, a fleet of fake runner processes. */
export class DeskWorld {
  readonly dir = mkdtempSync(join(tmpdir(), 'gate-desk-sim-'));
  now = T0;
  store: DeskStore;
  fleet = new Map<number, Runner>();
  nextPid = 4000;
  launches: Array<{ key: string; host: string; attempt: number }> = [];
  infraRetries: string[] = [];
  peak = 0;
  room: (lane: string) => readonly RoomHost[] = () => [{ host: 'vm1', free: 2, tags: ['capability:userns'] }, { host: 'vm2', free: 2, tags: ['capability:userns'] }];
  constructor(public behave: (job: Job, n: number) => Behaviour, readonly runnerHost = 'hq0') { this.store = fileDeskStore(join(this.dir, 'gate-desk'), () => this.now); }
  /** A desk «restart»: a fresh store object over the same files (in-memory state gone · processes keep running). */
  restartDesk(): void { this.store = fileDeskStore(join(this.dir, 'gate-desk'), () => this.now); }
  submit(by: string, kind: string, params: Record<string, string>) { return submit(this.store, kinds, { kind, by, params }, this.now); }
  dispatch() {
    const r = dispatchOnce(this.store, kinds, {
      nowMs: this.now, runnerHost: this.runnerHost,
      alive: (pid) => { const x = this.fleet.get(pid); return !!x && !x.dead; },
      kill: (pid) => { const x = this.fleet.get(pid); if (x) x.dead = true; },
      room: (lane) => this.room(lane),
      launch: (job) => {
        const pid = this.nextPid++;
        const n = this.launches.filter((l) => l.key === job.key).length;
        const b = this.behave(job, n);
        this.fleet.set(pid, { pid, key: job.key, attempt: job.attempt, host: job.host!, until: this.now + b.mins * MIN, b, dead: false, settled: false });
        this.launches.push({ key: job.key, host: job.host!, attempt: job.attempt });
        return pid;
      },
    });
    for (const retry of r.infraRequeued ?? []) this.infraRetries.push(this.store.read(retry.key)!.params.cell!);
    const live = [...this.fleet.values()].filter((x) => !x.dead && !x.settled).length;
    this.peak = Math.max(this.peak, live);
    return r;
  }
  /** Runners whose time came finish (or die / hang / get a busy host) through the product's finish / requeueBusy. */
  settle(): void {
    for (const x of this.fleet.values()) {
      if (x.dead || x.settled || this.now < x.until) continue;
      if (x.b.end === 'hang') continue;
      if (x.b.end === 'die') { x.dead = true; continue; }
      x.settled = true; x.dead = true; // the runner process exits after finishing
      if (x.b.end === 'busy') { requeueBusy(this.store, x.key, x.attempt, `host ${x.host} busy`, this.now); continue; }
      if (x.b.end === 'fail') { finish(this.store, x.key, x.attempt, { rc: 1, why: 'verification failed', failed: true }, this.now); continue; }
      if (x.b.end === 'fail-infra') { finish(this.store, x.key, x.attempt, { rc: null, why: `infra ssh-lost @${x.host}`, failed: true }, this.now); continue; }
      finish(this.store, x.key, x.attempt, { rc: x.b.rc ?? 0, outTail: `ran on ${x.host}`, receiptPath: `receipts/${x.key}/receipt.json` }, this.now);
    }
  }
  step(n = 1): void { for (let i = 0; i < n; i++) { this.now += MIN; this.settle(); this.dispatch(); } }
  jobs(): Job[] { return this.store.list(); }
  cleanup(): void { rmSync(this.dir, { recursive: true, force: true }); }
}

/** The butler's desk port over a world (the same shape src/judge-butler/live.ts wires to the live desk). */
export const deskPort = (w: DeskWorld, by = 'JUDGE-BUTLER'): DeskPort => ({
  submit: (kind, params) => { const r = w.submit(by, kind, { ...params }); return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt }; },
  collect: () => collect(w.store, by),
});

/** A small judge world: signable yellow cells (same-head receipt · focused 0 fail · an evidence command in the title). */
export function butlerWorld(w: DeskWorld, n: number, memDir = join(w.dir, 'butler')) {
  const h = 'c'.repeat(40);
  const cells = new Map<string, CellIn & { status: string; evidence: string }>();
  const facts = new Map<number, PrFacts>();
  for (let i = 0; i < n; i++) {
    const id = `GD-${i}`; const pr = 52000 + i;
    cells.set(id, { id, title: `${id}\n- 완료 경계 증거 명령: bun test src/gd-${i}.test.ts`, doneCriterion: 'Merged change with passing receipt', status: 'yellow', owner: 'TC-H-1', evidence: `#${pr} merged`, updatedAt: '2026-12-01T09:00:00.000Z', updatedBy: 'TC' });
    facts.set(pr, { pr, merged: true, landedHead: h, receipt: { head: h, dir: `PREGATE-GREEN/${pr}-cccccccccccc-vm1`, focusedFiles: 1, focused: { pass: 3, fail: 0 } }, files: [`src/gd-${i}.ts`], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } });
  }
  let signs = 0;
  const ports = (port: DeskPort, dir = memDir): ButlerPorts => ({
    memory: fileMemory(dir), merged: new Set(facts.keys()),
    sign(id, evidence, expected, a) {
      const c = cells.get(id)!;
      if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error(`snapshot changed (${c.status})`); // the ledger's CAS write
      Object.assign(c, { status: 'green', evidence, updatedBy: a.decidedBy }); signs++;
    },
    readCell: (id) => (cells.has(id) ? { ...cells.get(id)! } : null),
    freshFacts: () => facts,
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async (input) => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map((req) => ({ id: req.id, classification: 'must', fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'gate-desk sim' })) }),
    expireHolds: () => [],
    post: () => null,
    answerHand: () => null, escalateHand: () => null,
    desk: port,
  } as ButlerPorts);
  const view = (build = 'b'.repeat(40)): ButlerView => ({ now: new Date(w.now), version: '0.4.3', build, cells: [...cells.values()].map((c) => ({ ...c })), prFacts: facts, holds: [], blocks: [], hands: [] });
  return { cells, facts, ports, view, signs: () => signs };
}

// ── scenes ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const e4 = (cell: string, build = 'b'.repeat(40)) => ({ cell, version: '0.4.3', build });
const dur = (ctx: SimWorldScenarioContext, lo: number, hi: number) => lo + Math.floor(ctx.random() * (hi - lo + 1));

async function e1Orphan(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new DeskWorld(() => ({ mins: dur(ctx, 4, 6), end: 'done' }));
  try {
    for (let i = 0; i < 3; i++) w.submit('JUDGE-BUTLER', 'e4-evidence', e4(`O-${i}`));
    w.dispatch();
    w.step(1);
    w.restartDesk(); // the desk process restarts — runners keep going
    let reused = 0;
    for (let t = 0; t < 8; t++) { for (let i = 0; i < 3; i++) if (w.submit('JUDGE-BUTLER', 'e4-evidence', e4(`O-${i}`)).reused) reused++; w.step(1); }
    return same('E1 launches · done · reused', { launches: w.launches.length, done: w.jobs().filter((j) => j.status === 'done').length, reusedAtLeast3: reused >= 3 }, { launches: 3, done: 3, reusedAtLeast3: true }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e2DieHang(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new DeskWorld((job, n) => (job.params.cell === 'DIE' ? (n === 0 ? { mins: 2, end: 'die' } : { mins: dur(ctx, 2, 4), end: 'done' }) : { mins: 1, end: 'hang' }));
  try {
    const port = deskPort(w);
    port.submit('e4-evidence', e4('DIE')); port.submit('e4-evidence', e4('HANG'));
    w.dispatch();
    const cases: string[] = [];
    let blockedMs = 0;
    for (let t = 0; t < 40; t++) {
      w.step(1);
      const before = w.now;
      for (const j of port.collect()) { const again = j.status === 'done' ? null : port.submit(j.kind as 'e4-evidence', j.params); cases.push(`${j.params.cell}:${j.status}:${j.attempt}${again ? (again.requeued ? '→again' : '→cap') : ''}`); }
      blockedMs += w.now - before; // the requester's collect/submit never advance the world clock (no wait)
    }
    const hung = [...w.fleet.values()].filter((x) => x.b.end === 'hang');
    return same('E2 cases · hung pids killed · requester blocked', { cases, infraRetries: w.infraRetries, hungAlive: hung.filter((x) => !x.dead).length, blockedMs },
      { cases: ['DIE:done:2', 'HANG:lost:1→again', 'HANG:lost:2→cap'], infraRetries: ['DIE'], hungAlive: 0, blockedMs: 0 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e3DoubleHarvest(): Promise<SimWorldScenarioOutcome> {
  const w = new DeskWorld(() => ({ mins: 3, end: 'done' }));
  try {
    const b = butlerWorld(w, 1);
    const snap = b.view();
    // two butler instances (scale-out) tick on the same snapshot at once, each with its own memory, one requester address
    const [ra, rb] = await Promise.all([runTick(snap, b.ports(deskPort(w), join(w.dir, 'm-a'))), runTick(snap, b.ports(deskPort(w), join(w.dir, 'm-b')))]);
    const submitted = (ra.desk?.submitted ?? 0) + (rb.desk?.submitted ?? 0);
    w.dispatch(); w.step(5);
    const [ca, cb] = [deskPort(w).collect().length, deskPort(w).collect().length];
    return same('E3 signs · jobs · submits · collects', { signs: b.signs(), jobs: w.jobs().length, submitted, collects: [ca, cb], launches: w.launches.length }, { signs: 1, jobs: 1, submitted: 1, collects: [1, 0], launches: 1 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e4HeadMoves(): Promise<SimWorldScenarioOutcome> {
  const w = new DeskWorld(() => ({ mins: 4, end: 'done' }));
  try {
    const b = butlerWorld(w, 0);
    const A = 'a'.repeat(40); const B = 'd'.repeat(40);
    b.facts.set(53000, { pr: 53000, merged: true, landedHead: A, receipt: null, files: [], securityFindings: [], binding: null } as unknown as PrFacts);
    const port = deskPort(w);
    const sa = port.submit('sim-scene', { world: 'supervisors', scene: 'S1', pr: '53000', head: A, cell: 'HC' });
    w.dispatch(); w.step(1);
    b.facts.set(53000, { ...b.facts.get(53000)!, landedHead: B }); // a new head lands while the scene runs
    const sb = port.submit('sim-scene', { world: 'supervisors', scene: 'S1', pr: '53000', head: B, cell: 'HC' });
    w.step(6);
    const r = await runTick(b.view(), b.ports(port));
    return same('E4 keys · harvest', { newKey: sa.key !== sb.key, stale: r.desk?.stale, done: r.desk?.done, launches: w.launches.length }, { newKey: true, stale: 1, done: 1, launches: 2 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e5Flood(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new DeskWorld(() => ({ mins: dur(ctx, 2, 5), end: 'done' }));
  try {
    let open = false;
    w.room = () => (open ? [{ host: 'vm1', free: 1, tags: ['capability:userns'] }, { host: 'vm2', free: 1, tags: ['capability:userns'] }, { host: 'vm3', free: 1, tags: ['capability:userns'] }, { host: 'vm4', free: 1, tags: ['capability:userns'] }] : []);
    for (let i = 0; i < 200; i++) w.submit('JUDGE-BUTLER', 'e4-evidence', e4(`F-${i}`));
    let r = w.dispatch();
    for (let t = 0; t < 10; t++) { w.step(1); r = w.dispatch(); }
    const closed = { launches: w.launches.length, queued: r.queued['e4-evidence']?.count, oldestAtLeast10: (r.queued['e4-evidence']?.oldestMin ?? 0) >= 10 };
    open = true;
    for (let t = 0; t < 400 && w.jobs().some((j) => j.status !== 'done'); t++) w.step(1);
    const hosts = [...new Set(w.launches.map((l) => l.host))].sort();
    return same('E5 closed room · peak · hosts · done', { closed, peakAtMost4: w.peak <= 4, hq: hosts.includes('hq0'), hosts, done: w.jobs().filter((j) => j.status === 'done').length },
      { closed: { launches: 0, queued: 200, oldestAtLeast10: true }, peakAtMost4: true, hq: false, hosts: ['vm1', 'vm2', 'vm3', 'vm4'], done: 200 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e6HostDrops(): Promise<SimWorldScenarioOutcome> {
  let h1Up = true;
  const w = new DeskWorld((job, n) => (n === 0 ? { mins: 2, end: 'fail-infra' } : { mins: 3, end: 'done' }));
  try {
    w.room = () => (h1Up ? [{ host: 'vm1', free: 1, tags: ['capability:userns'] }] : [{ host: 'vm3', free: 1, tags: ['capability:userns'] }]);
    const port = deskPort(w);
    const initial = port.submit('e4-evidence', e4('HD'));
    w.dispatch();
    h1Up = false; // #43693: the desk retries the lost host automatically on the surviving host.
    w.step(2);
    const first = port.collect();
    const again = port.submit('e4-evidence', e4('HD'));
    w.dispatch(); w.step(1);
    // the late result of attempt 1 arrives now (a stale runner) — the ledger keeps attempt 2's run only
    finish(w.store, initial.key, 1, { rc: 0, outTail: 'late from vm1' }, w.now);
    w.step(4);
    const j = w.jobs()[0]!;
    return same('E6 retry host · late result dropped', { first: first.map((x) => `${x.status}:${x.result?.why}`), reused: again.reused, infraRetries: w.infraRetries, hosts: w.launches.map(l => l.host), final: `${j.status}:${j.attempt}:${j.host}:${j.result?.outTail}` },
      { first: [], reused: true, infraRetries: ['HD'], hosts: ['vm1', 'vm3'], final: 'done:2:vm3:ran on vm3' }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e7Partial(): Promise<SimWorldScenarioOutcome> {
  const failing = new Set(['P-1', 'P-3']);
  const w = new DeskWorld((job, n) => (failing.has(job.params.cell!) && (job.params.cell === 'P-3' || n === 0) ? { mins: 2, end: 'fail' } : { mins: 2, end: 'done' }));
  try {
    w.room = () => ['vm1', 'vm2', 'vm3', 'vm5', 'vm4'].map((host) => ({ host, free: 1, tags: ['capability:userns'] }));
    const b = butlerWorld(w, 0);
    const port = deskPort(w);
    for (let i = 0; i < 5; i++) port.submit('e4-evidence', e4(`P-${i}`));
    w.dispatch(); w.step(3);
    const r1 = await runTick(b.view(), b.ports(port));
    w.step(4);
    const r2 = await runTick(b.view(), b.ports(port));
    const capCases = fileMemory(join(w.dir, 'butler')).cases(100).filter((c) => c.kind === 'verify-failed').map((c) => c.subject);
    return same('E7 tick 1 · tick 2 · cap cases', { t1: { done: r1.desk?.done, resubmitted: r1.desk?.resubmitted }, t2: { done: r2.desk?.done, failed: r2.desk?.failed }, capCases },
      { t1: { done: 3, resubmitted: 2 }, t2: { done: 1, failed: 1 }, capCases: ['P-3'] }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e8Slow(): Promise<SimWorldScenarioOutcome> {
  const w = new DeskWorld(() => ({ mins: 15, end: 'done' }));
  try {
    const port = deskPort(w);
    const p = { world: 'supervisors', scene: 'SLOW', pr: '54000', head: 'e'.repeat(40), cell: 'SL' };
    port.submit('sim-scene', p); w.dispatch();
    let reused = 0;
    for (let t = 0; t < 10; t++) { w.step(1); if (port.submit('sim-scene', p).reused) reused++; }
    const j = w.jobs()[0]!;
    const dump = buildAgentDump({
      id: 'judge-butler', address: 'JUDGE-BUTLER', name: '판정 집사', host: 'hq0', space: 'JUD', l0: 'JUD', rank: 'supervisor',
      level: 'live', levelBy: 'agent.yaml', liveness: 'alive', lastTickAt: new Date(w.now).toISOString(), cadenceMin: 1, staleAfterMin: 1,
      refused: null, llm: { voiceModel: null, turnsPerHour: null, voicePerHourMax: null }, judgeTurnsMs: [], rightsProfile: 'coordinator',
      kpis: [], kpiHistory: [], triggers: [], fires: [], journal: [], cases: [], exec: [], lastTick: null,
      childRuns: [childRunFactFromJob(j)], voiceTurnsMs: [], speak: [], mail: null, incidents: [], logs: [], unreadable: [],
    }, new Date(w.now), dumpPolicy, dumpPolicy.sinceDefaultMin);
    const md = renderAgentMd(dump, dumpPolicy);
    const dumpVisible = md.includes('## 자식 런') && md.includes(j.key) && md.includes('| SL |') && md.includes('| eeeeeeeeeeee |') && md.includes('| vm1 |') && md.includes('| running |');
    return same('E8 reused · launches · visible', { reused, launches: w.launches.length, status: `${j.status}@${j.host}`, dumpVisible }, { reused: 10, launches: 1, status: 'running@vm1', dumpVisible: true }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e9Leaks(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new DeskWorld((job) => (job.params.cell!.endsWith('7') ? { mins: 1, end: 'hang' } : { mins: dur(ctx, 1, 4), end: 'done' }));
  try {
    const port = deskPort(w);
    for (let t = 0; t < 60; t++) {
      if (t % 2 === 0) port.submit('e4-evidence', e4(`L-${t / 2}`));
      w.step(1);
      for (const j of port.collect()) if (j.status !== 'done') port.submit(j.kind as 'e4-evidence', j.params);
    }
    w.step(15); for (const _ of port.collect()) { /* drain */ }
    const terminal = new Set(w.jobs().filter((j) => j.status !== 'running' && j.status !== 'queued').map((j) => j.key));
    const zombies = [...w.fleet.values()].filter((x) => !x.dead && terminal.has(x.key)).length;
    const locks = existsSync(join(w.dir, 'gate-desk', 'locks')) ? readdirSync(join(w.dir, 'gate-desk', 'locks')).length : 0;
    const tmp = readdirSync(join(w.dir, 'gate-desk', 'jobs')).filter((f) => f.endsWith('.tmp')).length;
    w.now += (kinds.desk.keepDoneMin + 1) * MIN; w.dispatch();
    return same('E9 zombies · locks · tmp · after gc', { zombies, locks, tmp, left: w.jobs().length }, { zombies: 0, locks: 0, tmp: 0, left: 0 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function e10MainAlive(): Promise<SimWorldScenarioOutcome> {
  const w = new DeskWorld(() => ({ mins: 3, end: 'done' }));
  try {
    const b = butlerWorld(w, 60);
    const t0 = Date.now();
    const r1 = await runTick(b.view(), b.ports(deskPort(w)));
    const ms1 = Date.now() - t0;
    w.dispatch(); w.step(1);
    const t1 = Date.now();
    const r2 = await runTick(b.view(), b.ports(deskPort(w)));
    const ms2 = Date.now() - t1;
    return same('E10 signs · submits per tick · tick never waits', { signed: r1.signed.length + r2.signed.length, submits: [r1.desk?.submitted, r2.desk?.submitted], fast: ms1 < 20_000 && ms2 < 20_000, budgetOk: (r1.budget?.usedSec ?? 99) <= 5 },
      { signed: 60, submits: [40, 20], fast: true, budgetOk: true }) ?? { ok: true };
  } finally { w.cleanup(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GATE-DESK-E1', title: 'gate desk: the desk restarts while runners live → re-adopted by launchKey · launches = jobs', run: e1Orphan },
  { id: 'GATE-DESK-E2', title: 'gate desk: a runner dies / hangs → lost (hung pid killed) → re-submit once → cap · the requester never blocks', run: e2DieHang },
  { id: 'GATE-DESK-E3', title: 'gate desk: two butler instances on one snapshot → one sign (cell CAS) · one job · one collect', run: async () => e3DoubleHarvest() },
  { id: 'GATE-DESK-E4', title: 'gate desk: the PR head moves mid-run → the old head result is set aside · the new head is a new job', run: async () => e4HeadMoves() },
  { id: 'GATE-DESK-E5', title: 'gate desk: flood 200 · room 0 → no launch, the age grows · room back → never above room · never HQ', run: e5Flood },
  { id: 'GATE-DESK-E6', title: 'gate desk: the host drops mid-run → failed (infra) → re-submit → another host · the late old try is dropped', run: async () => e6HostDrops() },
  { id: 'GATE-DESK-E7', title: 'gate desk: partial failure → the rest done · failures re-submitted · a second failure is a case', run: async () => e7Partial() },
  { id: 'GATE-DESK-E8', title: 'gate desk: one slow job over 10 requester ticks → reused · launched once · status shows its host', run: async () => e8Slow() },
  { id: 'GATE-DESK-E9', title: 'gate desk: an hour of jobs → no zombie runner · no lock / tmp file · gc empties after keep_done_min', run: e9Leaks },
  { id: 'GATE-DESK-E10', title: 'gate desk: the butler tick with 60 cells never waits · submits ≤ desk_submit_per_tick, the rest next tick', run: async () => e10MainAlive() },
];
