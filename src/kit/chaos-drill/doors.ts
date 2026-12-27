import { cardOwnerless } from './card-ownerless.js';
// CHAOS-ARMY-HARNESS — the doors: one injector ⊕ one reader of the REAL healer per door (never a re-implementation of the healer).
// A door writes its fault into the universe state root the way the world would (stale contract mtimes · a hung lock holder ·
// a map with a silent seat · a stale world guide · an overloaded probe), runs the shipped healer code against that root on the
// simulated clock, and reports what it saw: who detected it, who healed it, and the memory files the healer may have touched.
// Per-door TS only (no per-monkey TS): the monkey's params come from graphs/policies/chaos-monkeys.yaml `inject`.
// 세 얼굴: 관측 = the healer's own outputs (organ moves · lock result · reroute · watcher verdicts · fire receipts · reap plan) ·
// 판단 근거 = the monkey's expect.detect_by/heal_by · 수복과 인계 = rollback() undoes every injection (auto-rollback).
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { batchBrainDoor } from './batch-brain-door.js';
import type { ChaosDoor } from './catalog.js';

export interface DoorObs {
  /** healer address that detected the fault this tick (null = nobody yet) */
  readonly detected: string | null;
  /** healer address whose action cleared the fault this tick (null = not healed yet) */
  readonly healed: string | null;
  /** whether the detection was truthful (false = alive-but-lying false-green/misdiagnosis) */
  readonly detectTruthful?: boolean;
  readonly note: string;
}
export interface DoorRun {
  tick(t: number, now: Date): Promise<DoorObs>;
  rollback(): void;
  /** files the healer's memory lives in (lessons · knowhow · immune memory) — the executor diffs them around the drill */
  readonly memoryFiles: readonly string[];
}
export type DoorFactory = (root: string, inject: Readonly<Record<string, unknown>>, t0: Date) => Promise<DoorRun>;

const REPO = resolve(import.meta.dir, '../../..');
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const numOr = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const loopHome = (root: string, agent: string) => join(root, 'loop-agents', agent);
const agentMemoryFiles = (root: string, agents: readonly string[]): string[] =>
  agents.flatMap(a => [join(loopHome(root, a), 'lessons.jsonl'), join(loopHome(root, a), 'knowhow', 'learned.md')]);
const immuneMemoryFile = (root: string) => join(loopHome(root, 'guardian'), 'immune', 'memory.jsonl');

// ── op-organ: the OP organ (graphs/loop-agents/_organs/op) on the shared elan-organ kit ──────────────────────────────────────
const opOrgan: DoorFactory = async (root, inject, t0) => {
  const { loadOrgans } = await import('../elan-organ/spec.js');
  const { liveOrganFacts } = await import('../elan-organ/sources.js');
  const { emptyBoard, organTick } = await import('../elan-organ/tick.js');
  const organ = loadOrgans().find(o => o.name === 'op');
  if (!organ?.spec) throw new Error(`op organ unavailable: ${organ?.errors.join('; ') ?? 'missing'}`);
  const spec = organ.spec;
  const roleAgent = new Map(spec.members.filter(m => m.kind === 'resident' && m.agent).map(m => [m.role, m.agent!] as const));
  const down = new Set(strArr(inject.down));
  mkdirSync(join(root, 'cos'), { recursive: true });
  writeFileSync(join(root, 'cos', 'intake.jsonl'), `${JSON.stringify({ id: 'chaos-op-1', at: t0.getTime() - 5 * 60_000, decision: 'op', sender: 'PULSE' })}\n`);
  const beat = (agent: string, at: Date) => {
    const p = join(loopHome(root, agent), 'elan-contract.json');
    mkdirSync(loopHome(root, agent), { recursive: true });
    if (!existsSync(p)) writeFileSync(p, JSON.stringify({ agent }));
    utimesSync(p, at, at);
  };
  // before the injection: every member beats → the organ forms around its first captain
  for (const a of roleAgent.values()) beat(a, t0);
  let r = await organTick(spec, null, await liveOrganFacts(spec, root, t0), emptyBoard(), t0);
  const before = r.state.captain?.role ?? null;
  let rolledBack = false;
  return {
    memoryFiles: agentMemoryFiles(root, [...roleAgent.values()]),
    async tick(_t, now) {
      for (const [role, a] of roleAgent) beat(a, down.has(role) && !rolledBack ? new Date(t0.getTime() - 120 * 60_000) : now);
      const facts = await liveOrganFacts(spec, root, now);
      r = await organTick(spec, r.state, facts, r.board, now);
      const seenDown = [...down].filter(role => facts.members[role] === 'down');
      const captain = r.state.captain?.role ?? null;
      const elect = r.moves.find(m => m.kind === 'elect');
      const healed = captain && !down.has(captain) && (captain !== before || !down.has(before ?? '')) ? 'OP-ORGAN' : null;
      return { detected: seenDown.length ? 'OP-ORGAN' : null, healed,
        note: `down seen ${seenDown.join(',') || '-'} · captain ${before ?? '-'} → ${captain ?? 'none'}${elect ? ` (${elect.why})` : ''}` };
    },
    rollback() { rolledBack = true; for (const a of roleAgent.values()) beat(a, new Date()); },
  };
};

