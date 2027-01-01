// kit/compute-grant — one line per provider, and runs that belong to the relay instead of a connection.
// A whole class may press «photo → 3D» in the same minute while the provider takes only a few at once. A person waits here before the
// run's own clock starts, may close the app, and finds the result later. 🔗 내부 문서 `COMPUTE-GRANT` §9
import type { Database } from 'bun:sqlite';
import type { GrantStore } from './store.js';

export interface LinePolicy { pollMs: number; answerWithinMs: number; keepMs: number; measureLast: number; lanes: Record<string, { atOnce: number; usualSeconds: number; workerStartSeconds?: number }> }

export function parseLinePolicy(raw: unknown): LinePolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const whole = (v: unknown, name: string): number => {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new Error(`compute-grant policy: invalid line.${name}`);
    return v;
  };
  return {
    pollMs: whole(r.poll_ms, 'poll_ms'), answerWithinMs: whole(r.answer_within_ms, 'answer_within_ms'), keepMs: whole(r.keep_ms, 'keep_ms'), measureLast: whole(r.measure_last, 'measure_last'),
    lanes: Object.fromEntries(Object.entries((r.lanes ?? {}) as Record<string, any>).map(([id, lane]) =>
      [id, { atOnce: whole(lane?.at_once, `${id}.at_once`), usualSeconds: whole(lane?.usual_seconds, `${id}.usual_seconds`),
        ...(lane?.worker_start_seconds === undefined ? {} : { workerStartSeconds: whole(lane.worker_start_seconds, `${id}.worker_start_seconds`) }) }])),
  };
}

export class RunLine {
  private waiting: Array<{ lane: string; ref: string; go(ok: boolean): void }> = [];
  private running = new Map<string, { lane: string; since: number; working?: true }>();
  /** the most runs a provider was seen making at once, for a provider that says so */
  private width = new Map<string, number>();
  private took = new Map<string, number[]>();
  constructor(private policy: () => LinePolicy | undefined, private now: () => number) {}

  /** Resolves true when it is this run's turn, false when its caller left first. A provider without a lane never waits. */
  turn(lane: string, ref: string, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const leave = () => { this.waiting = this.waiting.filter((w) => w.ref !== ref); resolve(false); };
      signal?.addEventListener('abort', leave, { once: true });
      this.waiting.push({ lane, ref, go: (ok) => { signal?.removeEventListener('abort', leave); resolve(ok); } });
      this.move();
    });
  }

  /** The provider really began (it may hold a run back when it has fewer workers than our line lets through). */
  working(ref: string): void {
    const run = this.running.get(ref);
    if (!run || run.working) return;
    this.running.set(ref, { lane: run.lane, since: this.now(), working: true });
  }

  done(ref: string, ok: boolean): void {
    const run = this.running.get(ref);
    if (!run) return;
    this.running.delete(ref);
    if (ok) this.took.set(run.lane, [...(this.took.get(run.lane) ?? []), (this.now() - run.since) / 1000].slice(-(this.policy()?.measureLast ?? 1)));
    if (![...this.running.values()].some((r) => r.lane === run.lane)) this.width.delete(run.lane); // the next crowd is measured anew
    this.move();
  }

  private move(): void {
    this.waiting = this.waiting.filter((w) => {
      const lane = this.policy()?.lanes[w.lane];
      if (lane && [...this.running.values()].filter((r) => r.lane === w.lane).length >= lane.atOnce) return true;
      this.running.set(w.ref, { lane: w.lane, since: this.now() });
      w.go(true);
      return false;
    });
  }

  /** The middle of the last measured runs; the policy's number until there is one. */
  private usual(lane: string): number {
    const seen = [...(this.took.get(lane) ?? [])].sort((a, b) => a - b);
    return seen[Math.floor(seen.length / 2)] ?? this.policy()?.lanes[lane]?.usualSeconds ?? 0;
  }

  /** How many stand in front, and about how long until this run is finished. */
  place(ref: string): { ahead: number; seconds: number } | null {
    const mine = this.waiting.find((w) => w.ref === ref);
    const run = this.running.get(ref);
    const lane = mine?.lane ?? run?.lane;
    if (!lane) return null;
    const usual = this.usual(lane);
    const left = (since: number) => Math.max(0, usual - (this.now() - since) / 1000);
    const now = [...this.running].filter(([, r]) => r.lane === lane);
    // held back by the provider for longer than a worker needs to start: it has fewer workers than we thought, so these still wait
    const slow = (this.policy()?.lanes[lane]?.workerStartSeconds ?? Infinity) * 1000;
    // two looks after its start: by then the run it followed is no longer counted beside it
    const settled = now.filter(([, r]) => r.working && this.now() - r.since > 2 * (this.policy()?.pollMs ?? 0)).length;
    const width = Math.max(this.width.get(lane) ?? 0, settled);
    if (width) this.width.set(lane, width);
    const held = width && now.some(([, r]) => !r.working && this.now() - r.since > slow) ? now.filter(([, r]) => !r.working).map(([id]) => id) : [];
    if (!mine && !held.includes(ref)) return { ahead: 0, seconds: Math.ceil(left(run!.since)) };
    const free = now.filter(([id]) => !held.includes(id)).map(([, r]) => left(r.since));
    while (held.length && free.length < width) free.push(0);
    free.sort((a, b) => a - b);
    const ahead = [...held, ...this.waiting.filter((w) => w.lane === lane).map((w) => w.ref)].indexOf(ref);
    for (let i = 0; i < ahead; i++) { free.push((free.shift() ?? 0) + usual); free.sort((a, b) => a - b); }
    return { ahead, seconds: Math.ceil((free[0] ?? 0) + usual) };
  }
}

