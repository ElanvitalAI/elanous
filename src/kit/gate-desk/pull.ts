// SPOT-PULL-PREGATE-RECEIPT — pull transport (long-poll envelope + verified receipt upload) for #48508 detached pregate runs.
// HQ stages a PregatePullEnvelope under <stateRoot>/gate-desk/pull/envelopes/<id>.json; the worker host long-polls for its
// envelope over the authenticated tailnet relay, executes the detached pregate workload locally using the #48508 lease/receipt
// layout, and uploads the SHA-256-verified receipt back to HQ with zero HQ->worker SSH launch/poll/ack calls.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { elanousStateDir } from '../../instance/cli-bin.js';
import { decodeRemoteRun, type RemoteRunOutcome } from '../../self-implement/gate-remote.js';
import { launchScript, type Pending } from './detached.js';
import { fileDeskStore } from './index.js';
import { deskRoot } from './paths.js';

const RUN_ID_RE = /^[a-f0-9]{32}$/u;
const SHA40_RE = /^[a-f0-9]{7,40}$/iu;
const SHA256_RE = /^[a-f0-9]{64}$/u;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/u;
const JOB_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,160}$/u;

export interface PregatePullPolicy {
  readonly longPollSec: number;
  readonly presenceSec: number;
  readonly launchGraceSec: number;
  readonly keepDays: number;
}

export interface PregatePullEnvelope {
  readonly schema: 1;
  readonly id: string;
  readonly jobKey: string;
  readonly attempt: number;
  readonly host: string;
  readonly pr: number;
  readonly head: string;
  readonly script: string;
  readonly timeoutMs: number;
  readonly keepDays: number;
  readonly issuedAt: string;
  readonly claimedAt?: string;
  readonly leaseUntilMs?: number;
  readonly receiptGraceMs?: number;
  readonly boxGb?: number;
}

export interface PregatePullReceiptUpload {
  readonly id: string;
  readonly jobKey: string;
  readonly attempt: number;
  readonly host: string;
  readonly head: string;
  readonly rc: number;
  readonly ms: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutSha256: string;
  readonly stderrSha256: string;
}

export interface StoredPregatePullReceipt extends PregatePullReceiptUpload {
  readonly uploadedAt: string;
}

export type AcceptPullReceiptResult =
  | { readonly ok: true; readonly already: boolean; readonly collected: true }
  | { readonly ok: false; readonly code: string; readonly status: number; readonly detail?: string };

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const pullRoot = (stateRoot: string): string => join(deskRoot(stateRoot), 'pull');
const hostsDir = (stateRoot: string): string => join(pullRoot(stateRoot), 'hosts');
const envelopesDir = (stateRoot: string): string => join(pullRoot(stateRoot), 'envelopes');
const receiptsDir = (stateRoot: string): string => join(pullRoot(stateRoot), 'receipts');

const envelopeEvents = new EventEmitter();
envelopeEvents.setMaxListeners(0);
const hostTopic = (stateRoot: string, host: string): string => `${resolve(stateRoot)}::${host}`;

function writeAtomic(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}

function readJson<T>(path: string): T | null {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; }
}