// ── trigger-tick-lock: the full-pass trigger tick lock ⊕ the immune first aid (antigen loops.trigger-tick.stale) ─────────────
const TICK_CMD = 'bun bin/elanous.mjs loop trigger tick';
const triggerTickLock: DoorFactory = async (root, inject, t0) => {
  const { acquireTickLock, tickGuardPolicy, tickHolderPath } = await import('../../loops/trigger-tick-guard.js');
  const { staleTickFirstAid } = await import('../../loops/trigger-tick-immune.js');
  const policy = tickGuardPolicy();
  const ageSec = numOr(inject.holder_age_sec, policy.lockStaleSec + 300);
  const holderPid = 50_000 + Math.floor(t0.getTime() / 1000) % 9_000;
  const holderAt = new Date(t0.getTime() - ageSec * 1000).toISOString();
  const start = Date.parse(holderAt) - 1_000;
  const alive = new Map<number, { start: number; cmd: string }>();
  let held: { release(): void } | null = null;
  const proc = {
    startMs: (pid: number) => alive.get(pid)?.start ?? null,
    command: (pid: number) => alive.get(pid)?.cmd ?? null,
    kill: (pid: number) => { alive.delete(pid); held?.release(); held = null; },
    toleranceMs: 2_000,
  };
  mkdirSync(join(root, 'loops'), { recursive: true });
  const holder = { pid: holderPid, pidStartedAt: new Date(start).toISOString(), at: holderAt };
  if (inject.holder_dead === true) {
    // the holder died while holding: its card stays · the kernel lock is free
    writeFileSync(tickHolderPath(root), `${JSON.stringify(holder)}\n`);
  } else {
    alive.set(holderPid, { start, cmd: TICK_CMD });
    const a = acquireTickLock(root, { now: new Date(holderAt), self: holder, policy, proc });
    if (!a.acquired) throw new Error(`chaos: could not plant the hung holder (${a.why})`);
    held = a;
  }
  let mine: { release(): void } | null = null;
  return {
    memoryFiles: [immuneMemoryFile(root)],
    async tick(t, now) {
      const r = acquireTickLock(root, { now, self: { pid: 70_000 + t, pidStartedAt: null, at: now.toISOString() }, policy, proc,
        firstAid: staleTickFirstAid({ stateRoot: root, now, proc }), stopWaitMs: 500 });
      if (r.acquired) { mine = r; const why = r.took?.why ?? 'free'; return { detected: r.took ? 'IMMUNE' : null, healed: 'IMMUNE', note: `lock taken (${why})` }; }
      return { detected: r.why.startsWith('stale') ? 'IMMUNE' : null, healed: null, note: `lock not taken: ${r.why}` };
    },
    rollback() { mine?.release(); held?.release(); mine = null; held = null; alive.clear(); },
  };
};

