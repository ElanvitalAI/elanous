// TRAIN-MANAGER v4 (LOOP-AGENT-V4-FANOUT · 내부 문서 `GATE-INTAKE` §10 2c · CEO 12-02 «열차 매니저 v4»): the land graph's
// port to the GATE-DESK. The land tick reserves a land (ledger `landing` row) and submits ONE land-run job; the desk launches the
// detached runner (`eln job run` → `eln land graph land-one`), and the tick's next wake collects the result and settles it.
//
// S: the land tick ran every reserved land inside itself (op-direct-land-v2.sh ≈ 5–20 min each, in parallel) and held the tick lock
//    the whole time — 12-02 ticks of 30–46 min, past the land-graph recipe's run_timeout 1800 s, read by the rail canary as a stall.
// C: the main tick must decide and hand out only (v4 contract); the land itself is a heavy run with a receipt.
// A: land-run jobs (graphs/policies/job-kinds.yaml · room: requester — the tick counts its open jobs against the guardian's land
//    slot cap, so the desk launches at once) · launchKey = pr · head · n (the nth landing row) · retry → the same reservation is
//    never two runs, a crashed tick re-submitting the same reservation gets the same job back.
//
// 세 얼굴: 관측 = <stateRoot>/gate-desk/jobs/land-run-*.json · `eln job status --by land-graph` · last-tick.json `desk` · `budget` /
//   판단 근거 = the land command's rc ⊕ text (receipt.json) classified by classifyLandExit — the same classes as before /
//   수복과 인계 = lost · failed → the PR state decides (merged = landed · else a transient land-error, re-decided next tick).
import { readFileSync } from 'node:fs';
import { collect, GATE_DESK_ACTOR, launchKey, submit, TERMINAL, type DeskStore, type Job, type JobKinds } from '../kit/gate-desk/index.js';
import type { LandDesk, LandDeskJob } from './land-graph.js';
import type { RegateState } from '../kit/receipt-carry/index.js';
import { REHOME_BY, REHOME_KIND, type ReceiptRehome, type RehomeJob, type Stranded } from './receipt-rehome.js';

export const LAND_RUN_KIND = 'land-run';
export const LAND_DESK_BY = 'land-graph';

const params = (j: Job) => j.params as Readonly<Record<string, string | undefined>>;
function toLandJob(j: Job, read: (path: string) => string | null): LandDeskJob {
  const p = params(j);
  let text = '';
  if (j.result?.receiptPath) {
    const raw = read(j.result.receiptPath);
    if (raw) { try { const r = JSON.parse(raw) as { text?: unknown }; text = typeof r.text === 'string' ? r.text : ''; } catch { text = ''; } }
  }
  if (!text) text = j.result?.outTail ?? '';
  // a done job carries the land command's rc · failed / lost / cancelled never finished it (rc null → the PR state decides)
  const rc = j.status === 'done' && typeof j.result?.rc === 'number' ? j.result.rc : null;
  return { key: j.key, pr: Number(p.pr), head: p.head ?? '', status: j.status, rc, text, ...(j.result?.why ? { why: j.result.why } : {}),
    decWhy: p.why ?? '', ctx: p.ctx ?? '', retry: p.retry === '1' };
}

/** TRAIN-DESK-NO-FALLBACK: how the port tells «the desk is down» — its dispatch pass stopped firing (the trigger) while land-run
 *  jobs wait queued past `staleMin` (agent.yaml desk_stale_min). lastDispatchMs = when the desk's last pass ran (null = never). */
export interface LandDeskHealth { readonly staleMin: number; readonly lastDispatchMs: () => number | null }

