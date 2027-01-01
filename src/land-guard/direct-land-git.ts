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
import { readGraphFile } from '../graph-v2/graph-document.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { controlPlaneFencePath, fenceControlPlaneWrite } from '../hq/fence.js';
import { hqFenceDecision, readHqLease, type HqDeps } from '../hq/hq.js';
import { detectRateLimit, GOVERNOR_EXIT } from '../kit/gh-governor/index.js';
import { readOpenPrSnapshotFile, type OpenPrRecord } from '../kit/gh-governor/open-pr-snapshot.js';

import { readNames, scanForNames } from '../kit/customer-name-guard/index.js';
import { trainSquashMessage } from '../kit/customer-name-guard/squash-message.js';
import { readStagedLandingPrBody, withLandingTrailers } from '../kit/land-attribution/index.js';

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
  readonly retryAfterSec?: number;
}

/**
 * Classify a failed `gh` call: distinguish GitHub GraphQL/REST quota, secondary rate limit, HTTP 400/403/409/429
 * GraphQL exhaustion, or gh-governor refusal (rc=75) from ordinary command failures.
 */
export function classifyGhQuotaFailure(status: number | null, stdout: string, stderr: string): GhFailureClassification {
  const combined = `${stderr}\n${stdout}`.split(/\r?\n/).filter(line => !/^\s*\[land-train-stamp\]\s+ok\b/.test(line)).join('\n').trim();
  const limitHit = detectRateLimit(combined);
  if (status === GOVERNOR_EXIT) {
    return { isQuota: true, code: 'gh-quota', reason: `gh 한도 (gh-governor rc=${GOVERNOR_EXIT}): ${combined.split('\n')[0]?.slice(0, 200) || 'budget/cooldown'}` };
  }
  if (limitHit) {
    const retrySuffix = limitHit.retryAfterSec !== undefined && !/retry[- ]after/i.test(limitHit.text)
      ? ` (retry-after=${limitHit.retryAfterSec}s)`
      : '';
    return {
      isQuota: true,
      code: 'gh-quota',
      reason: `gh 한도 (${limitHit.secondary ? 'secondary' : 'primary'} rate limit): ${limitHit.text}${retrySuffix}`,
      ...(limitHit.retryAfterSec !== undefined ? { retryAfterSec: limitHit.retryAfterSec } : {}),
    };
  }
  if (/gh-governor.*(?:REFUSED|SKIPPED)|GraphQL:.*(?:rate limit|quota|exceeded|RESOURCE_LIMITS_EXCEEDED)|HTTP\s*(?:400|403|409|429)\b.*(?:rate|limit|quota|graphql|abuse)/i.test(combined)) {
    const line = combined.split(/\r?\n/).find(l => l.trim().length > 0) ?? 'GraphQL/API limit';
    return { isQuota: true, code: 'gh-quota', reason: `gh 한도: ${line.trim().slice(0, 200)}` };
  }
  const line = combined.split(/\r?\n/).find(l => l.trim().length > 0) ?? `exit ${status ?? 'null'}, no words from gh`;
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
  /** the open-PR snapshot title (empty when the PR is not in it) — the squash-message node reads it. */
  readonly title: string;
  readonly body: string;
  readonly commitBody?: string;
  readonly createdAt?: string;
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

  const commitMsgs = git(opts.repo, ['log', '--no-merges', `${mergeBase}..${liveHead}`, '--format=%B'], timeoutMs);
  const commitBody = commitMsgs.ok ? commitMsgs.stdout.trim() : '';
  const body = (typeof snapRow?.body === 'string' && snapRow.body) ? snapRow.body : commitBody;

  return {
    ok: true,
    pr: opts.pr,
    head: liveHead,
    mainSha,
    mergeBase,
    base: snapRow?.baseRefName ?? baseBranch,
    baseSource: snapRow?.baseRefName ? 'snapshot' : 'git-merge-base',
    isDraft: Boolean(snapRow?.isDraft),
    title: typeof snapRow?.title === 'string' ? snapRow.title : '',
    body,
    ...(commitBody ? { commitBody } : {}),
    ...(snapRow?.createdAt ? { createdAt: snapRow.createdAt } : {}),
    diffFiles,
    ghCalls: 0,
  };
}