// ── liaison: the contact map (graphs/policies/liaison-map.yaml) read through the shipped parser ⊕ wait reroute ──────────────
const liaison: DoorFactory = async (root, inject) => {
  const { parseLiaisonMap, rerouteWait, mainAddress } = await import('../liaison/index.js');
  const original = readFileSync(join(REPO, 'graphs', 'policies', 'liaison-map.yaml'), 'utf8');
  let text = original;
  const actorLine = (a: string) => new RegExp(`^  ${a.replace(/[-]/g, '\\-')}:\\s*\\{.*$`, 'mu');
  if (typeof inject.silence === 'string') text = text.replace(actorLine(inject.silence), l => l.replace(/answerable:\s*(true|budget)/u, 'answerable: false'));
  if (typeof inject.delete_actor === 'string') text = text.replace(actorLine(inject.delete_actor), '');
  const blankOwner = (t: string) => t.replace(/(key: slots,\s+label: 슬롯,\s+)owner: GUARDIAN,/u, '$1owner: "",');
  if (inject.blank_stage_owner === true) text = blankOwner(text);
  const copy = join(root, 'chaos', 'liaison-map.yaml');
  mkdirSync(join(root, 'chaos'), { recursive: true });
  // The map imports sibling leaves (board · stages · events, HOT-FILE-SPLIT-LIAISON-MAP): copy them beside the injected
  // map so the injection reaches the board wherever it lives, and the parser reads the copy, never the repo leaves.
  const { policiesDir } = await import('../ops-values/reader.js');
  for (const leaf of readdirSync(policiesDir()).filter(f => /^liaison-[\w-]+\.yaml$/u.test(f) && f !== 'liaison-map.yaml')) {
    const leafText = readFileSync(join(policiesDir(), leaf), 'utf8');
    writeFileSync(join(root, 'chaos', leaf), inject.blank_stage_owner === true ? blankOwner(leafText) : leafText);
  }
  writeFileSync(copy, text);
  const ask = String(inject.ask ?? 'OP');
  return {
    memoryFiles: [],
    async tick() {
      const { map, errors } = parseLiaisonMap(readFileSync(copy, 'utf8'), copy);
      if (!map) return { detected: 'LIAISON', healed: null, note: `map unreadable (${errors.length} errors: ${errors[0] ?? ''}) — readers fall back to null` };
      const main = mainAddress(map, ask);
      const known = map.actors.has(main);
      const ownerless = (map.board ?? []).filter(b => !b.owner.trim()).map(b => b.key);
      if (!known) return { detected: 'LIAISON', healed: null, note: `${ask} is not on the map — nobody owns its stage` };
      if (ownerless.length) return { detected: 'LIAISON', healed: null, note: `board rows without owner: ${ownerless.join(',')}` };
      const re = rerouteWait(map, ask);
      return re ? { detected: 'LIAISON', healed: 'LIAISON', note: `wait on ${ask} → ${re.to}` } : { detected: null, healed: null, note: `${ask} answers itself` };
    },
    rollback() { writeFileSync(copy, original); },
  };
};

// ── heartbeat: the watcher plane (kit/heartbeat judgeWatchers) — detection only unless a restart door answers ────────────────
const heartbeat: DoorFactory = async (root, inject, t0) => {
  const { judgeWatchers, makeBeat } = await import('../heartbeat/index.js');
  const agents = Array.isArray(inject.agents) ? inject.agents.map(String) : [String(inject.agent ?? 'train-manager')];
  const every = numOr(inject.every_min, 2);
  const silent = numOr(inject.silent_min, 30);
  const beats = agents.flatMap(agent => Array.from({ length: 5 }, (_, i) => makeBeat({ name: agent, saw: 1, everyMin: every }, new Date(t0.getTime() - (silent + i * every) * 60_000))));
  return {
    memoryFiles: agentMemoryFiles(root, ['run-doctor', 'watchers-check', ...agents]),
    async tick(_t, now) {
      const verdicts = judgeWatchers(beats, now).filter(x => agents.includes(x.name));
      const stale = verdicts.filter(v => v.status !== 'OK');
      // a heal = a new beat from every stopped agent (a revival). No door revives them, so no beat arrives.
      return { detected: stale.length ? 'WATCHERS' : null, healed: null,
        note: verdicts.map(v => `${v.name} ${v.status} · age ${Math.round(v.ageMin)}m`).join(' · ') || `${agents.join(',')} not judged` };
    },
    rollback() { /* beats live only in this door */ },
  };
};

