/**
 * GH-BUDGET-DIRECT-LAND-GIT — git-first PR metadata & quota-safe direct land.
 *
 * Reads PR head, merge-base, diff, and base/body metadata from git (`git ls-remote origin refs/pull/<N>/head`,
 * `git merge-base origin/main <head>`, `git diff origin/main...<head>`) and the shared open-PR snapshot (0 gh calls).
 * Reserves `gh` exclusively for write actions (`pr ready`, `pr merge`, optional `pr comment`) with `<= 2` calls per land.
 * Never proceeds on empty `gh` output: classifies GraphQL/rate-limit/governor failures as `gh 한도` (`gh-quota-wait`)
 * and records a waiting incident so direct-land never emits false `REFUSE base=` or `현재 PR head() 다르다` errors.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { hqFenceDecision, readHqLease, type HqDeps } from '../hq/hq.js';
import { detectRateLimit, GOVERNOR_EXIT } from '../kit/gh-governor/index.js';
import { readOpenPrSnapshotFile, type OpenPrRecord } from '../kit/gh-governor/open-pr-snapshot.js';

const sha40Pattern = /^[0-9a-f]{40}$/i;

export interface CmdResult {
  readonly ok: boolean;
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type GitRunner = (repo: string, args: readonly string[], timeoutMs: number) => CmdResult;
export type GhRunner = (repo: string, args: readonly string[], timeoutMs: number) => CmdResult;

export const defaultDirectLandGit: GitRunner = (repo, args, timeoutMs) => {
  const r = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024, // 출처: #41508 — diff/ls-remote buffers can exceed 1 MiB.
  });
  return {
    ok: r.status === 0 && !r.error,
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.error ? `${r.stderr ?? ''}${r.error.message}` : (r.stderr ?? ''),
  };
};

export const defaultDirectLandGh: GhRunner = (repo, args, timeoutMs) => {
  const prevActor = process.env.ELANOUS_ACTOR;
  if (!prevActor) process.env.ELANOUS_ACTOR = 'op-land-chain';
  try {
    const r = runGhCliWithResult([...args], {
      cwd: repo,
      timeoutMs,
      env: { ...process.env, ELANOUS_ACTOR: process.env.ELANOUS_ACTOR || 'op-land-chain' },
    });
    return {
      ok: r.ok,
      status: r.exitCode,
      stdout: r.stdout.toString('utf8'),
      stderr: r.stderr.toString('utf8'),
    };
  } finally {
    if (prevActor === undefined) delete process.env.ELANOUS_ACTOR;
  }
};

export interface GhFailureClassification {
  readonly isQuota: boolean;
  readonly code: 'gh-quota' | 'gh-error';
  readonly reason: string;
}

/**
 * Classify a failed `gh` call: distinguish GitHub GraphQL/REST quota, secondary rate limit, HTTP 400/403/409/429
 * GraphQL exhaustion, or gh-governor refusal (rc=75) from ordinary command failures.
 */
export function classifyGhQuotaFailure(status: number | null, stdout: string, stderr: string): GhFailureClassification {
  const combined = `${stderr}\n${stdout}`.trim();
  const limitHit = detectRateLimit(combined);
  if (status === GOVERNOR_EXIT) {
    return { isQuota: true, code: 'gh-quota', reason: `gh 한도 (gh-governor rc=${GOVERNOR_EXIT}): ${combined.split('\n')[0]?.slice(0, 200) || 'budget/cooldown'}` };
  }
  if (limitHit) {
    return { isQuota: true, code: 'gh-quota', reason: `gh 한도 (${limitHit.secondary ? 'secondary' : 'primary'} rate limit): ${limitHit.text}` };
  }
  if (/gh-governor.*(?:REFUSED|SKIPPED)|GraphQL:.*(?:rate limit|quota|exceeded|RESOURCE_LIMITS_EXCEEDED)|HTTP\s*(?:400|403|409|429)\b.*(?:rate|limit|quota|graphql|abuse)/i.test(combined)) {
    const line = combined.split(/\r?\n/).find(l => l.trim().length > 0) ?? 'GraphQL/API limit';
    return { isQuota: true, code: 'gh-quota', reason: `gh 한도: ${line.trim().slice(0, 200)}` };
  }
  const line = combined.split(/\r?\n/).find(l => l.trim().length > 0) ?? `exit ${status ?? 'null'}`;
  return { isQuota: false, code: 'gh-error', reason: `gh failed (rc=${status ?? 'null'}): ${line.trim().slice(0, 200)}` };
}