export interface DirectLandGitFirstOpts extends ReadPrMetaViaGitOpts {
  readonly expectedHead: string;
  readonly fromTrain?: boolean;
  readonly prBody?: string;
  /** CUSTOMER-NAME-SCRUB: the train-written squash message (subject ⊕ body) — absent = use the PR title and a scrubbed summary from available metadata. */
  readonly subject?: string;
  readonly body?: string;
  /** DIRECT-LAND-GRAPH-UNIFY in-lock recheck: the main the guards measured (graph fetch-main) — main moved since on any of this PR's files
   *  → `reguard` (guards again) while visit ≤ reguardMax, else `requeue` (HOLD). Absent = no recheck (the old merge-only call). */
  readonly guardMain?: string;
  readonly visit?: number;
  readonly reguardMax?: number;
  readonly readyIfDraft?: boolean;
  readonly comment?: string;
  readonly gh?: GhRunner;
  readonly now?: () => Date;
  readonly onQuotaIncident?: (incident: DirectLandQuotaIncident) => void;
  readonly hqDeps?: HqDeps;
  readonly generation?: number;
  readonly fencePath?: string;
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
  readonly generation?: number;
}

export interface DirectLandGitFirstFail {
  readonly ok: false;
  readonly outcome: 'gh-quota-wait' | 'refused' | 'failed' | 'requeue' | 'reguard';
  /** reguard / reguard-spent: main moved on these files of the PR since the guard main. */
  readonly movedFiles?: readonly string[];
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