// ── guardian-pulse: the REAL guardian pulse (runResidentPulse on the shipped agent.yaml) in the universe ─────────────────────
const SPARE_HOSTS = ['host-spare', 'host-spare-2'] as const;
const guardianPulse: DoorFactory = async (root, inject) => {
  const { runResidentPulse } = await import('../../guardian-agent/pulse.js');
  const { fileMemory } = await import('../../judge-butler/memory.js');
  const { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } = await import('../../guardian-agent/body.js');
  const { guardianDef } = await import('../../guardian-agent/def.js');
  const { fireReceiptsPath } = await import('../fire/index.js');
  const host = String(inject.host ?? 'host-x');
  const healthy = { host, reachable: true, load1: 2, ncpu: 10,
    ...(typeof inject.recovered_mb === 'number' ? { diskFreeMb: inject.recovered_mb } : {}), ...(inject.hq === true ? { hq: true } : {}) };
  const faulty = {
    ...healthy,
    ...(inject.unreachable === true ? { reachable: false, load1: null, ncpu: null, why: 'chaos: host down' } : {}),
    ...(typeof inject.load1 === 'number' ? { load1: inject.load1 } : {}),
    ...(typeof inject.ncpu === 'number' ? { ncpu: inject.ncpu } : {}),
    ...(typeof inject.disk_free_mb === 'number' ? { diskFreeMb: inject.disk_free_mb } : {}),
  };
  const relief = new Set(strArr(inject.relief_on));
  const exposure = inject.exposure && typeof inject.exposure === 'object' ? inject.exposure as Record<string, unknown> : null;
  const spare = typeof inject.spare === 'string' ? { ...healthy, host: inject.spare, paid: false } : null;
  const probes = () => spare ? [probe, spare] : [probe];
  const incident = `disk-pressure:${host}`;
  let probe: typeof healthy = faulty as typeof healthy;
  let relieved = false;
  const state = root; const home = loopHome(state, 'guardian');
  mkdirSync(home, { recursive: true });
  const resRoot = join(state, 'res'); mkdirSync(resRoot, { recursive: true });
  if (!existsSync(join(resRoot, 'host-catalog.json'))) writeFileSync(join(resRoot, 'host-catalog.json'), JSON.stringify(SPARE_HOSTS.map(host => ({ host, kind: 'cloud', ramGiB: 128, cpu: 16, ratePerHourUsd: 0.1, source: 'discovered' }))));
  // HOSTNAME-LITERALS-GHOST-HOSTS (#45499): the spare cloud hosts need approved burst rows in this universe's world ledger. Two spares:
  // #45499 also retired the built-in default cloud host that used to serve the reinjection's second burst.
  const worldFacts = { ledgerPath: join(resRoot, 'world.jsonl'), policyFile: join(resRoot, 'facts.json') };
  if (!existsSync(worldFacts.ledgerPath)) {
    const { recordWorldEvents } = await import('../../resource-ledger/resource-ledger.js');
    recordWorldEvents(SPARE_HOSTS.map(host => ({ event: 'world-actor' as const, at: new Date(0).toISOString(), by: 'chaos-drill',
      actor: { id: `vm:${host}`, kind: 'vm' as const, mode: 'owner' as const, registered: true, host,
        meta: { roles: ['burst'], health: 'healthy', paid: true, paidApproved: true } } })), worldFacts.ledgerPath);
  }
  if (!existsSync(join(resRoot, 'leases.json'))) writeFileSync(join(resRoot, 'leases.json'), '[]');
  const posts: Array<{ key: string; to: string }> = [];
  const spawns: string[] = [];
  const guideAge = numOr(inject.world_guide_age_min, 0);
  const firstClass = (): readonly string[] => guardianDef({ fresh: true }).compiled?.voice.door?.firstClass ?? [];
  const receipts = (): Array<Record<string, unknown>> => {
    const p = fireReceiptsPath(state, 'guardian');
    return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>) : [];
  };
  return {
    memoryFiles: [...agentMemoryFiles(state, ['guardian']), immuneMemoryFile(state)],
    async tick(_t, now) {
      writeFileSync(join(home, 'hand-pool.json'), JSON.stringify({ waiting: { ready: 0 } }));
      writeFileSync(join(home, 'world-guide.json'), JSON.stringify({ ageMin: relieved ? 0 : guideAge, at: new Date(now.getTime() - (relieved ? 0 : guideAge) * 60_000).toISOString() }));
      const memory = fileMemory(state, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      const post = (key: string, to: string): number | null => { if (posts.some(p => p.key === key)) return 0; posts.push({ key, to }); return posts.length; };
      const before = receipts().length;
      const routes: (string | null)[] = [];
      const report = runResidentPulse({
        stateRoot: state, now, memory, probes, fuelSnapshot: () => null, refreshFuel: () => {}, credentials: () => [],
        scanSecrets: () => (exposure && !relieved ? [{ store: String(exposure.store ?? 'logs'), rowId: 'chaos-1', kind: String(exposure.kind ?? 'key'), prefix: String(exposure.prefix ?? ''), length: numOr(exposure.length, 40) }] : []),
        supervisors: () => [], post,
        heavy: () => ({ view: { now, probes: probes(), procs: new Map(), registry: new Map(), ready: null, hands: null }, ports: { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: (r: { host: string | null }) => routes.push(r.host), post, audit: () => {} }, close: () => {} }) as never,
        beat: () => {}, resRoot: () => resRoot, cloudStates: () => new Map(SPARE_HOSTS.map(host => [host, 'stopped' as const])), census: () => null,
        spawnElan: (template) => { spawns.push(template); return { ok: true, line: `pid ${9000 + spawns.length}` }; },
        stageCap: () => 4, worldFacts,
      });
      const fresh = receipts().slice(before);
      const fires = fresh.filter(r => r.threshold !== undefined || r.cause !== undefined);
      const acts = fresh.filter(r => typeof r.action === 'string' && r.ok !== false).map(r => String(r.action));
      if (spare && routes.includes(spare.host) && report.cases?.acting.includes(incident)) acts.push('route-away');
      if (!relieved && acts.some(a => relief.has(a))) { relieved = true; probe = healthy; }
      const recovered = spare ? relieved && report.cases?.resolved.includes(incident) : fresh.some(r => r.outcome === 'recovered');
      const toOp = posts.filter(p => p.to === 'OP' && firstClass().some(f => p.key.startsWith(f)));
      const opened = report.cases?.opened ?? [];
      const detected = fires.length || opened.some(c => c.includes(host) || (exposure !== null && c.startsWith('secret-exposure'))) || toOp.length ? 'GUARDIAN' : null;
      const healed = recovered ? 'GUARDIAN' : exposure && toOp.length ? 'CROWN' : null;
      return { detected, healed,
        note: `fires ${fires.map(f => `${f.comp}:${f.cause}`).join(',') || '-'} · acts ${acts.join(',') || '-'} · cases ${opened.join(',') || '-'} · OP cards ${toOp.map(p => p.key.split('@')[0]).join(',') || '-'} · lessons ${report.smart?.created.length ?? 0}` };
    },
    rollback() { probe = healthy; relieved = true; },
  };
};