/** The desk port over a store (live: the file ledger · sims: the same ledger in a scratch dir with a fake clock). */
export function landDesk(store: DeskStore, kinds: JobKinds, nowMs: () => number = Date.now, read: (path: string) => string | null = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } }, health?: LandDeskHealth): LandDesk {
  return {
    ...(health ? { health() {
      const now = nowMs(); const stale = health.staleMin * 60_000; // not-policy: minutes → ms
      const waiting = store.open().filter((j) => j.kind === LAND_RUN_KIND && j.by === LAND_DESK_BY && j.status === 'queued' && now - Date.parse(j.queuedAt) >= stale);
      if (!waiting.length) return null;
      const last = health.lastDispatchMs();
      if (last !== null && now - last < stale) return null; // the desk runs (it may be holding them · RECOVERY) — not down
      return `gate desk dispatch stopped (last pass ${last === null ? 'never' : `${Math.round((now - last) / 60_000)} min ago`}) · ${waiting.length} land-run queued ≥ ${health.staleMin} min`;
    } } : {}),
    submit(s) {
      const r = submit(store, kinds, { kind: LAND_RUN_KIND, by: LAND_DESK_BY, params: {
        pr: String(s.pr.number), head: s.pr.head, n: String(s.n), retry: s.retry ? '1' : '0',
        why: s.why.slice(0, 400), ctx: s.ctx, tsc: String(s.tscAttempt), ratchet: String(s.ratchetAttempt),
        ...(s.lane ? { lane: s.lane } : {}), ...(s.p0 ? { p0: '1' } : {}),
      } }, nowMs());
      return { key: r.job.key, reused: r.reused, terminal: TERMINAL.has(r.job.status) };
    },
    open() {
      return store.open().filter((j) => j.kind === LAND_RUN_KIND && j.by === LAND_DESK_BY && !TERMINAL.has(j.status))
        .map((j) => ({ key: j.key, pr: Number(params(j).pr), head: params(j).head ?? '' }));
    },
    collect() {
      return collect(store, LAND_DESK_BY).filter((j) => j.kind === LAND_RUN_KIND).map((j) => toLandJob(j, read));
    },
  };
}

/** The desk could not even be opened (kinds file unreadable · store IO): every submit is refused with the reason, so the tick keeps
 *  its reservations and raises the outage — it never lands inside itself (TRAIN-DESK-NO-FALLBACK). */
export function downDesk(why: string): LandDesk {
  const msg = `gate desk unavailable: ${why.slice(0, 160)}`;
  return { submit() { throw new Error(msg); }, open() { return []; }, collect() { return []; }, health() { return msg; } };
}

/** LAND-REFUSAL-PATTERN: the desk `collected` slot that remembers every re-gated identity (PR ⊕ head) · how many are kept. */
export const REHOME_IDENTITY_BY = 'land-graph-rehome-identity';
/** RECEIPT-SOURCE-REGATE: the desk regate token of the one security re-gate per head. */
export const REHOME_SECURITY_TOKEN = 'security';
/** HOST-GONE-REGATE (LAND-REPAIR-43155): the desk regate token of the stranded re-gate — a same-head job that already finished
 *  (the judge butler's done rc 0 on a host the ledger now rules out) is re-run once on a live pregate host. */
export const REHOME_HOSTGONE_TOKEN = 'host-gone';
const REHOME_NO_JOB_TOKEN = 'no-job';
const REHOME_IDENTITY_KEEP = 2000; // not-policy: a memory bound (open PRs × heads) — the identity rule itself has no number
/** LAND-RECEIPT-REHOME: the re-gate port over the same desk (kind pregate-light · by land-graph-rehome · launchKey pr ⊕ head — the
 *  judge butler's pregate-light for the same head is the same job). `stranded` is the caller's ledger read (land-graph-cli). */
/** TRAIN-REGATE-SPENT-CARRY: read-only state of the one re-gate of (PR ⊕ head) for kit/receipt-carry carryAcrossMain — the
 *  desk job's status, or `done` when only the identity mark outlived the gc'd job (its receipt, if GREEN, is the newest). */
export function rehomeState(store: DeskStore, kinds: JobKinds, pr: number, head: string): RegateState {
  const kind = kinds.kinds.get(REHOME_KIND);
  if (!kind) return 'none';
  const live = store.read(launchKey(kind, { pr: String(pr), head }));
  if (live) return !TERMINAL.has(live.status) ? 'open' : live.status === 'done' ? 'done' : 'failed';
  return store.collected(REHOME_IDENTITY_BY)[`${pr}:${head}`] !== undefined ? 'done' : 'none';
}