function withPullLock<T>(stateRoot: string, name: string, fn: () => T): T {
  const dir = join(pullRoot(stateRoot), '.locks');
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, `${name}.lock`);
  const deadline = Date.now() + 30_000; // not-policy: bound local filesystem lock wait
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if (Date.now() > deadline) throw new Error(`pull lock acquisition timed out: ${name}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try { return fn(); }
  finally { try { rmSync(lock, { recursive: true, force: true }); } catch { /* ignore */ } }
}

export function loadPregatePullPolicy(policyPath = join(import.meta.dir, '../../../graphs/policies/pregate-light.yaml')): PregatePullPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
  const bounded = (k: string, max: number): number => {
    const v = Number(raw?.[k]);
    return Number.isSafeInteger(v) ? Math.max(1, Math.min(max, v)) : 1;
  };
  return {
    longPollSec: bounded('detached_pull_long_poll_seconds', 120),
    presenceSec: bounded('detached_pull_presence_seconds', 600),
    launchGraceSec: bounded('detached_launch_grace_seconds', 600),
    keepDays: bounded('detached_keep_days', 30),
  };
}

export function isValidPullHost(host: string): boolean {
  return HOST_RE.test(host);
}

export function recordPullHostPresence(stateRoot: string, host: string, nowMs: number, ttlMs: number): void {
  if (!isValidPullHost(host)) throw new Error('Invalid pull host');
  const ttl = Math.max(1000, Math.floor(ttlMs)); // not-policy: minimum 1s presence floor
  writeAtomic(join(hostsDir(stateRoot), `${host}.json`), {
    host,
    seenAt: new Date(nowMs).toISOString(),
    expiresAtMs: nowMs + ttl,
  });
}

export function isPullHostActive(stateRoot: string, host: string, nowMs: number): boolean {
  if (!isValidPullHost(host)) return false;
  const row = readJson<{ host?: string; expiresAtMs?: number }>(join(hostsDir(stateRoot), `${host}.json`));
  return Boolean(row && row.host === host && typeof row.expiresAtMs === 'number' && row.expiresAtMs > nowMs);
}

export function stagePullEnvelope(stateRoot: string, envelope: PregatePullEnvelope): void {
  if (!RUN_ID_RE.test(envelope.id)) throw new Error('Invalid remote run id');
  if (!isValidPullHost(envelope.host)) throw new Error('Invalid pull host');
  writeAtomic(join(envelopesDir(stateRoot), `${envelope.id}.json`), envelope);
  envelopeEvents.emit(hostTopic(stateRoot, envelope.host), envelope.id);
}

export function readPullEnvelope(stateRoot: string, id: string): PregatePullEnvelope | null {
  if (!RUN_ID_RE.test(id)) return null;
  return readJson<PregatePullEnvelope>(join(envelopesDir(stateRoot), `${id}.json`));
}

export function removePullEnvelope(stateRoot: string, id: string): void {
  if (!RUN_ID_RE.test(id)) return;
  try { unlinkSync(join(envelopesDir(stateRoot), `${id}.json`)); } catch { /* absent */ }
}

/** Claim the oldest unclaimed pull envelope addressed to `host` (atomic across concurrent polls). */
export function claimPullEnvelope(stateRoot: string, host: string, nowMs: number): PregatePullEnvelope | null {
  if (!isValidPullHost(host)) return null;
  return withPullLock(stateRoot, `claim-${host}`, () => {
    const dir = envelopesDir(stateRoot);
    if (!existsSync(dir)) return null;
    const candidates: PregatePullEnvelope[] = [];
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const env = readJson<PregatePullEnvelope>(join(dir, file));
      if (!env || env.host !== host || env.claimedAt) continue;
      candidates.push(env);
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => Date.parse(a.issuedAt) - Date.parse(b.issuedAt) || a.id.localeCompare(b.id));
    const chosen = candidates[0]!;
    const claimed: PregatePullEnvelope = {
      ...chosen,
      claimedAt: new Date(nowMs).toISOString(),
      leaseUntilMs: nowMs + Math.max(1000, chosen.timeoutMs), // not-policy: minimum 1s lease floor
    };
    writeAtomic(join(dir, `${chosen.id}.json`), claimed);
    return claimed;
  });
}

/** Long-poll HQ's pull envelope store for `host`. Wakes immediately when an envelope is staged (in-process or cross-process). */
export async function longPollPullEnvelope(
  stateRoot: string,
  host: string,
  opts: { waitMs: number; presenceTtlMs: number; signal?: AbortSignal; now?: () => number },
): Promise<{ envelope: PregatePullEnvelope | null }> {
  const now = opts.now ?? Date.now;
  const waitMs = Math.max(0, Math.floor(opts.waitMs));
  recordPullHostPresence(stateRoot, host, now(), Math.max(opts.presenceTtlMs, waitMs + 5_000));
  const immediate = claimPullEnvelope(stateRoot, host, now());
  if (immediate || waitMs <= 0 || opts.signal?.aborted) return { envelope: immediate };

  const dir = envelopesDir(stateRoot);
  mkdirSync(dir, { recursive: true });
  const topic = hostTopic(stateRoot, host);
  const deadline = now() + waitMs;

  return new Promise<{ envelope: PregatePullEnvelope | null }>((resolveWait) => {
    let settled = false;
    let watcher: ReturnType<typeof watch> | null = null;
    let wakeTimer: ReturnType<typeof setTimeout> | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (envelope: PregatePullEnvelope | null) => {
      if (settled) return;
      settled = true;
      envelopeEvents.off(topic, tryClaim);
      if (watcher) { try { watcher.close(); } catch { /* ignore */ } watcher = null; }
      if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null; }
      if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
      opts.signal?.removeEventListener('abort', onAbort);
      resolveWait({ envelope });
    };

    const tryClaim = () => {
      if (settled) return;
      const env = claimPullEnvelope(stateRoot, host, now());
      if (env) { finish(env); return; }
      if (now() >= deadline) finish(null);
    };

    const scheduleWake = () => {
      if (settled) return;
      wakeTimer = setTimeout(() => {
        wakeTimer = null;
        tryClaim();
        if (!settled) scheduleWake();
      }, 40); // not-policy: local fs.watch coalesce wakeup
      (wakeTimer as { unref?: () => void }).unref?.();
    };

    const onAbort = () => finish(null);

    envelopeEvents.on(topic, tryClaim);
    try { watcher = watch(dir, () => tryClaim()); } catch { /* fallback timer still wakes */ }
    scheduleWake();
    deadlineTimer = setTimeout(() => { tryClaim(); finish(null); }, Math.max(1, deadline - now()));
    (deadlineTimer as { unref?: () => void }).unref?.();
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    // Re-check once after attaching listeners to close the race between initial claim and watcher setup.
    tryClaim();
  });
}

export function makePullReceiptUpload(
  envelope: Pick<PregatePullEnvelope, 'id' | 'jobKey' | 'attempt' | 'host' | 'head'>,
  result: { readonly rc: number; readonly ms: number; readonly stdout: string; readonly stderr: string },
): PregatePullReceiptUpload {
  return {
    id: envelope.id,
    jobKey: envelope.jobKey,
    attempt: envelope.attempt,
    host: envelope.host,
    head: envelope.head,
    rc: result.rc,
    ms: result.ms,
    stdout: result.stdout,
    stderr: result.stderr,
    stdoutSha256: sha256(result.stdout),
    stderrSha256: sha256(result.stderr),
  };
}

export function verifyPullReceiptUpload(raw: unknown): { ok: true; upload: PregatePullReceiptUpload } | { ok: false; code: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, code: 'invalid-receipt' };
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !RUN_ID_RE.test(r.id)) return { ok: false, code: 'invalid-run-id' };
  if (typeof r.jobKey !== 'string' || !JOB_KEY_RE.test(r.jobKey)) return { ok: false, code: 'invalid-job-key' };
  if (typeof r.attempt !== 'number' || !Number.isSafeInteger(r.attempt) || r.attempt < 1) return { ok: false, code: 'invalid-attempt' };
  if (typeof r.host !== 'string' || !isValidPullHost(r.host)) return { ok: false, code: 'invalid-host' };
  if (typeof r.head !== 'string' || !SHA40_RE.test(r.head)) return { ok: false, code: 'invalid-head' };
  if (typeof r.rc !== 'number' || !Number.isSafeInteger(r.rc) || r.rc < 0 || r.rc > 255) return { ok: false, code: 'invalid-rc' };
  if (typeof r.ms !== 'number' || !Number.isFinite(r.ms) || r.ms < 0) return { ok: false, code: 'invalid-ms' };
  if (typeof r.stdout !== 'string' || typeof r.stderr !== 'string') return { ok: false, code: 'invalid-streams' };
  if (typeof r.stdoutSha256 !== 'string' || !SHA256_RE.test(r.stdoutSha256) || typeof r.stderrSha256 !== 'string' || !SHA256_RE.test(r.stderrSha256)) {
    return { ok: false, code: 'invalid-digest' };
  }
  if (sha256(r.stdout) !== r.stdoutSha256 || sha256(r.stderr) !== r.stderrSha256) {
    return { ok: false, code: 'receipt-integrity-mismatch' };
  }
  return {
    ok: true,
    upload: {
      id: r.id, jobKey: r.jobKey, attempt: r.attempt, host: r.host, head: r.head,
      rc: r.rc, ms: Math.floor(r.ms), stdout: r.stdout, stderr: r.stderr,
      stdoutSha256: r.stdoutSha256, stderrSha256: r.stderrSha256,
    },
  };
}

export function readPullReceipt(stateRoot: string, id: string): StoredPregatePullReceipt | null {
  if (!RUN_ID_RE.test(id)) return null;
  const row = readJson<StoredPregatePullReceipt>(join(receiptsDir(stateRoot), `${id}.json`));
  if (!row) return null;
  const check = verifyPullReceiptUpload(row);
  return check.ok ? row : null;
}

/** Verify, fence, and atomically persist an uploaded pull receipt for a running detached pregate job. */
export function acceptPullReceipt(
  stateRoot: string,
  raw: unknown,
  opts: { now?: () => number; onAccepted?: (upload: PregatePullReceiptUpload) => void } = {},
): AcceptPullReceiptResult {
  const verified = verifyPullReceiptUpload(raw);
  if (!verified.ok) return { ok: false, code: verified.code, status: 400 };
  const upload = verified.upload;
  const now = opts.now ?? Date.now;

  const stored = withPullLock(stateRoot, `receipt-${upload.id}`, (): AcceptPullReceiptResult => {
    const receiptPath = join(receiptsDir(stateRoot), `${upload.id}.json`);
    const existing = readJson<StoredPregatePullReceipt>(receiptPath);
    if (existing) {
      const same = existing.host === upload.host && existing.jobKey === upload.jobKey && existing.attempt === upload.attempt
        && existing.head === upload.head && existing.rc === upload.rc
        && existing.stdoutSha256 === upload.stdoutSha256 && existing.stderrSha256 === upload.stderrSha256;
      return same
        ? { ok: true, already: true, collected: true }
        : { ok: false, code: 'receipt-conflict', status: 409, detail: 'different receipt already stored for this run id' };
    }

    const store = fileDeskStore(deskRoot(stateRoot));
    // Serialize acceptance with interruption: a persisted result wins, while a requeued attempt fences a late upload.
    return store.withLock(upload.jobKey, (): AcceptPullReceiptResult => {
      const job = store.read(upload.jobKey);
      if (!job) return { ok: false, code: 'job-not-found', status: 404 };
      if (job.host !== upload.host) return { ok: false, code: 'receipt-host-mismatch', status: 403 };
      if (job.status !== 'running' || job.attempt !== upload.attempt || job.params.head !== upload.head
        || job.remoteRun?.id !== upload.id || (job.remoteRun.transport !== 'pull' && job.remoteRun.transport !== 'gateway')) {
        return { ok: false, code: 'stale-or-mismatched-run', status: 409 };
      }
      const row: StoredPregatePullReceipt = { ...upload, uploadedAt: new Date(now()).toISOString() };
      writeAtomic(receiptPath, row);
      removePullEnvelope(stateRoot, upload.id);
      return { ok: true, already: false, collected: true };
    });
  });

  if (stored.ok && !stored.already) opts.onAccepted?.(upload);
  return stored;
}

/** Local (zero-SSH) status/receipt check used by execPregateLight for transport==='pull' runs. */
export function pollPullRun(
  stateRoot: string,
  id: string,
  head: string,
  host: string,
  launchingUntilMs: number | undefined,
  timeoutMs: number,
  nowMs: number,
): Pending | { kind: 'missing' } | RemoteRunOutcome {
  const receipt = readPullReceipt(stateRoot, id);
  if (receipt) {
    return decodeRemoteRun({ rc: receipt.rc, stdout: receipt.stdout, stderr: receipt.stderr }, head, host, receipt.ms);
  }
  const env = readPullEnvelope(stateRoot, id);
  if (env) {
    if (!env.claimedAt) {
      if (nowMs < (launchingUntilMs ?? 0)) return { kind: 'pending', why: 'pull-waiting-claim' };
      removePullEnvelope(stateRoot, id);
      return { kind: 'infra', reason: 'pull envelope unclaimed' };
    }
    const leaseEnd = (env.leaseUntilMs ?? (Date.parse(env.claimedAt) + timeoutMs)) + (env.receiptGraceMs ?? 0);
    if (nowMs < leaseEnd) return { kind: 'pending', why: 'pull-running', confirmed: true };
    removePullEnvelope(stateRoot, id);
    return { kind: 'infra', reason: 'pull receipt timeout' };
  }
  if (nowMs < (launchingUntilMs ?? 0)) return { kind: 'pending', why: 'pull-launching' };
  return { kind: 'missing' };
}

/** Worker-side: run a pulled envelope locally using the #48508 detached lease/setsid/receipt layout, then read its receipt. */
export async function executeDetachedEnvelopeLocally(
  envelope: PregatePullEnvelope,
  opts: { stateDir?: string; pollIntervalMs?: number } = {},
): Promise<{ rc: number; ms: number; stdout: string; stderr: string; runDir: string; markCollectedLocal: () => void }> {
  const runsRoot = join(opts.stateDir ?? elanousStateDir(), 'gate-runs');
  const launch = launchScript(envelope.id, envelope.script, {
    keepDays: envelope.keepDays, boxGb: envelope.boxGb,
    deadlineMs: envelope.leaseUntilMs ?? (Date.parse(envelope.claimedAt ?? envelope.issuedAt) + envelope.timeoutMs),
  });
  const launched = spawnSync('sh', ['-s'], {
    input: launch,
    env: { ...process.env, ELANOUS_GATE_RUNS_DIR: runsRoot },
    encoding: 'utf8',
    timeout: 30_000, // not-policy: short local detach fork
  });
  if (launched.error || launched.status !== 0 || launched.stdout.trim() !== envelope.id) {
    throw new Error(`local detached pregate launch failed: ${launched.error?.message ?? launched.stderr.trim() ?? launched.status}`);
  }
  const runDir = join(runsRoot, envelope.id);
  const receiptPath = join(runDir, 'receipt');
  const deadline = Date.now() + Math.max(1000, envelope.timeoutMs) + 30_000; // not-policy: wait past script wall
  const stepMs = Math.max(10, opts.pollIntervalMs ?? 50); // not-policy: local file wait interval
  while (!existsSync(receiptPath)) {
    if (Date.now() > deadline) throw new Error(`local detached pregate timed out waiting for receipt (${envelope.id})`);
    await Bun.sleep(stepMs);
  }
  const meta = readFileSync(receiptPath, 'utf8').trim();
  const m = /^(\d+)\s+(\d+)$/u.exec(meta);
  if (!m) throw new Error(`malformed local receipt metadata: ${meta}`);
  const stdout = existsSync(join(runDir, 'stdout')) ? readFileSync(join(runDir, 'stdout'), 'utf8') : '';
  const stderr = existsSync(join(runDir, 'stderr')) ? readFileSync(join(runDir, 'stderr'), 'utf8') : '';
  return {
    rc: Number(m[1]),
    ms: Number(m[2]),
    stdout,
    stderr,
    runDir,
    markCollectedLocal: () => {
      if (existsSync(receiptPath)) writeFileSync(join(runDir, 'collected'), '');
    },
  };
}

export interface PullWorkerOnceOpts {
  readonly relayUrl: string;
  readonly token: string;
  readonly host: string;
  readonly waitMs?: number;
  readonly stateDir?: string;
  readonly fetch?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly execute?: typeof executeDetachedEnvelopeLocally;
}

export type PullWorkerOnceResult =
  | { readonly status: 'idle' }
  | { readonly status: 'completed'; readonly id: string; readonly jobKey: string; readonly rc: number; readonly already: boolean; readonly collected: boolean; readonly runDir: string };

/** Worker-side single iteration: long-poll HQ for an envelope, run it detached locally, upload the verified receipt, mark collected. */
export async function pullAndExecutePregateOnce(opts: PullWorkerOnceOpts): Promise<PullWorkerOnceResult> {
  const fetchFn = opts.fetch ?? fetch;
  const capsule = `pregate-pull-${opts.host}`;
  const stateDir = opts.stateDir ?? elanousStateDir();
  const pendingDir = join(stateDir, 'gate-pull-pending');
  let envelope: PregatePullEnvelope | undefined;
  let savedUpload: PregatePullReceiptUpload | undefined;
  let savedRunDir: string | undefined;
  if (existsSync(pendingDir)) for (const file of readdirSync(pendingDir).sort()) {
    const pending = readJson<{ envelope: PregatePullEnvelope; upload?: PregatePullReceiptUpload; runDir?: string }>(join(pendingDir, file));
    if (!pending?.envelope || pending.envelope.host !== opts.host || !RUN_ID_RE.test(pending.envelope.id)) continue;
    const runDir = pending.runDir ?? join(stateDir, 'gate-runs', pending.envelope.id);
    if (existsSync(join(runDir, 'collected'))) continue;
    envelope = pending.envelope;
    savedUpload = pending.upload;
    savedRunDir = runDir;
    break;
  }
  let executed: Awaited<ReturnType<typeof executeDetachedEnvelopeLocally>>;
  if (envelope) {
    const runDir = savedRunDir!;
    if (!savedUpload) {
      const receipt = join(runDir, 'receipt');
      if (!existsSync(receipt)) return { status: 'idle' };
      const meta = /^(\d+)\s+(\d+)$/u.exec(readFileSync(receipt, 'utf8').trim());
      if (!meta) throw new Error(`malformed local receipt metadata (${envelope.id})`);
      savedUpload = makePullReceiptUpload(envelope, { rc: Number(meta[1]), ms: Number(meta[2]), stdout: readFileSync(join(runDir, 'stdout'), 'utf8'), stderr: readFileSync(join(runDir, 'stderr'), 'utf8') });
    }
    executed = { ...savedUpload, runDir, markCollectedLocal: () => writeFileSync(join(runDir, 'collected'), '') };
  } else {
    const pullRes = await fetchFn(new URL('/v1/brain/relay/pregate/pull', opts.relayUrl), {
      method: 'POST', signal: opts.signal, redirect: 'error',
      headers: { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule, host: opts.host, ...(opts.waitMs !== undefined ? { waitMs: opts.waitMs } : {}) }),
    });
    if (!pullRes.ok) {
      const text = await pullRes.text().catch(() => '');
      throw new Error(`pregate pull refused (${pullRes.status}): ${text.slice(0, 200)}`);
    }
    const pulled = (await pullRes.json()) as { envelope?: PregatePullEnvelope | null };
    if (!pulled.envelope) return { status: 'idle' };
    envelope = pulled.envelope;
    writeAtomic(join(pendingDir, `${envelope.id}.json`), { envelope });
    executed = await (opts.execute ?? executeDetachedEnvelopeLocally)(envelope, { ...(opts.stateDir ? { stateDir: opts.stateDir } : {}) });
  }
  const upload = savedUpload ?? makePullReceiptUpload(envelope, executed);
  writeAtomic(join(pendingDir, `${envelope.id}.json`), { envelope, upload, runDir: executed.runDir });
  const upRes = await fetchFn(new URL('/v1/brain/relay/pregate/receipt', opts.relayUrl), {
    method: 'POST',
    signal: opts.signal,
    redirect: 'error',
    headers: { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ capsule, ...upload }),
  });
  if (!upRes.ok) {
    const text = await upRes.text().catch(() => '');
    throw new Error(`pregate receipt upload refused (${upRes.status}): ${text.slice(0, 200)}`);
  }
  const ack = (await upRes.json()) as { ok?: boolean; already?: boolean; collected?: boolean };
  if (ack.ok && ack.collected) executed.markCollectedLocal();
  return {
    status: 'completed',
    id: envelope.id,
    jobKey: envelope.jobKey,
    rc: executed.rc,
    already: Boolean(ack.already),
    collected: Boolean(ack.collected),
    runDir: executed.runDir,
  };
}
