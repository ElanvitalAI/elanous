// ELAN-CODE-BODY-PLACEMENT (P0 · 대표 12-06 20:3x «권하는 대로» — Booth Studio M2 12-07 발사 전) — a code Elan whose world host has no
// slot (the HQ: load ≫ cores · refuse_local_on_hq) hands its organ to the fleet conductor instead of being refused.
//
// S: an Elan's code organ spawns a child harness on its own host (src/loop-agent/v5/elan-life.ts · batchSlots). On the HQ that is
//    «no organ capacity on world host (cpu: 0 slots)» — the 12-06 dev-mission rehearsal never started. The fleet conductor already
//    places goals on minim5 · spot capsules (host-claim door #43002 · placement purpose ta-launch · the HQ ACP relay brain #42983
//    on preemptible hosts · harvest → PR → pregate queue · #43110 requeue of lost/unclassified batches).
// C: two placement doors would split the fleet; the Elan must reuse the conductor's, not grow its own ssh.
// Q: the smallest seam that lets an Elan organ ride the conductor?
// A: the conductor's own ledger row. `conductorOverflowFleet` is a WorkerFleet whose spawn writes one `verified` goal row (P0 ·
//    route goal · the Elan's goal text · its done-when) under the conductor's lock, and whose collect reads that row back:
//    done → ok with the PR · failed / card / carded → not ok with the conductor's own why. The conductor's next tick places it.
//
// 세 얼굴: 관측 = the goal row in <state>/loop-agents/fleet-conductor/ledger.json (id `elan-<elan>-<unit>`) ⊕ the conductor's events /
//          판단 근거 = the conductor's placement (host-claim · load · preemptible relay brain) — never decided here / 수복과 인계 = a
//          conductor lock held by a live run = the spawn answers busy (the Elan retries at its next tick) · stop marks the row failed.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FleetCollect, FleetOpResult, FleetSpawnRequest, FleetSpawnResult, WorkerFleet, WorkerFleetPolicy } from '../../worker/fleet.js';

export interface ExternalGoal {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly done: string;
  readonly priority: string;
  /** which world the capsule works in (the conductor's `world` column · ops = the main repo) */
  readonly world: string;
  readonly version: string;
}

interface Row {
  id: string; version: string; kind: string; world: string; priority: string; title: string; done: string; route: 'goal'; why: string;
  status: string; attempts: number; at: string; goal: string; brain: 'llm'; triedHosts: string[]; pr?: number | null; cls?: string;
  summary?: string; host?: string; base?: string; seat?: string; correlation?: string; askRunId?: string; askHost?: string;
}

const readJson = <T>(p: string, fb: T): T => { if (!existsSync(p)) return fb; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fb; } };
const writeJson = (p: string, v: unknown): void => { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); };

/** One write under the conductor's lock (graph-nodes.ts takeLock semantics: another run's lock younger than staleMin = busy). */
export function withConductorLock<T>(dir: string, runId: string, now: Date, staleMin: number, fn: (ledger: { goals: Record<string, Row> } & Record<string, unknown>) => T):
  { ok: true; value: T } | { ok: false; busy: string } {
  const lock = join(dir, 'conductor.lock');
  mkdirSync(dir, { recursive: true });
  const held = readJson<{ run?: string; at?: string } | null>(lock, null);
  if (held?.run && held.run !== runId && held.at && (now.getTime() - Date.parse(held.at)) / 60_000 < staleMin) return { ok: false, busy: `conductor run ${held.run} holds the ledger` };
  writeJson(lock, { run: runId, at: now.toISOString() });
  try {
    const path = join(dir, 'ledger.json');
    const l = readJson<{ goals?: Record<string, Row> } & Record<string, unknown>>(path, {});
    const ledger = { ...l, goals: l.goals ?? {} };
    const value = fn(ledger);
    writeJson(path, ledger);
    return { ok: true, value };
  } finally {
    if (readJson<{ run?: string } | null>(lock, null)?.run === runId) rmSync(lock, { force: true });
  }
}

/** Pure: the conductor goal id of one Elan unit (ids are the ledger's keys and its batch goal ids). */
export const elanGoalId = (elan: string, unit: string): string =>
  `ELAN-${elan}-${unit}`.toUpperCase().replace(/[^A-Z0-9-]+/gu, '-').replace(/-+/gu, '-').slice(0, 80);

/** The row's outcome for an Elan collect: running (null) · done with its PR · failed with the conductor's why. */
export function goalOutcome(row: { status: string; pr?: number | null; why?: string; summary?: string; cls?: string; host?: string } | undefined):
  { final: false } | { final: true; ok: boolean; summary: string; outputPr?: string } {
  if (!row) return { final: true, ok: false, summary: 'conductor goal row is gone' };
  if (row.status === 'done') return { final: true, ok: true, summary: `conductor done on ${row.host ?? '?'} · PR #${row.pr ?? '?'} · elan-artifact@1 n/a (code)`, ...(row.pr ? { outputPr: String(row.pr) } : {}) };
  if (row.status === 'failed' || row.status === 'card' || row.status === 'carded')
    return { final: true, ok: false, summary: `conductor ${row.status}${row.cls ? ` (${row.cls})` : ''}: ${(row.why ?? row.summary ?? '').slice(0, 300)}` };
  return { final: false };
}