export function rehomeDesk(store: DeskStore, kinds: JobKinds, perTickMax: number, stranded: (pr: number, head: string) => Stranded, nowMs: () => number = Date.now): ReceiptRehome {
  const kind = kinds.kinds.get(REHOME_KIND);
  if (!kind) throw new Error(`job kind ${REHOME_KIND} is not declared in graphs/policies/job-kinds.yaml`);
  const toJob = (j: Job): RehomeJob => ({ key: j.key, pr: Number(j.params.pr), head: j.params.head ?? '', status: j.status,
    rc: typeof j.result?.rc === 'number' ? j.result.rc : null, ...(j.host ? { host: j.host } : {}), ...(j.result?.why ? { why: j.result.why } : {}) });
  // DESK-CANCEL-WAS-MISTAKEN (12-24 21:56: an open-PR list without #49834 made the desk end its check as «not open»; its re-gate was refused 232 times the
  // next day, on an open PR with the same head). Who asks here has just read the PR and found it open at this head, so the desk's own «it closed» or «its
  // head moved» no longer holds and the check is asked again. Whatever a person or another organ cancelled stays cancelled.
  const mistaken = (job: Job) => job.cancellation?.by === GATE_DESK_ACTOR && /^(?:pr-closed|stale-head): /u.test(job.cancellation.why ?? '');
  const cancelSkip = (job: Job) => job.status === 'cancelled' && job.cancellation?.by !== REHOME_BY && !mistaken(job)
    ? `rehome-skip:cancelled-by-${job.cancellation?.by ?? 'unknown'}` : undefined;
  return {
    perTickMax,
    stranded,
    open(pr, head) {
      const j = store.read(launchKey(kind, { pr: String(pr), head }));
      return j && !TERMINAL.has(j.status) ? toJob(j) : null;
    },
    submit(pr, head, why, o) {
      // LAND-REFUSAL-PATTERN (대표 12-06 09:4x «같은 identity 재게이트 금지»): one re-gate per (PR ⊕ head), ever — the desk gc drops a
      // terminal job after keep_done_min and the next tick used to submit the same head again. The mark outlives the job (desk
      // `collected` map · newest REHOME_IDENTITY_KEEP kept); a new head is a new identity.
      // RECEIPT-SOURCE-REGATE (12-06 · land refusal #1 «Receipt source could not be verified» 110/h): a receipt the security check
      // refuses gets its own ONE re-gate per head (identity `<pr>:<head>:security` · desk token regate=security) — even when the
      // stranded re-gate of the same head already ran (its pre-#42911 receipt carries no source digest and was refused forever).
      const id = o?.ratchet ? `${pr}:${head}:ratchet-missing` : o?.security ? `${pr}:${head}:security` : `${pr}:${head}`;
      const marks = store.collected(REHOME_IDENTITY_BY);
      const live = store.read(launchKey(kind, { pr: String(pr), head }));
      // Legacy desk cancellations carry no actor. The job's by field identifies its submitter.
      const skip = live && cancelSkip(live);
      if (live && skip) return { key: live.key, reused: true, terminal: true, status: live.status, skip };
      // The security re-gate already ran (done · or failed): spent for EVERY path (security or stranded) — never a desk retry of it.
      if (!o?.ratchet && live && TERMINAL.has(live.status) && live.params.regate === REHOME_SECURITY_TOKEN) return { key: live.key, reused: true, terminal: true, status: live.status };
      if ((!live || o?.security || o?.ratchet) && marks[id] !== undefined) return { key: `identity:${id}`, reused: true, terminal: true, status: 'identity-spent' };
      // A head whose security re-gate already ran is re-gated by nothing else either (after the desk gc dropped that job too).
      if (!o?.security && !o?.ratchet && !live && marks[`${pr}:${head}:security`] !== undefined) return { key: `identity:${pr}:${head}:security`, reused: true, terminal: true, status: 'identity-spent' };
      // The token is also a retry trigger for a terminal desk job. Keep
      // the previous retry behavior when supplying a head with a job record.
      const noJob = o?.supply && (!live || live.params.regate === REHOME_NO_JOB_TOKEN);
      const regate = o?.ratchet ? 'ratchet-missing' : o?.security ? REHOME_SECURITY_TOKEN : noJob ? REHOME_NO_JOB_TOKEN : REHOME_HOSTGONE_TOKEN;
      const params: Record<string, string> = { pr: String(pr), head, why: why.slice(0, 400), regate };
      if (o?.train) params.train = 'regate';
      const r = submit(store, kinds, { kind: REHOME_KIND, by: REHOME_BY, params }, nowMs(), cancelSkip);
      const lockedSkip = cancelSkip(r.job);
      if (lockedSkip) return { key: r.job.key, reused: true, terminal: true, status: r.job.status, skip: lockedSkip };
      if (!r.reused) {
        const next = Object.entries({ ...marks, [id]: nowMs() }).sort((x, y) => y[1] - x[1]).slice(0, REHOME_IDENTITY_KEEP);
        store.setCollected(REHOME_IDENTITY_BY, Object.fromEntries(next));
      }
      return { key: r.job.key, reused: r.reused, terminal: TERMINAL.has(r.job.status), status: r.job.status };
    },
    collect() { return collect(store, REHOME_BY).filter((j) => j.kind === REHOME_KIND).map(toJob); },
  };
}