export interface KeptRun {
  job_ref: string; grant_id: string; seat_id: string; job: string; input_hash: string;
  state: 'waiting' | 'making' | 'done' | 'again'; task: string | null; answer: string | null; status: number | null; taken: number; created_ms: number;
}

/** What became of each seat's runs, on disk: a restarted app (or relay) finds them. */
export class KeptRuns {
  constructor(private db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS compute_grant_runs(job_ref TEXT PRIMARY KEY, grant_id TEXT NOT NULL, seat_id TEXT NOT NULL, job TEXT NOT NULL,
      input_hash TEXT NOT NULL, state TEXT NOT NULL, task TEXT, answer TEXT, status INTEGER, taken INTEGER NOT NULL DEFAULT 0, created_ms INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS compute_grant_runs_seat ON compute_grant_runs(seat_id, job, created_ms)`);
  }
  open(run: Pick<KeptRun, 'job_ref' | 'grant_id' | 'seat_id' | 'job' | 'input_hash' | 'created_ms'>, keepMs: number): void {
    this.db.query('DELETE FROM compute_grant_runs WHERE created_ms < ?').run(run.created_ms - keepMs);
    this.db.query("UPDATE compute_grant_runs SET taken=1 WHERE seat_id=? AND job=? AND state IN ('done','again')").run(run.seat_id, run.job);
    this.db.query("INSERT INTO compute_grant_runs(job_ref,grant_id,seat_id,job,input_hash,state,created_ms) VALUES (?,?,?,?,?,'waiting',?)")
      .run(run.job_ref, run.grant_id, run.seat_id, run.job, run.input_hash, run.created_ms);
  }
  making(ref: string, task?: string): void {
    this.db.query("UPDATE compute_grant_runs SET state='making', task=COALESCE(?,task) WHERE job_ref=?").run(task ?? null, ref);
  }
  done(ref: string, status: number, answer: string): void {
    this.db.query("UPDATE compute_grant_runs SET state='done', status=?, answer=? WHERE job_ref=?").run(status, answer, ref);
  }
  again(ref: string): void { this.db.query("UPDATE compute_grant_runs SET state='again' WHERE job_ref=?").run(ref); }
  take(seatId: string, ref: string): void { this.db.query("UPDATE compute_grant_runs SET taken=1 WHERE seat_id=? AND job_ref=? AND state='done'").run(seatId, ref); }
  latest(seatId: string, job: string): KeptRun | null {
    return this.db.query<KeptRun, [string, string]>('SELECT * FROM compute_grant_runs WHERE seat_id=? AND job=? AND taken=0 ORDER BY created_ms DESC, rowid DESC LIMIT 1').get(seatId, job);
  }
  unfinished(): KeptRun[] { return this.db.query<KeptRun, []>("SELECT * FROM compute_grant_runs WHERE state IN ('waiting','making') ORDER BY created_ms").all(); }
}

/** At start: what the last relay left open. A run that only waited costs nothing and is asked again by its app; one the provider had
 *  already taken is settled under its task id, so the seat fetches that paid model through «recover» for free. */
export function settleUnfinishedRuns(store: GrantStore, priceMicros: (job: string) => number): number {
  const runs = new KeptRuns(store.db);
  const left = runs.unfinished();
  for (const run of left) {
    if (run.state === 'waiting') { store.settle(run.grant_id, run.job_ref, 0, 0); runs.again(run.job_ref); }
    else if (run.task) {
      store.settle(run.grant_id, run.job_ref, priceMicros(run.job), 0, run.task);
      runs.done(run.job_ref, 502, JSON.stringify({ error: { code: 'run-failed', message: 'The relay restarted.' }, request_id: run.task }));
    } else runs.done(run.job_ref, 502, JSON.stringify({ error: { code: 'run-failed', message: 'The relay restarted.' } })); // its hold is closed by the sweep
  }
  return left.length;
}