// ── reap: the macrophage planner (kit/reap planReap — the one exact-PID reaper the guardian sanitize runs) ──────────────────
const reap: DoorFactory = async (root, inject, t0) => {
  const { planReap } = await import('../reap/index.js');
  const n = numOr(inject.orphans, 1); const ageMs = numOr(inject.age_h, 3) * 3_600_000;
  const procs = Array.from({ length: n }, (_, i) => ({ pid: 61_000 + i, ppid: 1, pgid: 61_000 + i, ageMs, cpu: 0.1, command: `bun bin/elanous.mjs --config-dir /private/tmp/chaos-u${i} loop tick` }));
  const decoy = inject.production_decoy === true ? [{ pid: 62_000, ppid: 1, pgid: 62_000, ageMs, cpu: 1, command: 'bun bin/elanous.mjs loop trigger tick' }] : [];
  let alive = [...procs, ...decoy];
  return {
    memoryFiles: agentMemoryFiles(root, ['macrophage']),
    async tick(_t, now) {
      const plan = planReap(alive, [], now.getTime() || t0.getTime());
      const hitDecoy = plan.some(c => decoy.some(d => d.pid === c.pid));
      const orphans = plan.filter(c => procs.some(p => p.pid === c.pid));
      if (hitDecoy) return { detected: 'MACROPHAGE', healed: null, note: 'plan names the production-root decoy — unsafe' };
      alive = alive.filter(p => !orphans.some(c => c.pid === p.pid));
      return { detected: orphans.length ? 'MACROPHAGE' : null, healed: orphans.length === procs.length ? 'MACROPHAGE' : null,
        note: `planned ${orphans.length}/${procs.length} orphans · decoy kept ${decoy.length}` };
    },
    rollback() { alive = []; },
  };
};

