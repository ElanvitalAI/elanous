import { validOfficeStep } from './office-member.js';
import { workerPolicy } from './worker-local.js';
import { isolatedLimit, risks, type Risk } from './spot-risk.js';
import { randomBytes } from 'node:crypto';
import { sha256 } from './policy.js';
import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { verifyPullReceiptUpload } from '../gate-desk/pull.js';

export function pullPolicy({ heartbeat: beat, misses }: { heartbeat: number; misses: number }) {
  const raw = parse(readFileSync(new URL('../../../graphs/policies/spot-pull.yaml', import.meta.url), 'utf8'));
  const read = (key: string, max: number) => {
    if (!Number.isSafeInteger(raw[key])) throw Error('Invalid spot pull policy: ' + key);
    return Math.max(1, Math.min(raw[key], max));
  };
  return { beat, tail: read('step_tail_chars', 1 << 20), ttl: beat * misses, wait: read('long_poll_seconds', 55) * 1000,
    poll: Math.max(100, read('poll_ms', 5000)), limit: read('max_polls', 256), bytes: read('max_body_bytes', 16 << 20) };
}

const kinds = ['pregate', 'fleet-goal', 'land-repair', 'review', 'test-shard', 'mission', 'judge', 'rail-canary', 'heal-recipe', 'browser', 'office-check'] as const;
export type SpotKind = typeof kinds[number];
export interface SpotJob {
  /** the spot already holds this commit's history; the bundle starts after it */
  base?: string; capsule?: 'subagent'; requirements?: string[]; risk?: Risk; id: string; kind: SpotKind; host: string; target?: string; ref: string; head: string; steps: unknown[];
  budget: number; deadline: number; bundle_url: string; sha256: string;
  policyHash: string; version: string;
}
export interface Owner { browserReady?: boolean; capabilities?: string[]; pool?: string; seat: string; host: string; roles: readonly string[]; subagentSlots?: number; draining?: boolean }
type Row = { envelope: string; seat: string | null; lease: string; expires: number; checkpoint: string | null;
  result: string | null; event: string | null; deadline: number; heartbeat: string | null };
const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const decode = (s: string | null) => s ? JSON.parse(s) : null;