  if (opts.stateRoot) {
    const row = lookupSnapshotRow(opts);
    if (row) try {
      (require('../kit/pr-facts/snapshot-meta.js') as typeof import('../kit/pr-facts/snapshot-meta.js')).preserveSnapshotMeta(opts.stateRoot, [row]);
    } catch (e) {
      (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('land.snapshot-meta', 'preserve-failed', { pr: opts.pr, error: String(e) });
    }
  }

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

  // DIRECT-LAND-GRAPH-UNIFY: inside the merge lock — the head is pinned (meta: ls-remote == expected head, else refused above) and main
  // may have moved since the guards measured it. Moved on none of this PR's files = the guards still hold → merge. Moved on its files →
  // guards again (≤ reguardMax), then HOLD — never a merge on a main the guards did not see touch these files.
  if (opts.guardMain) {
    const git = opts.git ?? defaultDirectLandGit;
    const guardMain = opts.guardMain.toLowerCase();
    let moved: string[] | null = [];
    if (guardMain !== meta.mainSha) {
      const names = (args: string[]) => { const r = git(opts.repo, args, opts.timeoutMs ?? 60_000); return r.ok ? r.stdout.split('\n').map(l => l.trim()).filter(Boolean) : null; };
      // --no-renames: a rename is its old ⊕ new path (main touching the old path of a file the PR renamed is a move on its files)
      const d = names(['diff', '--name-only', '--no-renames', `${guardMain}..${meta.mainSha}`]);
      // the PR's files as the guards saw them (guard main) ⊕ now — main writing a PR file to the PR's own content drops it from the
      // current diff, yet the guards measured the other main (review #45166 MF1).
      const atGuard = names(['diff', '--name-only', '--no-renames', `${guardMain}...${meta.head}`]);
      const own = new Set([...meta.diffFiles, ...(atGuard ?? [])]);
      moved = d && atGuard ? d.filter(f => own.has(f)) : null;
    }
    if (moved === null || moved.length) {
      const files = moved ?? [];
      const visit = opts.visit ?? 1; const max = opts.reguardMax ?? 0;
      // TRAIN-MAIN-MOVED-ELSEWHERE (12-24 #53474: GREEN 07:22:00, put back at the merge 07:27:04 since main had moved at all; the hand line, a few lines
      // up, asked where). A PR of the train merges too when main moved on none of its files. When it did, the train measures it again, not these guards.
      const spent = !!opts.fromTrain || visit > max;
      return {
        ok: false, outcome: spent ? 'requeue' : 'reguard', pr: opts.pr, head: meta.head, movedFiles: files,
        reason: moved === null
          ? `HOLD main ${guardMain.slice(0, 12)}..${meta.mainSha.slice(0, 12)} unreadable — requeue`
          : opts.fromTrain ? `HOLD main advanced on this PR's files after train verification (${files.slice(0, 5).join(' ')}). Rebuild on the new tip.`
          : spent ? `HOLD reguard limit ${max} — main kept moving on this PR's files (${files.slice(0, 5).join(' ')})`
            : `REGUARD main ${guardMain.slice(0, 12)}→${meta.mainSha.slice(0, 12)} moved on ${files.length} file(s) of this PR (${files.slice(0, 5).join(' ')}) — guards again (${visit}/${max})`,
        ghCalls: 0, ghCommands,
      };
    }
  }

  const runGhWrite = (step: string, args: readonly string[]): { ok: true; generation?: number } | { ok: false; fail: DirectLandGitFirstFail } => {
    let reason: string | undefined;
    let leaseGeneration: number | undefined;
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
        } else {
          leaseGeneration = after.record!.generation;
        }
      }
    } catch {
      reason = 'Direct landing requires a valid headquarters lease.';
    }
    if (!reason) {
      const writeGeneration = opts.generation !== undefined ? opts.generation : leaseGeneration;
      if (opts.generation !== undefined && leaseGeneration !== undefined && opts.generation < leaseGeneration) {
        reason = `control-plane merge write rejected: stale generation ${opts.generation} < latest ${leaseGeneration}`;
      } else if (opts.generation !== undefined || opts.fencePath || (opts.stateRoot && existsSync(controlPlaneFencePath(opts.stateRoot)))) {
        const fenced = fenceControlPlaneWrite({
          kind: 'merge',
          generation: writeGeneration,
          stateRoot: opts.stateRoot,
          fencePath: opts.fencePath,
          hqDeps: opts.hqDeps,
        });
        if (!fenced.ok) reason = fenced.reason;
        else leaseGeneration = fenced.generation;
      }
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
    if (res.ok) return { ok: true, ...(leaseGeneration !== undefined ? { generation: leaseGeneration } : {}) };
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

  // the same list as the squash-message node
  const names = (opts.stateRoot && readNames(join(opts.stateRoot, 'land-graph', 'customer-names.txt'))) || [];
  const lane = opts.fromTrain === undefined ? undefined : opts.fromTrain ? 'train' : 'direct';
  const prBody = opts.prBody ?? meta.body;
  const title = scanForNames({ title: meta.title, added: [] }, names).length ? 'Pull request' : meta.title;
  const subject = opts.subject || (title ? `${title.replace(/\s+\(#\d+\)\s*$/u, '')} (#${meta.pr})` : '');
  const squashBody = opts.body ?? trainSquashMessage({ number: meta.pr, title: meta.title, body: prBody }, names).body;
  const attributionBody = [prBody, meta.commitBody].filter((v, i, a) => Boolean(v) && a.indexOf(v) === i).join('\n');
  const body = withLandingTrailers(squashBody, { ...meta, body: attributionBody }, lane,
    value => scanForNames({ title: value, added: [] }, names).length === 0);
  const merge = runGhWrite('pr-merge', ['pr', 'merge', String(opts.pr), '--squash', '--match-head-commit', meta.head,
    ...(subject ? ['--subject', subject] : []), '--body', body]);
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
    ...(merge.generation !== undefined ? { generation: merge.generation } : {}),
  };
}