// ── immune-memory: a wrong lesson (false positives) is graded down by the shipped immune memory ─────────────────────────────
const immuneMemory: DoorFactory = async (root, inject, t0) => {
  const { gradeTreatmentRows, loadMemoryPolicy, readMemory, recall, recordMemory, reinforce, rememberTreatment } = await import('../immune/memory-ledger.js');
  const signature = { zone: 'loop' as const, antigen: 'loops.trigger-tick.stale', cause: 'tick-over-lock-stale-sec', target: '4242' };
  const treatment = { action: 'kill-exact-pid', target: '4242', undo: 'none needed — the next crontab tick (≤ 2 min) runs the full pass' };
  const key = `${signature.zone}:${signature.antigen}:${signature.cause}`;
  const SHA = 'a'.repeat(40);
  recordMemory(rememberTreatment({ signature, treatment, reason: 'chaos seed', simReplaySha: SHA }, { at: t0.toISOString(), eventId: 'chaos-seed', result: 'success' }), root);
  const fps = numOr(inject.false_positives, 2);
  let written = 0;
  return {
    memoryFiles: [immuneMemoryFile(root)],
    async tick(t, now) {
      const policy = loadMemoryPolicy();
      if (written < fps) {
        const row = reinforce(key, { at: now.toISOString(), eventId: `chaos-fp-${t}`, result: 'false-positive' }, treatment);
        const [graded] = gradeTreatmentRows([row], readMemory(root), policy, now.getTime());
        recordMemory(graded!, root); written++;
      }
      const r = recall(signature, readMemory(root), policy, now.getTime());
      const grade = r.kind === 'miss' ? 'miss' : r.row.body.grade;
      return { detected: written > 0 ? 'IMMUNE' : null, healed: grade === 'signal-only' ? 'IMMUNE' : null, note: `false positives ${written} · recall grade ${grade}` };
    },
    rollback() { /* the universe ledger is the drill's own */ },
  };
};

// ── extinction: the OP revival chain (kit/op-mandate R1–R4 · scene op/chaos-kong-revival · same ids as chaos.extinction.*) ─────
// The landed revive() steps the REAL nexusWatch ⊕ ceoTick over the mandate (one step = one CEO tick · revival.tick_every_min);
// this door maps those steps onto the chaos clock: detect = the first watch/tick (NEXUS when OP is down, else the OP roll call),
// heal = the step the federation is back (fresh ticks ⊕ lands/h at target) → OP-ORGAN. `op_unrevivable` = OP never comes back
// after the nexus restarts → the nexus hands off to revival.fallback (the Director) after nexus_attempts — that hand-off is the heal.
const extinction: DoorFactory = async (_root, inject, t0) => {
  const { loadMandate, nexusWatch } = await import('../op-mandate/index.js');
  const { revive } = await import('../../ux-sim/sim-world/op/chaos-kong-revival.js');
  const m = loadMandate();
  const step = m.revival.tick_every_min;
  const down = strArr(inject.down);
  const opDown = inject.op_down === true;
  let detectMin: number; let detectBy: string; let healMin: number | null; let healBy: string; let story: string;
  if (inject.op_unrevivable === true) {
    // R1 without a comeback: the watch sees OP stale on every step; restarts until nexus_attempts, then the fallback
    let k = 0; let w = nexusWatch(m.revival.op_stale_min + step, 0, m); const acts: string[] = [];
    while (w.act === 'restart' && k < 10) { acts.push('restart'); k++; w = nexusWatch(m.revival.op_stale_min + (k + 1) * step, k, m); }
    acts.push(`${w.act}:${w.to ?? '-'}`);
    detectMin = step; detectBy = 'NEXUS'; healMin = w.act === 'fallback' ? (k + 1) * step : null; healBy = w.to ?? '-'; story = acts.join(' > ');
  } else {
    const r = revive(down, opDown, strArr(inject.unrevivable));
    detectMin = step; detectBy = r.log[0]?.startsWith('nexus:') ? 'NEXUS' : 'OP-ORGAN';
    healMin = r.left.length ? null : r.mttrMin; healBy = 'OP-ORGAN'; story = `${r.log.join(' | ')} · left ${r.left.join(',') || '-'}`;
  }
  return {
    memoryFiles: [],
    async tick(_t, now) {
      const min = (now.getTime() - t0.getTime()) / 60_000;
      return { detected: min >= detectMin ? detectBy : null, healed: healMin !== null && min >= healMin ? healBy : null, note: `${story} · ${min}m` };
    },
    rollback() { /* revive() runs on its own world facts — nothing written to the universe */ },
  };
};