/** A WorkerFleet over the conductor ledger — only spawn · collect · stop · steer are meaningful (the capsule lives on another host). */
export function conductorOverflowFleet(o: { dir: string; staleMin: number; policy: WorkerFleetPolicy; world: string; version: string; now?: () => Date; runId?: string }): WorkerFleet {
  const now = o.now ?? (() => new Date());
  const runId = o.runId ?? `elan-overflow-${process.pid}`;
  const mine = new Map<string, string>(); // workerId → goal id
  const unsupported = (what: string): FleetOpResult => ({ ok: false, refused: `${what}: the capsule runs on a conductor host` });
  return {
    policy: o.policy,
    async spawn(req: FleetSpawnRequest): Promise<FleetSpawnResult> {
      const elan = String((req.params as Record<string, unknown> | undefined)?.elan ?? req.owner ?? 'elan');
      const text = req.goal ?? '';
      const unit = text.split('\n')[0]!.slice(0, 40);
      const params = req.params as Record<string, unknown> | undefined;
      const askRunId = typeof params?.askRunId === 'string' && params.askRunId ? params.askRunId : undefined;
      const id = askRunId ? elanGoalId('ask', askRunId) : elanGoalId(elan, unit);
      const goal: ExternalGoal = { id, title: text.split('\n')[0]!.slice(0, 160), goal: text, done: 'the PR is open, its pregate is green and the train can take it', priority: 'P0', world: o.world, version: o.version };
      const w = withConductorLock(o.dir, runId, now(), o.staleMin, (l) => {
        const prior = l.goals[id];
        if (prior && !['failed', 'card', 'carded', 'done'].includes(prior.status)) return 'kept';
        l.goals[id] = { id, version: goal.version, kind: 'implement', world: goal.world, priority: goal.priority, title: goal.title, done: goal.done, route: 'goal',
          why: `elan overflow — ${elan}: the world host has no organ slot (ELAN-CODE-BODY-PLACEMENT)`, status: 'verified', attempts: 0, at: now().toISOString(),
          goal: goal.goal, brain: 'llm', triedHosts: [],
          ...(askRunId ? { askRunId } : {}),
          ...(askRunId && typeof params?.askHost === 'string' ? { askHost: params.askHost } : {}),
          ...(typeof params?.base === 'string' ? { base: params.base } : {}),
          ...(typeof params?.seat === 'string' ? { seat: params.seat } : {}),
          ...(typeof params?.correlation === 'string' ? { correlation: params.correlation } : {}) };
        return 'queued';
      });
      if (!w.ok) return { ok: false, refused: `busy: ${w.busy}`, selection: null };
      const workerId = `conductor:${id}`;
      mine.set(workerId, id);
      return { ok: true, workerId, driver: 'conductor', selection: { target: 'conductor', reason: `the world host has no slot — the fleet conductor places ${id} (${w.value})` } };
    },
    observe(workerId) { return mine.has(workerId) ? { workerId, driver: 'conductor', state: 'working', events: [], lastSeq: 0 } : { refused: 'unknown worker' }; },
    async send() { return unsupported('send'); },
    async steer() { return unsupported('steer'); },
    async collect(workerId): Promise<FleetCollect | { readonly refused: string }> {
      const id = mine.get(workerId) ?? workerId.replace(/^conductor:/u, '');
      const row = readJson<{ goals?: Record<string, Row> }>(join(o.dir, 'ledger.json'), {}).goals?.[id];
      const out = goalOutcome(row);
      if (!out.final) return { workerId, state: 'working', final: false, result: null, tail: `conductor ${row?.status ?? '?'}${row?.host ? ` on ${row.host}` : ''}`, cleanup: null };
      return { workerId, state: out.ok ? 'done' : 'failed', final: true, result: { ok: out.ok, summary: out.summary, ...(out.outputPr ? { outputPr: out.outputPr } : {}) }, tail: null, cleanup: null };
    },
    async stop(workerId, reason): Promise<FleetOpResult> {
      const id = mine.get(workerId) ?? workerId.replace(/^conductor:/u, '');
      const w = withConductorLock(o.dir, runId, now(), o.staleMin, (l) => {
        const g = l.goals[id];
        if (g && g.status === 'verified') { g.status = 'failed'; g.why = `stopped by its Elan: ${reason}`.slice(0, 300); return 'stopped'; }
        return g ? `left ${g.status} (already placed — the conductor harvests it)` : 'no row';
      });
      return w.ok ? { ok: true, detail: w.value } : { ok: false, refused: w.busy };
    },
    list() { return [...mine.keys()].map(workerId => ({ workerId, driver: 'conductor', state: 'working' as const })); },
    ledgerErrors: 0,
    kpi() { return { capsulesEnded: 0, worktreesLeft: 0, idleRssBytes: 0, gbHours: 0, gbHoursPerLanding: null, unmeasured: 0 } as ReturnType<WorkerFleet['kpi']>; },
  };
}