/** GUARDS-ASK-ONCE (12-28: three guards of one landing each fetched main and the head of the PR anew, 6 of 9 s every time): what base-main read of this
 *  very head is noted in the folder of the run, and the guards after it read the note. No note, or one of another PR or head = git is asked. The merge under
 *  the lock never reads it. */
function notedMeta(file: string, pr: number, head: string): PrGitMetaResult | undefined {
  try {
    const row = JSON.parse(readFileSync(file, 'utf8')) as PrGitMetaResult;
    return row.ok === true && row.pr === pr && row.head === head && typeof row.title === 'string' && typeof row.body === 'string' ? row : undefined;
  } catch { return undefined; }   // not written yet, or cut short: asked as before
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
  let stateRoot = process.env.OPS_STATE_ROOT || (() => { try { return effectiveInstanceRoot(); } catch { return ''; } })();
  let slug: string | null = (process.env.GH_REPO ?? '').trim() || 'joosung80/elanous-agent';
  let bodyOut = '';
  let readyIfDraft = false;
  let jsonOut = false;
  let subject = ''; let bodyFile = ''; let guardMain = ''; let visit = 1; let titleOut = ''; let note = ''; let noted = '';

  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo' && argv[i + 1]) { repo = argv[++i]!; continue; }
    if (a === '--state-root' && argv[i + 1]) { stateRoot = argv[++i]!; continue; }
    if (a === '--slug' && argv[i + 1]) { slug = argv[++i]!; continue; }
    if (a === '--body-out' && argv[i + 1]) { bodyOut = argv[++i]!; continue; }
    if (a === '--ready-if-draft') { readyIfDraft = true; continue; }
    if (a === '--json') { jsonOut = true; continue; }
    if (a === '--subject-file' && argv[i + 1]) { subject = readFileSync(argv[++i]!, 'utf8').trim(); continue; }
    if (a === '--note' && argv[i + 1]) { note = argv[++i]!; continue; }
    if (a === '--noted' && argv[i + 1]) { noted = argv[++i]!; continue; }
    if (a === '--title-out' && argv[i + 1]) { titleOut = argv[++i]!; continue; }
    if (a === '--body-file' && argv[i + 1]) { bodyFile = argv[++i]!; continue; }
    if (a === '--guard-main' && argv[i + 1]) { guardMain = argv[++i]!; continue; }
    if (a === '--visit' && argv[i + 1]) { visit = Number(argv[++i]); continue; }
  }
  if (guardMain && !sha40Pattern.test(guardMain)) { process.stderr.write(`invalid --guard-main ${guardMain}\n`); return 2; }

  if (sub === 'meta') {
    if (note) rmSync(note, { force: true });   // a guard round that asks again leaves no older answer behind
    const res = (noted && notedMeta(noted, pr, expectedHead)) || readPrMetaViaGit({ repo, pr, expectedHead, ...(stateRoot ? { stateRoot } : {}), slug });
    if (res.ok && note) { writeFileSync(`${note}.tmp`, JSON.stringify(res), 'utf8'); renameSync(`${note}.tmp`, note); }
    if (res.ok && bodyOut) writeFileSync(bodyOut, `${res.body}\n`, 'utf8');
    // squash-message node: the snapshot title (empty = not in the snapshot → the caller asks gh once)
    if (res.ok && titleOut) writeFileSync(titleOut, res.title ? `${res.title}\n` : '', 'utf8');
    if (jsonOut) process.stdout.write(`${JSON.stringify(res)}\n`);
    else if (res.ok) process.stdout.write(`OK #${res.pr} base=${res.base}(${res.baseSource}) head=${res.head.slice(0, 12)} mergeBase=${res.mergeBase.slice(0, 12)} files=${res.diffFiles.length} ghCalls=0\n`);
    else process.stderr.write(`${res.hold ? `HOLD cannot lock ref — requeue: ${res.why}` : res.why}\n`);
    if (res.ok) return 0;
    if (res.hold) return GOVERNOR_EXIT; // PREFLIGHT-FETCH-LOCK: persistent lock → rc 75, never refuse (rc 3).
    // DIRECT-LAND-GRAPH-UNIFY: head moved = 9 (the graph's base-main node maps it to the old chain's «STOP merge» · requeue)
    return res.code === 'base-not-main' ? 4 : res.code === 'head-mismatch' ? 9 : 3;
  }

  const runDir = process.env.OPS_RUN_DIR;
  const prBody = runDir ? readStagedLandingPrBody(runDir) : undefined;
  const res = executeDirectLandGitFirst({ repo, pr, expectedHead, ...(stateRoot ? { stateRoot } : {}), slug, readyIfDraft,
    ...(prBody ? { prBody } : {}),
    fromTrain: Boolean(process.env.OPS_IN_BATCH_RECEIPT || process.env.LAND_BATCH_RECEIPT),
    ...(subject ? { subject } : {}), ...(bodyFile ? { body: readFileSync(bodyFile, 'utf8').trim() } : {}),
    ...(guardMain ? { guardMain, visit: Number.isInteger(visit) && visit > 0 ? visit : 1, reguardMax: landReguardMax() } : {}) });
  if (jsonOut) process.stdout.write(`${JSON.stringify(res)}\n`);
  else if (res.ok) process.stdout.write(`LANDED #${res.pr} head=${res.head.slice(0, 12)} ghCalls=${res.ghCalls}\n`);
  else process.stderr.write(`${res.outcome}: ${res.reason}\n`);
  return directLandMergeExit(res);
}