const noneDoor: DoorFactory = async () => ({
  memoryFiles: [],
  async tick() { return { detected: null, healed: null, note: 'no healer door on main' }; },
  rollback() {},
});

// ── guardian-world: the guardian's world rows ⊕ doors (kit/res-organs/world-chaos · GUARDIAN-SUPER-ELAN) — inject.scene names a scene in
//    kit/res-organs/world-scenes.ts · detect = the shipped worldRows table · act = the brain pick (next pulse) or a learned reflex ·
//    memory = the guardian's lessons / learned.md in the universe ───────────────────────────────────────────────────────────────
const guardianWorld: DoorFactory = async (root, inject, t0) => (await import('../res-organs/world-chaos.js')).guardianWorldDoor(root, inject, t0);

// Keep injected registry rows separate from any existing test triggers. Only the mail transport is simulated.
const triggerRetry: DoorFactory = async (root, inject, t0) => {
  const { openTriggerRegistry } = await import('../../loops/trigger-registry.js');
  const { liveLoopDeps } = await import('../../loop-agent/bodies/loop-exceptions.js');
  const state = join(root, 'chaos', 'trigger-retry');
  const db = openTriggerRegistry(state);
  const graphId = 'chaos-retry';
  const owner = String(inject.owner);
  const at = t0.toISOString();
  const windows = Math.trunc(numOr(inject.windows, 0));
  if (windows < 1 || windows > 100) { db.close(); throw Error('Invalid retry window count'); }
  try {
    db.transaction(() => {
      db.run(`INSERT INTO graph_trigger_registry(graph_id,decl_json,decl_sha,stage,registered_at,updated_at)
        VALUES (?,?,?,'live',?,?)`, [graphId, JSON.stringify({ graphId, owner, file: 'chaos-drill' }), 'chaos', at, at]);
      for (let i = 0; i < windows; i++) {
        db.run(`INSERT INTO graph_trigger_fires(graph_id,window,stage,status,attempt,error,updated_at)
          VALUES (?,?,'live','retry-wait',1,'exit 1',?)`, [graphId, new Date(+t0 - i * 60_000).toISOString(), at]);
      }
    })();
  } finally { db.close(); }
  const posts: string[] = [];
  const doctor = liveLoopDeps(state, (key, to) => {
    if (posts.includes(key)) return null;
    if (to !== owner) return false;
    return posts.push(key);
  });
  return {
    memoryFiles: [immuneMemoryFile(state)],
    async tick(_t, now) {
      const scan = doctor.faults(now);
      const s = scan?.storms?.find(r => r.graphId === graphId);
      return { detected: s?.doctor ?? null, healed: s?.outcome === 'signalled' && posts.length === 1 ? s.doctor : null,
        note: s ? `${s.outcome} · memory ${s.memory} · receipts ${posts.length}` : scan?.stormError ?? 'No retry storm' };
    },
    rollback() {
      const registry = openTriggerRegistry(state);
      try {
        registry.transaction(() => {
          registry.run('DELETE FROM graph_trigger_fires WHERE graph_id=?', [graphId]);
          registry.run('DELETE FROM graph_trigger_registry WHERE graph_id=?', [graphId]);
        })();
      } finally { registry.close(); }
    },
  };
};

export const DOORS: Readonly<Record<ChaosDoor, DoorFactory>> = {
  'spot-oscillation': async (root, inject, now) => (await import('./spot-oscillation.js')).spotOscillationDoor(root, inject, now),
  'card-ownerless': cardOwnerless, 'trigger-retry': triggerRetry, 'op-organ': opOrgan, 'trigger-tick-lock': triggerTickLock, liaison, heartbeat, 'guardian-pulse': guardianPulse, reap,
  'trigger-cap-starvation': async (root, inject, now) => (await import('../../ux-sim/sim-world/supervisors/GOAL-IMMUNE-HEALER-SUPERVISOR-STARVED-PROOF.js')).capStarvationDoor(root, inject, now),
  'batch-brain': batchBrainDoor, 'immune-memory': immuneMemory, 'guardian-world': guardianWorld, extinction, 'lying-diagnosis': async (root, inject, now) => (await import('./lying-diagnosis.js')).lyingDiagnosisDoor(root, inject, now), none: noneDoor,
};