export interface DirectLandQuotaIncident {
  readonly at: string;
  readonly key: string;
  readonly pr: number;
  readonly head: string;
  readonly step: string;
  readonly outcome: 'gh-quota-wait';
  readonly reason: string;
  readonly ghCalls: number;
}

export const directLandQuotaIncidentPath = (stateRoot: string): string =>
  join(stateRoot, 'land-graph', 'direct-land-quota-incidents.jsonl');

export function recordDirectLandQuotaIncident(stateRoot: string, incident: DirectLandQuotaIncident): void {
  const p = directLandQuotaIncidentPath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(incident)}\n`);
}

export interface ReadPrMetaViaGitOpts {
  readonly repo: string;
  readonly pr: number;
  readonly expectedHead?: string;
  readonly remote?: string;
  readonly baseBranch?: string;
  readonly stateRoot?: string;
  readonly slug?: string | null;
  readonly snapshotRow?: OpenPrRecord | null;
  readonly timeoutMs?: number;
  readonly git?: GitRunner;
}

export interface PrGitMetaOk {
  readonly ok: true;
  readonly pr: number;
  readonly head: string;
  readonly mainSha: string;
  readonly mergeBase: string;
  readonly base: string;
  readonly baseSource: 'snapshot' | 'git-merge-base';
  readonly isDraft: boolean;
  readonly body: string;
  readonly diffFiles: readonly string[];
  readonly ghCalls: 0;
}

export interface PrGitMetaFail {
  readonly ok: false;
  readonly pr: number;
  readonly code: 'invalid-input' | 'ls-remote-failed' | 'pr-ref-absent' | 'head-mismatch' | 'fetch-failed' | 'base-not-main' | 'merge-base-failed' | 'diff-failed';
  readonly why: string;
  readonly head?: string;
  readonly base?: string;
  /** PREFLIGHT-FETCH-LOCK: persistent «cannot lock ref» after one retry — HOLD, requeue, never refuse. */
  readonly hold?: true;
  readonly ghCalls: 0;
}

export type PrGitMetaResult = PrGitMetaOk | PrGitMetaFail;

function parsePrHeadFromLsRemote(stdout: string, pr: number): string | null {
  const want = `refs/pull/${pr}/head`;
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const sep = line.indexOf('\t');
    if (sep <= 0) continue;
    const sha = line.slice(0, sep).trim().toLowerCase();
    const ref = line.slice(sep + 1).trim();
    if (ref === want && sha40Pattern.test(sha)) return sha;
  }
  return null;
}

function lookupSnapshotRow(opts: ReadPrMetaViaGitOpts): OpenPrRecord | null {
  if (opts.snapshotRow !== undefined) return opts.snapshotRow;
  if (!opts.stateRoot) return null;
  try {
    const file = readOpenPrSnapshotFile(opts.stateRoot, { slug: opts.slug ?? null, cwd: opts.repo });
    return file?.prs.find(p => p.number === opts.pr) ?? null;
  } catch {
    return null;
  }
}

/**
 * Read PR head, base, merge-base, diff files, and body using ONLY git + local snapshot (0 `gh` calls).
 */
export function readPrMetaViaGit(opts: ReadPrMetaViaGitOpts): PrGitMetaResult {
  if (!Number.isInteger(opts.pr) || opts.pr <= 0) {
    return { ok: false, pr: opts.pr, code: 'invalid-input', why: `invalid PR number: ${opts.pr}`, ghCalls: 0 };
  }
  const remote = opts.remote ?? 'origin';
  const baseBranch = opts.baseBranch ?? 'main';
  const timeoutMs = opts.timeoutMs ?? 60_000; // 출처: #41508 — bounded remote fetch + diff check.
  const git = opts.git ?? defaultDirectLandGit;
  const prRef = `refs/pull/${opts.pr}/head`;

  const ls = git(opts.repo, ['ls-remote', remote, prRef], timeoutMs);
  if (!ls.ok) {
    return { ok: false, pr: opts.pr, code: 'ls-remote-failed', why: `git ls-remote ${remote} ${prRef} failed: ${ls.stderr.trim().slice(0, 200)}`, ghCalls: 0 };
  }
  const liveHead = parsePrHeadFromLsRemote(ls.stdout, opts.pr);
  if (!liveHead) {
    return { ok: false, pr: opts.pr, code: 'pr-ref-absent', why: `git ls-remote ${remote} ${prRef} returned no ref`, ghCalls: 0 };
  }
  if (opts.expectedHead && liveHead !== opts.expectedHead.toLowerCase()) {
    return {
      ok: false, pr: opts.pr, code: 'head-mismatch', head: liveHead,
      why: `현재 PR head(${liveHead}) 와 기대 head(${opts.expectedHead}) 가 다르다`,
      ghCalls: 0,
    };
  }

  const snapRow = lookupSnapshotRow(opts);
  if (snapRow?.baseRefName && snapRow.baseRefName !== baseBranch) {
    return {
      ok: false, pr: opts.pr, code: 'base-not-main', head: liveHead, base: snapRow.baseRefName,
      why: `REFUSE base=${snapRow.baseRefName} (expected ${baseBranch})`,
      ghCalls: 0,
    };
  }

  // PREFLIGHT-FETCH-LOCK: parallel landers race on refs/remotes/origin/main («cannot lock ref»).
  // Retry once. A persistent lock is HOLD (requeue), never a refusal — the caller maps it to rc 75.
  let fetchRes = git(opts.repo, ['fetch', '-q', remote, baseBranch, prRef], timeoutMs);
  if (!fetchRes.ok && /cannot lock ref/i.test(`${fetchRes.stderr}\n${fetchRes.stdout}`)) {
    fetchRes = git(opts.repo, ['fetch', '-q', remote, baseBranch, prRef], timeoutMs);
  }
  if (!fetchRes.ok) {
    const detail = `${fetchRes.stderr}\n${fetchRes.stdout}`.trim();
    const locked = /cannot lock ref/i.test(detail);
    return {
      ok: false, pr: opts.pr, code: 'fetch-failed', head: liveHead, ...(locked ? { hold: true as const } : {}),
      why: `git fetch ${remote} ${baseBranch} ${prRef} failed: ${detail.slice(0, 200)}`,
      ghCalls: 0,
    };
  }

  const mainRef = `${remote}/${baseBranch}`;
  const mainRev = git(opts.repo, ['rev-parse', '--verify', `${mainRef}^{commit}`], timeoutMs);
  const mainSha = mainRev.ok ? mainRev.stdout.trim().toLowerCase() : '';
  if (!sha40Pattern.test(mainSha)) {
    return { ok: false, pr: opts.pr, code: 'fetch-failed', head: liveHead, why: `cannot resolve ${mainRef}`, ghCalls: 0 };
  }

  const mb = git(opts.repo, ['merge-base', mainRef, liveHead], timeoutMs);
  const mergeBase = mb.ok ? mb.stdout.trim().toLowerCase() : '';
  if (!sha40Pattern.test(mergeBase)) {
    return { ok: false, pr: opts.pr, code: 'merge-base-failed', head: liveHead, why: `git merge-base ${mainRef} ${liveHead} failed: ${mb.stderr.trim().slice(0, 200)}`, ghCalls: 0 };
  }

  const diffNames = git(opts.repo, ['diff', '--name-only', `${mainRef}...${liveHead}`], timeoutMs);
  if (!diffNames.ok) {
    return { ok: false, pr: opts.pr, code: 'diff-failed', head: liveHead, why: `git diff --name-only ${mainRef}...${liveHead} failed: ${diffNames.stderr.trim().slice(0, 200)}`, ghCalls: 0 };
  }
  const diffFiles = diffNames.stdout.split('\n').map(l => l.trim()).filter(Boolean);

  let body = typeof snapRow?.body === 'string' ? snapRow.body : '';
  if (!body) {
    const commitMsgs = git(opts.repo, ['log', `${mergeBase}..${liveHead}`, '--format=%B'], timeoutMs);
    if (commitMsgs.ok) body = commitMsgs.stdout.trim();
  }

  return {
    ok: true,
    pr: opts.pr,
    head: liveHead,
    mainSha,
    mergeBase,
    base: snapRow?.baseRefName ?? baseBranch,
    baseSource: snapRow?.baseRefName ? 'snapshot' : 'git-merge-base',
    isDraft: Boolean(snapRow?.isDraft),
    body,
    diffFiles,
    ghCalls: 0,
  };
}

export interface DirectLandGitFirstOpts extends ReadPrMetaViaGitOpts {
  readonly expectedHead: string;
  readonly readyIfDraft?: boolean;
  readonly comment?: string;
  readonly gh?: GhRunner;
  readonly now?: () => Date;
  readonly onQuotaIncident?: (incident: DirectLandQuotaIncident) => void;
  readonly hqDeps?: HqDeps;
}

export interface DirectLandGitFirstOk {
  readonly ok: true;
  readonly outcome: 'landed';
  readonly pr: number;
  readonly head: string;
  readonly mainSha: string;
  readonly mergeBase: string;
  readonly base: string;
  readonly baseSource: 'snapshot' | 'git-merge-base';
  readonly diffFiles: readonly string[];
  readonly ghCalls: number;
  readonly ghCommands: readonly string[];
}

export interface DirectLandGitFirstFail {
  readonly ok: false;
  readonly outcome: 'gh-quota-wait' | 'refused' | 'failed' | 'requeue';
  readonly pr: number;
  readonly head?: string;
  readonly reason: string;
  readonly ghCalls: number;
  readonly ghCommands: readonly string[];
  readonly incident?: DirectLandQuotaIncident;
}

export type DirectLandGitFirstResult = DirectLandGitFirstOk | DirectLandGitFirstFail;

const maxDirectLandGhCalls = 2; // 출처: #41508 — GH-BUDGET-DIRECT-LAND-GIT done criterion: gh calls per direct land <= 2.

/**
 * Full git-first direct land:
 * 1) Reads head/base/merge-base/diff via git + local snapshot (0 gh calls).
 * 2) Optionally marks draft PR ready (1 gh write) if `readyIfDraft` and `isDraft`.
 * 3) Runs `gh pr merge <pr> --squash --match-head-commit <head>` (1 gh write).
 * Total `gh` calls strictly `<= 2` (normally 1). Any GraphQL/rate-limit failure records a `gh 한도` waiting incident.
 */
export function executeDirectLandGitFirst(opts: DirectLandGitFirstOpts): DirectLandGitFirstResult {
  const gh = opts.gh ?? defaultDirectLandGh;
  const timeoutMs = opts.timeoutMs ?? 120_000; // 출처: #41508 — bounded gh merge write timeout.
  const ghCommands: string[] = [];

  const meta = readPrMetaViaGit(opts);
  if (!meta.ok) {
    return {
      ok: false,
      outcome: meta.hold ? 'requeue' : meta.code === 'base-not-main' || meta.code === 'head-mismatch' ? 'refused' : 'failed',
      pr: opts.pr,
      ...(meta.head ? { head: meta.head } : {}),
      reason: meta.hold ? `HOLD cannot lock ref — requeue: ${meta.why}` : meta.why,
      ghCalls: 0,
      ghCommands,
    };
  }

  const runGhWrite = (step: string, args: readonly string[]): { ok: true } | { ok: false; fail: DirectLandGitFirstFail } => {
    let reason: string | undefined;
    try {
      const before = readHqLease(opts.hqDeps);
      const valid = (view: ReturnType<typeof readHqLease>): boolean => Boolean(view.record && !view.expired
        && /^[A-Za-z0-9_.-]+$/.test(view.record.holder)
        && Number.isSafeInteger(view.record.generation) && view.record.generation > 0
        && Number.isFinite(view.record.renewedAt) && view.record.renewedAt > 0
        && Number.isFinite(view.record.ttlSeconds) && view.record.ttlSeconds > 0);
      if (!valid(before)) {
        reason = 'Direct landing requires a valid headquarters lease.';
      } else {
        const decision = hqFenceDecision('ledger-cli', opts.hqDeps);
        const after = readHqLease(opts.hqDeps);
        if (!valid(after) || before.record?.holder !== after.record?.holder || before.record?.generation !== after.record?.generation) {
          reason = 'Direct landing requires a valid headquarters lease.';
        } else if (!decision.run || after.record?.generation !== decision.generation || after.record?.holder !== decision.holder) {
          reason = `Direct landing must run on lease holder ${after.record!.holder}.`;
        }
      }
    } catch {
      reason = 'Direct landing requires a valid headquarters lease.';
    }
    if (reason) return { ok: false, fail: { ok: false, outcome: 'refused', pr: opts.pr, head: meta.head, reason, ghCalls: ghCommands.length, ghCommands } };
    if (ghCommands.length >= maxDirectLandGhCalls) {
      return {
        ok: false,
        fail: {
          ok: false, outcome: 'refused', pr: opts.pr, head: meta.head,
          reason: `gh call ceiling exceeded (${ghCommands.length}/${maxDirectLandGhCalls}) before ${step}`,
          ghCalls: ghCommands.length, ghCommands,
        },
      };
    }
    ghCommands.push(args.join(' '));
    const res = gh(opts.repo, args, timeoutMs);
    if (res.ok) return { ok: true };
    const cls = classifyGhQuotaFailure(res.status, res.stdout, res.stderr);
    if (cls.isQuota) {
      const incident: DirectLandQuotaIncident = {
        at: (opts.now ? opts.now() : new Date()).toISOString(),
        key: `direct-land-gh-quota:${opts.pr}`,
        pr: opts.pr,
        head: meta.head,
        step,
        outcome: 'gh-quota-wait',
        reason: cls.reason,
        ghCalls: ghCommands.length,
      };
      if (opts.onQuotaIncident) opts.onQuotaIncident(incident);
      else if (opts.stateRoot) {
        try { recordDirectLandQuotaIncident(opts.stateRoot, incident); } catch { /* fail-soft */ }
      }
      return {
        ok: false,
        fail: {
          ok: false, outcome: 'gh-quota-wait', pr: opts.pr, head: meta.head,
          reason: cls.reason, ghCalls: ghCommands.length, ghCommands, incident,
        },
      };
    }
    return {
      ok: false,
      fail: {
        ok: false, outcome: 'failed', pr: opts.pr, head: meta.head,
        reason: cls.reason, ghCalls: ghCommands.length, ghCommands,
      },
    };
  };

  if (opts.readyIfDraft && meta.isDraft) {
    const ready = runGhWrite('pr-ready', ['pr', 'ready', String(opts.pr)]);
    if (!ready.ok) return ready.fail;
  }

  const merge = runGhWrite('pr-merge', ['pr', 'merge', String(opts.pr), '--squash', '--match-head-commit', meta.head]);
  if (!merge.ok) return merge.fail;

  if (opts.comment && ghCommands.length < maxDirectLandGhCalls) {
    const cmt = runGhWrite('pr-comment', ['pr', 'comment', String(opts.pr), '--body', opts.comment]);
    if (!cmt.ok) return cmt.fail;
  }

  return {
    ok: true,
    outcome: 'landed',
    pr: opts.pr,
    head: meta.head,
    mainSha: meta.mainSha,
    mergeBase: meta.mergeBase,
    base: meta.base,
    baseSource: meta.baseSource,
    diffFiles: meta.diffFiles,
    ghCalls: ghCommands.length,
    ghCommands,
  };
}

function runCli(argv: readonly string[]): number {
  const sub = argv[0];
  if (sub !== 'meta' && sub !== 'merge') {
    process.stderr.write('usage: direct-land-git.ts <meta|merge> <pr> <head40> [--repo <dir>] [--state-root <dir>] [--slug <owner/repo>] [--body-out <path>] [--ready-if-draft] [--json]\n');
    return 2;
  }
  const pr = Number(argv[1]);
  const expectedHead = argv[2] ?? '';
  if (!Number.isInteger(pr) || pr <= 0 || !sha40Pattern.test(expectedHead)) {
    process.stderr.write(`invalid args: pr=${argv[1]} head=${expectedHead}\n`);
    return 2;
  }
  let repo = process.cwd();
  let stateRoot = (() => { try { return effectiveInstanceRoot(); } catch { return ''; } })();
  let slug: string | null = (process.env.GH_REPO ?? '').trim() || 'joosung80/elanous-agent';
  let bodyOut = '';
  let readyIfDraft = false;
  let jsonOut = false;

  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo' && argv[i + 1]) { repo = argv[++i]!; continue; }
    if (a === '--state-root' && argv[i + 1]) { stateRoot = argv[++i]!; continue; }
    if (a === '--slug' && argv[i + 1]) { slug = argv[++i]!; continue; }
    if (a === '--body-out' && argv[i + 1]) { bodyOut = argv[++i]!; continue; }
    if (a === '--ready-if-draft') { readyIfDraft = true; continue; }
    if (a === '--json') { jsonOut = true; continue; }
  }

  if (sub === 'meta') {
    const res = readPrMetaViaGit({ repo, pr, expectedHead, ...(stateRoot ? { stateRoot } : {}), slug });
    if (res.ok && bodyOut) writeFileSync(bodyOut, `${res.body}\n`, 'utf8');
    if (jsonOut) process.stdout.write(`${JSON.stringify(res)}\n`);
    else if (res.ok) process.stdout.write(`OK #${res.pr} base=${res.base}(${res.baseSource}) head=${res.head.slice(0, 12)} mergeBase=${res.mergeBase.slice(0, 12)} files=${res.diffFiles.length} ghCalls=0\n`);
    else process.stderr.write(`${res.hold ? `HOLD cannot lock ref — requeue: ${res.why}` : res.why}\n`);
    if (res.ok) return 0;
    if (res.hold) return GOVERNOR_EXIT; // PREFLIGHT-FETCH-LOCK: persistent lock → rc 75, never refuse (rc 3).
    return res.code === 'base-not-main' ? 4 : 3;
  }

  const res = executeDirectLandGitFirst({ repo, pr, expectedHead, ...(stateRoot ? { stateRoot } : {}), slug, readyIfDraft });
  if (jsonOut) process.stdout.write(`${JSON.stringify(res)}\n`);
  else if (res.ok) process.stdout.write(`LANDED #${res.pr} head=${res.head.slice(0, 12)} ghCalls=${res.ghCalls}\n`);
  else process.stderr.write(`${res.outcome}: ${res.reason}\n`);
  if (res.ok) return 0;
  if (res.outcome === 'requeue' || res.outcome === 'gh-quota-wait') return GOVERNOR_EXIT;
  return 7;
}

if (import.meta.main) {
  process.exitCode = runCli(process.argv.slice(2));
}