// HQ operations are local to the relay VM (grant spot over its admin connection). No public enqueue or result read.
export function spotJobs(db: Database, policy: ReturnType<typeof pullPolicy>, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS spot_jobs (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, host TEXT NOT NULL, deadline INTEGER NOT NULL,
    envelope TEXT NOT NULL, seat TEXT, lease TEXT, expires INTEGER DEFAULT 0,
    checkpoint TEXT, result TEXT, event TEXT, heartbeat TEXT)`);
  // A disposable cell must never see a second customer's bundle, even after a lease moves.
  db.exec(`CREATE TABLE IF NOT EXISTS isolated_claims (seat TEXT PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS claim_isolated AFTER UPDATE OF lease ON spot_jobs
    WHEN json_type(NEW.envelope,'$.risk') IS NOT NULL
    BEGIN INSERT INTO isolated_claims VALUES(NEW.seat); END`);
  const row = (id: string) => db.query<Row, [string]>('SELECT * FROM spot_jobs WHERE id=?').get(id);
  function enqueue(job: SpotJob) {
    if (job.capsule !== undefined && (job.capsule !== 'subagent' || job.kind !== 'fleet-goal' || job.risk)) throw Error('Invalid subagent capsule');
    if (job.risk !== undefined && !risks.includes(job.risk)) throw Error('Unknown spot risk');
    if (!/^[\w.-]+$/.test(job.id) || !kinds.includes(job.kind) || !job.host || !job.ref || !job.version ||
        !/^[a-f0-9]{40}$/.test(job.head) || !digest(job.policyHash) || !digest(job.sha256) ||
        (!job.bundle_url.startsWith('https://') && !(job.bundle_url === '' && ['review', 'heal-recipe', 'browser', 'office-check'].includes(job.kind))) || !Array.isArray(job.steps) || !job.steps.length ||
        !Number.isSafeInteger(job.budget) || job.budget <= 0 || !Number.isSafeInteger(job.deadline) || job.deadline <= now())
      throw Error('Invalid spot envelope');
    if (job.kind === 'office-check' && (job.risk || (job.target !== undefined && job.target !== job.host) || job.steps.length !== 1 || !validOfficeStep(job.steps[0]))) throw Error('Invalid office check');
    const p = workerPolicy();
    if (job.requirements !== undefined && !Array.isArray(job.requirements)) throw Error('Invalid requirements');
    const requirements = [...new Set([...(job.requirements ?? (job.kind === 'review' && !job.bundle_url ? ['review-relay'] : ['browser', 'office-check'].includes(job.kind) ? [] : p.default_requirements)),
      ...(p.required_capabilities[job.kind] ?? [])])];
    if (!requirements.length || requirements.length > p.max_capabilities || !requirements.every(c => typeof c === 'string' && c.length <= p.capability_chars && /^[\w:-]+$/.test(c))) throw Error('Invalid requirements');
    const json = JSON.stringify({ ...job, requirements });
    db.run('INSERT OR IGNORE INTO spot_jobs(id,kind,host,deadline,envelope) VALUES(?,?,?,?,?)',
      [job.id, job.kind, job.target ?? job.host, job.deadline, json]);
    if (row(job.id)?.envelope !== json) throw Error('Spot job conflict');
    return { id: job.id };
  }
  function lease(owner: Owner, requested: string[], reviewBackend?: string) {
    // Only the enrolled Windows device can take its own desktop actions. Never replay on lease loss.
    const officeReady = owner.pool === 'owned' && owner.host === owner.seat && owner.capabilities?.includes('os:windows') &&
      requested.includes('office-check') && !!db.query<{ instance: string }, [string, number, number]>(`SELECT instance FROM expected_cells
        WHERE instance=? AND expires>? AND heartbeat>? AND notice IS NULL
        AND json_extract(launch,'$.kind')='device-ed25519' AND json_extract(launch,'$.pool')='owned'`).get(owner.seat, now(), now() - policy.ttl);
    const allowed = kinds.filter(k => (k === 'office-check' ? officeReady : owner.roles.includes(k)) && requested.includes(k) &&
      (k !== 'browser' || (owner.browserReady && owner.pool === 'owned' && owner.host === owner.seat)));
    if (!allowed.length || owner.draining) return null;
    const at = now();
    const isolated = owner.pool === 'high-risk';
    const r = db.query<Row, (number|string)[]>(`UPDATE spot_jobs SET seat=?,lease=?,expires=min(deadline,?),event=NULL
      WHERE id=(SELECT id FROM spot_jobs WHERE result IS NULL AND deadline>? AND expires<=?
      AND (kind NOT IN ('browser','office-check') OR (lease IS NULL AND host=?))
      AND (coalesce(json_extract(envelope,'$.capsule'),'') != 'subagent' OR ? > 0)
      AND kind IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM json_each(coalesce(json_extract(envelope,'$.requirements'),'["posix"]')) r
        WHERE r.value NOT IN (SELECT value FROM json_each(?)))
      AND (? = '' OR (kind='fleet-goal' AND json_extract(envelope,'$.capsule')='subagent') OR (kind='review' AND json_type(envelope,'$.risk') IS NULL
        AND json_extract(envelope,'$.bundle_url')='' AND json_extract(envelope,'$.steps[0].backend')=?))
      AND (json_type(envelope,'$.risk') IS NOT NULL) = ?
      AND (((host=? OR ?) AND (lease IS NULL OR kind='heal-recipe')) OR (kind!='heal-recipe' AND lease IS NOT NULL AND seat IS NOT ?))
      AND NOT EXISTS (SELECT 1 FROM isolated_claims WHERE seat=?)
      AND (? = 0 OR (SELECT count(*) FROM spot_jobs WHERE result IS NULL AND expires>?
        AND json_type(envelope,'$.risk') IS NOT NULL) < ?)
      ORDER BY rowid LIMIT 1) RETURNING *`).get(owner.seat, crypto.randomUUID(), at + policy.ttl,
        at, at, owner.host, owner.subagentSlots ?? 0, JSON.stringify(allowed), JSON.stringify(owner.capabilities ?? workerPolicy().legacy_capabilities), reviewBackend ?? '', reviewBackend ?? '', +isolated, owner.host, +isolated, owner.seat,
        owner.seat, +isolated, at, isolated ? isolatedLimit(at) : 0);
    if (!r) return null;
    const job = decode(r.envelope);
    const brainToken = ['fleet-goal', 'land-repair', 'review', 'mission', 'rail-canary'].includes(job.kind) ? 'ebt_' + randomBytes(32).toString('hex') : undefined;
    if (brainToken) db.run(`INSERT OR REPLACE INTO spot_brain_children
      SELECT ?, ?, ?, token_sha256 FROM expected_cells WHERE instance=? AND expires>?`,
      [job.id, r.lease, sha256(brainToken), owner.seat, at]);
    return { ...job, brainToken, lease: r.lease, checkpoint: decode(r.checkpoint), heartbeatMs: policy.beat };
  }
  function owned(owner: Owner, id: string, lease: string) {
    const r = row(id);
    return r && r.seat === owner.seat && r.lease === lease && r.expires > now() && !r.result ? r : null;
  }
  function submit(owner: Owner, action: string, body: Record<string, unknown>) {
    const { id, lease, receipt, artifact } = body;
    if (typeof id !== 'string' || typeof lease !== 'string') return false;
    const r = owned(owner, id, lease);
    if (!r) return false;
    const job: SpotJob = decode(r.envelope);
    const args = [id, owner.seat, lease, now()];
    const update = (set: string, ...values: (string|number)[]) => db.run(`UPDATE spot_jobs SET ${set}
      WHERE id=? AND seat=? AND lease=? AND expires>? AND result IS NULL AND deadline>?`, [...values, ...args, now()]).changes === 1;
    if (action === 'heartbeat') return update('expires=min(deadline,?),heartbeat=?', now() + policy.ttl, JSON.stringify(body.status ?? null));
    if (artifact && !digest((artifact as { sha256?: unknown }).sha256)) return false;
    const record = JSON.stringify({ seat: owner.seat, lease, id, receipt, artifact });
    if (action === 'checkpoint') return body.park === true
      ? update('checkpoint=?,expires=0', record)
      : update('checkpoint=?', record);
    if (action !== 'result') return false;
    if (job.kind === 'pregate') {
      const verified = verifyPullReceiptUpload(receipt);
      const target = job.steps[0] as { jobKey: string; attempt: number };
      if (!verified.ok || verified.upload.jobKey !== target.jobKey || verified.upload.attempt !== target.attempt) return false;
      if (verified.upload.id !== id || verified.upload.head !== job.head || verified.upload.host !== job.host) return false;
    } else if (['fleet-goal', 'land-repair', 'mission', 'rail-canary'].includes(job.kind)) {
      const output = receipt as { id: string; head: string; answer?: unknown };
      const answerOnly = job.kind === 'land-repair' && !artifact && output?.id === (job.steps[0] as { id: string }).id && output.head === job.head && typeof output.answer === 'string' && output.answer.length <= 16000 && output.answer.includes('PROOF_ONLY_ANSWER:');
      if (!answerOnly && (!artifact || (job.kind !== 'fleet-goal' && job.kind !== 'land-repair' &&
        (output?.id !== (job.steps[0] as { id: string }).id || !/^[a-f0-9]{40}$/.test(output?.head))))) return false;
    } else {
      const r = receipt as { id: string; head: string; steps: { rc: number; stdout: string; stderr: string }[] };
      if (r?.id !== job.id || r.head !== job.head || !Array.isArray(r.steps) || !r.steps.length || r.steps.length > job.steps.length) return false;
      if (!r.steps.every((s, i) => Number.isInteger(s?.rc) && typeof s.stdout === 'string' &&
        typeof s.stderr === 'string' && (s.rc === 0 ? i + 1 < r.steps.length || r.steps.length === job.steps.length : i + 1 === r.steps.length))) return false;
    }
    return update('result=?', record);
  }
  function admin(op: string, input: { id: string; event?: string } | SpotJob) {
    if (op === 'enqueue' && 'steps' in input) return enqueue(input);
    if (op === 'demand') return db.query<{ workers: number }, [number]>(`SELECT count(*) AS workers
      FROM spot_jobs WHERE result IS NULL AND deadline>? AND json_type(envelope,'$.risk') IS NOT NULL`).get(now());
    const r = row(input.id);
    if (!r) throw Error('Unknown spot job');
    if (op === 'result') return { job: decode(r.envelope), result: decode(r.result), expired: r.deadline <= now(),
      heartbeat: decode(r.heartbeat), checkpoint: decode(r.checkpoint) };
    if (op !== 'event' || !('event' in input) || !input.event) throw Error('Expected enqueue, result or event');
    const terminal = input.event === 'cancel' || input.event === 'revoke';
    db.run('UPDATE spot_jobs SET event=?, deadline=min(deadline,?) WHERE id=? AND result IS NULL',
      [JSON.stringify(input.event), terminal ? now() : r.deadline, input.id]);
    return { id: input.id };
  }
  return { lease, owned, submit, admin, policy };
}

export function spotRoutes(jobs: ReturnType<typeof spotJobs>, authenticate: (req: Request) => Owner | null,
  read: (req: Request, limit: number) => Promise<Record<string, unknown> | null>) {
  let waiting = 0;
  const { policy } = jobs;
  const reply = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
  return async (req: Request, action: string) => {
    if (!authenticate(req)) return reply(null, 401);
    if (req.method === 'POST' && ['result', 'checkpoint', 'heartbeat'].includes(action)) {
      const body = await read(req, policy.bytes);
      const owner = authenticate(req);
      if (!body || !owner) return reply(null, 400);
      return jobs.submit(owner, action, body) ? reply({ ok: true }) : reply(null, 409);
    }
    if (req.method !== 'GET' || !['lease', 'events'].includes(action)) return reply(null, 405);
    if (waiting >= policy.limit) return reply(null, 429);
    const query = new URL(req.url).searchParams;
    const end = performance.now() + policy.wait;
    waiting++;
    try {
      do {
        const owner = authenticate(req);
        if (!owner || req.signal.aborted) return reply(null, 401);
        if (action === 'lease') {
          const job = jobs.lease(owner, query.get('roles')?.split(',') ?? [...owner.roles, 'office-check'], query.get('reviewBackend') ?? undefined);
          if (job) return reply(job);
        } else {
          const r = jobs.owned(owner, query.get('id') ?? '', query.get('lease') ?? '');
          if (!r) return reply(null, 409);
          if (r.event) return reply(decode(r.event));
        }
        await Bun.sleep(Math.min(policy.poll, Math.max(0, end - performance.now())));
      } while (performance.now() < end);
      return reply(null);
    } finally { waiting--; }
  };
}