/** The merge sub-command's exit code (the graph merge node's edge): 0 landed · 76 guard again · 75 HOLD (requeue · gh quota) · 7 STOP. */
export function directLandMergeExit(res: DirectLandGitFirstResult): number {
  if (res.ok) return 0;
  if (res.outcome === 'requeue' || res.outcome === 'gh-quota-wait') return GOVERNOR_EXIT;
  if (res.outcome === 'reguard') return REGUARD_EXIT;
  return 7;
}

/** DIRECT-LAND-GRAPH-UNIFY: merge rc «main moved on this PR's files since the guard main — guard again» (graph partial_rc → fetch-main). */
export const REGUARD_EXIT = 76;

/** land.reguard_max of graphs/policies/land-train.yaml, bounded by the graph itself: the merge node (ops.rights.nodes) can be visited
 *  max_visits times, so at most max_visits − 1 reguards fit — a larger policy value never runs the loop into the runner's budget
 *  (review #45166 r3 · the bound is read from the YAML, not a TS constant). Unreadable = 0 (no reguard: HOLD at once). */
export function landReguardMax(repoRoot = join(import.meta.dir, '..', '..')): number {
  try {
    const { parseLandTrainPolicy } = require('../land-graph/train/plan.js') as typeof import('../land-graph/train/plan.js');
    const { parse } = require('yaml') as typeof import('yaml');
    const policy = parseLandTrainPolicy(readFileSync(join(repoRoot, 'graphs', 'policies', 'land-train.yaml'), 'utf8')).land?.reguardMax ?? 0;
    const g = readGraphFile(join(repoRoot, 'graphs', 'ops', 'direct-land.yaml')) as { ops?: { rights?: { nodes?: Record<string, unknown> } }; nodes?: Array<{ node_id: string; max_visits?: number }> };
    const mergeNode = Object.keys(g.ops?.rights?.nodes ?? {})[0];
    const visits = g.nodes?.find(n => n.node_id === mergeNode)?.max_visits ?? 1;
    return Math.max(0, Math.min(policy, visits - 1));
  } catch { return 0; }
}

if (import.meta.main) {
  process.exitCode = runCli(process.argv.slice(2));
}
