import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { takeHostSeat } from '../kit/resource-facts/host-seat.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shellQuote } from '../kit/fleet-conductor/index.js';
import { collectChild } from './subagent-overflow-ssh.js';
import { canaryPolicy as policy, type CanaryPublication } from '../kit/pr-steward/fleet-canary.js';
import { contractDocumentBlock } from '../kit/goal-contract/index.js';
import { runGitCommand } from '../git-fs/runner.js';
import { liveGhGovernor, runGhCliWithResult } from '../git-fs/gh-cli.js';
import { activeCooldown, classifyGhCall, detectRateLimit } from '../kit/gh-governor/index.js';
import { railLeaveOut } from '../kit/stage-ledger/rail-world-install.js';
import { hqInstalled, projectRail, readRailRows } from '../kit/stage-ledger/rail.js';
import { eligibility, newWorkHold, resourceFacts, type ResourceFacts } from '../kit/resource-facts/index.js';
import { capacityRouteOrder, loadCapacityPolicy } from '../kit/resource-facts/capacity.js';
import { raise, readIncidents, resolve, type IncidentIo } from '../kit/incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../kit/incident/live.js';
import { batchHostFromFact, loadFleetConductorPolicy } from '../kit/fleet-conductor/graph-nodes.js';
import { landingPolicy } from '../loops/rail-landing-policy.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import { batchSlots, liveBatchHost, loadFleetBatchPolicy, runFleetBatch } from './fleet-batch.js';
import { probeBatchPolicy } from './fleet-batch-capacity.js';
import { queueWork } from '../kit/compute-grant/spot-work.js';
import { harvestGateway } from '../kit/fleet-conductor/spot-harvest.js';
import { liveBatchRemote, type LiveBatchRemoteSeams } from './fleet-batch-remote.js';
import { classifyCapsuleStage, type CapsuleCode } from './capsule-stage.js';
import { canaryTrail } from './fleet-canary-trail.js';
import { bulkHeld, canaryLedger, queueCanary, installingHosts, hostKey } from './fleet-canary-ledger.js';
import { holdCanaryProbe } from './canary-probe-hold.js';
import { loadOpsRegistry, opsNumber } from '../kit/ops-values/reader.js';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';

// Redact before selecting or shortening output, so a cut never leaves part of a credential visible.
function refusalDetail(stderr: string, stdout = ''): string {
  const lines = redactSecretText(stderr || stdout).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const last = lines.at(-1);
  const remote = lines.find(line => line.startsWith('remote:'));
  return [remote && remote !== last ? remote : '', last ?? 'no output'].filter(Boolean).join(' · ');
}

export type CanaryHost = { repo: string; seams?: LiveBatchRemoteSeams; gh?: (args: string[], publication?: CanaryPublication) => string };
// canaryPolicy = policy YAML source for sim mutants (FLEET-CANARY-ONE-PROBE) · live reads graphs/policies/fleet-canary.yaml.
/** CANARY-SUBAGENT-RUNS-A-TEST: on 12-23 every subagent of a new build could write no temporary file, so none could run a test, and the canary was
 *  green. This probe's file is written by its test, after a round through a temporary folder: a body that cannot run it has nothing to deliver. */
export const testMark = (suffix: string) => createHash('sha256').update(suffix + ' went through a temporary file').digest('hex');
export const markingTest = (suffix: string, file: string) => `import {test, expect} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
test('probe', async () => {
  const path = mkdtempSync(tmpdir() + '/canary-') + '/mark';
  writeFileSync(path, '${suffix} went through a temporary file');
  await Bun.write('${file}', createHash('sha256').update(readFileSync(path)).digest('hex') + '\\n');
  expect(await Bun.file('${file}').text()).toHaveLength(65);
});
`;
export type Ports = { sweepDevice?: CanaryHost; mail?: (key: string, to: string, body: string) => unknown; sleep?: (ms: number) => Promise<void>; facts?: ResourceFacts; incident?: IncidentIo; device?: (host: string) => CanaryHost;
  canaryPolicy?: string; observed?: (done: Promise<void>) => void;
  /** Starts `eln rail canary-observe <installSha> <host> <n>` on its own (live default: a detached process). */
  observe?: (args: string[]) => Promise<void>;
  /** Timeout for the per-server `eln --version` check beside a test file (default 20 s). */
  elnVersionTimeoutMs?: number;
  /** The next install is due (live default: nextInstallDue), asked every 20 ms by a test and every minute otherwise. */
  nextDue?: () => boolean };

/** One GitHub call of a probe. A call held by GitHub's limit carries `retryAfterMs`: nothing was created, so it can be made again. */
export function canaryGh(repo: string, timeoutMs: number, args: string[], canary?: CanaryPublication): string {
  const r = runGhCliWithResult(args, { cwd: repo, canary, timeoutMs });
  if (r.ok) return r.stdout.toString().trim();
  const governor = liveGhGovernor(), cool = governor && activeCooldown(governor, classifyGhCall(args).kind === 'rest' ? 'rest' : 'graphql'), stderr = r.stderr.toString(), now = Date.now();
  const error = Error('PR ' + (args[1] === 'close' ? 'close' : 'open') + ' failed: ' + refusalDetail(stderr, r.stdout.toString()));
  // Another caller's cooldown says nothing about this answer: only a held call or GitHub's own limit text is worth another try.
  if (!r.refused && !detectRateLimit(stderr)) throw error;
  // The burst limit sets the shared cooldown. An empty hourly quota has its own reset. Neither known: ask again in a minute.
  const quota = governor?.rateWindow?.()?.[classifyGhCall(args).kind === 'rest' ? 'core' : 'graphql'];
  const until = cool ? cool.until : quota && quota.remaining <= 0 ? quota.reset * 1000 : now;
  throw Object.assign(error, { retryAfterMs: until > now ? until - now + 1000 : 60_000 });
}
// A result row identifies a finished probe; age comes from the remote branch's own commit, not the local ledger.
// Refuse ambiguous rows and delete with a lease so a new publication can never be removed by an old sweep.
// CANARY-SWEEP-AFTER-THE-ANSWER: 12-24 21:32 the first sweep had 196 branches, asked GitHub about each one BEFORE the probes ran, and held the
// rail's lock for 22 minutes. It runs after the answer is recorded, takes at most `SWEEP.branches` of them and ends after `SWEEP.ms`; the
// next install goes on with the rest.
export const SWEEP = { branches: 20, ms: 60_000 };
function sweepCanaryDrafts(root: string, ports: Ports) {
  const end = Date.now() + SWEEP.ms, left = () => {
    const ms = end - Date.now();
    if (ms <= 0) throw Error('Canary sweep: time is over');
    return ms;
  };
  const ship = loadFleetConductorPolicy().ship, device = ports.sweepDevice;
  const repo = device?.repo ?? ship.cwd.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
  const call = device?.gh ?? ((args: string[]) => canaryGh(repo, Math.min(ship.timeoutSec * 1000, left()), args));
  const db = canaryLedger(root);
  const token = randomUUID(), lock = 'canary-drafts-sweep';
  const leaseMs = Math.max(10 * 60_000, ship.timeoutSec * 4_000);
  db.exec('CREATE TABLE IF NOT EXISTS canary_sweep_owner (id TEXT PRIMARY KEY, token TEXT, until INTEGER)');
  const now = Date.now();
  const acquire = db.query(`INSERT INTO canary_sweep_owner VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET token=excluded.token, until=excluded.until
    WHERE canary_sweep_owner.until<=?`).run(lock, token, now + leaseMs, now).changes;
  if (!acquire) { db.close(); return; }
  const own = () => {
    const at = Date.now();
    if (!db.query('UPDATE canary_sweep_owner SET until=? WHERE id=? AND token=? AND until>?').run(at + leaseMs, lock, token, at).changes)
      throw Error('Canary sweep lease lost');
  };
  try {
    const candidates = new Map<string, { goal: string; pr: number | null }>(), ambiguous = new Set<string>();
    // A branch is made after its install: one of the last day needs no question.
    const young = new Set((db.query('SELECT installSha, at FROM installs').values() as [string, string][]).filter(r => Date.now() - Date.parse(r[1]) <= 86_400_000).map(r => r[0]));
    for (const [installSha, goal, json] of db.query('SELECT installSha, goal, row FROM results').values() as [string, string, string][]) {
      let row: { installSha?: unknown; goal?: unknown; pr?: unknown };
      try { row = JSON.parse(json); } catch { continue; }
      if (!row || !/^[a-f0-9]{40}$/.test(installSha) || row.installSha !== installSha || row.goal !== goal) continue;
      const match = /^(implement|repair)-([a-f0-9]{12})-([123])$/.exec(goal);
      if (!match || match[2] !== installSha.slice(0, 12) || (match[1] === 'implement') !== (match[3] === '1')) continue;
      const branch = policy(ports.canaryPolicy).prefix + match[2] + '-' + match[3];
      if (row.pr !== null && (!Number.isSafeInteger(row.pr) || (row.pr as number) <= 0)) continue;
      if (young.has(installSha) || ambiguous.has(branch)) continue;
      if (candidates.has(branch)) { candidates.delete(branch); ambiguous.add(branch); continue; }
      candidates.set(branch, { goal, pr: row.pr as number | null });
    }
    if (!candidates.size) return;
    const git = (args: string[]) => {
      own();
      const r = runGitCommand(repo, args, { timeout: Math.min(ship.timeoutSec * 1000, left()), env: { ...process.env, GIT_SSH_COMMAND: ship.gitSsh } });
      if (r.status !== 0) throw Error('Canary sweep git failed: ' + r.stderr.slice(-200));
      return r.stdout.trim();
    };
    // One question for all branches, one fetch for the chosen ones, one push for all deletions.
    const prefix = 'refs/heads/' + policy(ports.canaryPolicy).prefix, heads = new Map<string, string>();
    for (const line of git(['ls-remote', '--heads', ship.remote, prefix + '*']).split('\n').filter(Boolean)) {
      const match = /^([a-f0-9]{40})\s+refs\/heads\/(\S+)$/.exec(line);
      if (!match) throw Error('Canary sweep: invalid remote ref');
      heads.set(match[2]!, match[1]!);
    }
    // Another start each time, so branches that must stay never hide the others. Drafts whose branch is already gone come last.
    const some = (list: string[], n: number) => { const from = list.length > n ? Math.floor(Math.random() * list.length) : 0; return [...list.slice(from), ...list.slice(0, from)].slice(0, n); };
    const all = [...candidates.keys()], present = some(all.filter(b => heads.has(b)), SWEEP.branches);
    const chosen = [...present, ...some(all.filter(b => !heads.has(b)), SWEEP.branches - present.length)];
    const dates = new Map<string, number>();
    if (present.length) {
      const shas = [...new Set(present.map(b => heads.get(b)!))];
      git(['fetch', '--no-tags', '--no-write-fetch-head', ship.remote, ...shas]);
      for (const line of git(['show', '-s', '--format=%H %cI', ...shas]).split('\n')) { const [sha, at] = line.split(' '); dates.set(sha!, Date.parse(at ?? '')); }
    }
    const gone: string[] = [];
    try {
      for (const branch of chosen) {
        // Half of the time is for the push.
        if (left() < SWEEP.ms / 2) break;
        const result = candidates.get(branch)!, head = heads.get(branch), at = head ? dates.get(head) ?? NaN : 0;
        if (!Number.isFinite(at) || Date.now() - at <= 86_400_000) continue;
        own();
        const answer = call(['pr', 'list', '--head', branch, '--state', 'open', '--limit', '100', '--json', 'number,title,isDraft,isCrossRepository,headRefName,headRefOid,createdAt']);
        const prs: unknown = JSON.parse(answer);
        if (!Array.isArray(prs) || prs.length >= 100) throw Error('Canary sweep: incomplete PR list');
        // Never delete a branch with an unrelated, changed, or ambiguous open PR.
        if (prs.some(p => !p || p.isDraft !== true || p.isCrossRepository !== false || p.headRefName !== branch || (head && p.headRefOid !== head) || p.title !== 'Fleet canary ' + result.goal || p.number !== result.pr || !Number.isFinite(Date.parse(p.createdAt)) || Date.now() - Date.parse(p.createdAt) <= 86_400_000)) continue;
        for (const pr of prs) { own(); call(['pr', 'close', String(pr.number)]); }
        if (head) gone.push(branch);
      }
    } finally {
      // The lease on each ref: a branch that moved since the question stays.
      if (gone.length) git(['push', ...gone.map(b => `--force-with-lease=refs/heads/${b}:${heads.get(b)}`), ship.remote, ...gone.map(b => ':refs/heads/' + b)]);
    }
  } finally {
    try { db.query('DELETE FROM canary_sweep_owner WHERE id=? AND token=?').run(lock, token); }
    finally { db.close(); }
  }
}

/** Clean up old canary drafts. Never fails and never comes before the answer of the canary. */
export function tidyCanaryDrafts(root: string, ports: Ports = {}): void {
  if (ports.device && !ports.sweepDevice) return;
  try { sweepCanaryDrafts(root, ports); }
  catch (error) { debug.log('worker.fleet-canary', 'sweep-failed', { error: String(error) }); }
}

const unavailable = async (): Promise<never> => { throw Error('Remote placement required'); };

function hostHasSlots(h: ResourceFacts['hosts'][number], batchPolicy = loadFleetBatchPolicy()): boolean {
  if (typeof h.ncpu === 'number' && Number.isFinite(h.ncpu) && h.ncpu <= 0) return false;
  const cap = batchHostFromFact(h);
  if (cap) return batchSlots(cap, batchPolicy).slots > 0;
  if (typeof h.ncpu === 'number' && Number.isFinite(h.ncpu) && typeof h.load1 === 'number' && Number.isFinite(h.load1)) {
    return batchSlots({ hostname: h.host, cpus: h.ncpu, load1: h.load1, freeRamMb: Number.MAX_SAFE_INTEGER, totalRamMb: null }, batchPolicy).slots > 0;
  }
  return true;
}

const ELN_BESIDE_TEST_SCRIPT = ': canary.test.ts; eln --version; rc=$?; exit $rc';
const ELN_BESIDE_TEST_UNMEASURED = 'canary/eln-unmeasured';

async function checkElnBesideTest(host: string, seams: LiveBatchRemoteSeams | undefined, signal: AbortSignal, timeoutMs = 20_000):
  Promise<{ ok: true } | { ok: false; unmeasured: true; detail: string } | { ok: false; unmeasured: false; code: CapsuleCode; detail: string }> {
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host)) {
    return { ok: false, unmeasured: true, detail: `not measured: invalid canary host ${host}` };
  }
  const argv = ['-T', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${Math.min(10, Math.max(1, Math.ceil(timeoutMs / 1000)))}`,
    '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=1', host, `bash -lc ${shellQuote(ELN_BESIDE_TEST_SCRIPT)}`];
  try {
    const child = seams?.exec ? seams.exec(argv, signal) : spawn('ssh', argv, { stdio: ['pipe', 'pipe', 'pipe'], signal });
    const r = await collectChild(child, null, { timeoutMs, capBytes: 64 * 1024, stop: signal, keepStdin: true });
    if (r.code === 0 && r.stdout.trim().length > 0) return { ok: true };
    const out = redactSecretText(r.stderr || r.stdout).split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? 'no output';
    // Unreachable (ssh exit 255) or timed out / killed (code null): exclude from measurement.
    if (r.code === null || r.code === 255) {
      return { ok: false, unmeasured: true, detail: `not measured: eln --version beside a test file did not answer (${r.code === null ? 'timeout' : 'ssh 255'}: ${out})` };
    }
    if (r.code === 127 && /command not found/i.test(r.stderr)) {
      return { ok: false, unmeasured: false, code: classifyCapsuleStage(r.stderr), detail: out };
    }
    return { ok: false, unmeasured: false,
      code: classifyCapsuleStage('launch/eln-version-refused'),
      detail: `eln --version beside a test file refused (exit ${r.code}): ${out}` };
  } catch (error) {
    return { ok: false, unmeasured: true, detail: `not measured: eln --version beside a test file did not answer (${refusalDetail(String(error))})` };
  }
}

async function probe(root: string, installSha: string, host: string, spot: boolean, template: ReturnType<typeof policy>['goals'][number], n: number,
  file: string, prefix: string, facts: ResourceFacts, ports: Ports, lateMs = 0, renew: () => boolean = () => true, giveWay?: () => boolean) {
  const p = policy(ports.canaryPolicy);
  const until = Date.now() + (loadFleetBatchPolicy().goalTimeoutMin + p.prWaitMin + p.observeMin) * 60_000;
  const release = holdCanaryProbe(root, host, until);
  try { return await probeWithHold(installSha, host, spot, template, n, file, prefix, facts, ports, lateMs, renew, giveWay); }
  finally { release(); }
}

async function probeWithHold(installSha: string, host: string, spot: boolean, template: ReturnType<typeof policy>['goals'][number], n: number,
  file: string, prefix: string, facts: ResourceFacts, ports: Ports, lateMs = 0, renew: () => boolean = () => true, giveWay?: () => boolean) {
  const start = Date.now(), suffix = installSha.slice(0, 12) + '-' + n, stop = new AbortController();
  const branch = prefix + suffix, goal = template.kind + '-' + suffix, byTest = template.body === 'subagent';
  const want = (byTest ? testMark(suffix) : suffix) + '\n';
  let sha: string | null = null, pr: number | undefined, detail = '', resumed = false;
  let unmeasuredResult: { reason: string; detail: string } | undefined;
  let code: CapsuleCode = classifyCapsuleStage('failed before receipt');
  let dir: string | undefined, seams: LiveBatchRemoteSeams | undefined;
  let close: (() => Promise<unknown>) | undefined;
  let prWait = policy(ports.canaryPolicy).prWaitMin * 60_000;
  async function execute() {
    dir = mkdtempSync(join(tmpdir(), 'fleet-canary-'));
    const index = join(dir, 'index');
    const device = ports.device?.(host);
    seams = device?.seams;
    const elnCheck = await checkElnBesideTest(host, seams, stop.signal, ports.elnVersionTimeoutMs);
    if (!elnCheck.ok) {
      if (elnCheck.unmeasured) {
        unmeasuredResult = { reason: ELN_BESIDE_TEST_UNMEASURED, detail: elnCheck.detail };
      } else {
        code = elnCheck.code;
        detail = elnCheck.detail;
      }
      return;
    }
    const conductor = device?.seams?.policy ?? loadFleetConductorPolicy();
    const { ship, placement } = conductor;
    const repo = device?.repo ?? ship.cwd.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
    // Each call can take minutes on top of the work, so each starts with a whole lease. A harvest that lost it publishes nothing more.
    const own = () => { if (!renew()) throw Error('Canary harvest lease lost for ' + installSha); };
    const git = (args: string[], input?: string) => {
      own();
      const r = runGitCommand(repo, args, { input, timeout: ship.timeoutSec * 1000,
        env: { ...process.env, GIT_INDEX_FILE: index, GIT_SSH_COMMAND: ship.gitSsh } });
      if (r.status !== 0) {
        const why = args[0] === 'push' ? 'push failed' : ['fetch','ls-remote'].includes(args[0]!) ? 'HQ ship failed' : 'git commit failed';
        throw Error(why + ': ' + refusalDetail(r.stderr, r.stdout));
      }
      return args.includes('-z') ? r.stdout : r.stdout.trim();
    };
    const tryGit = (args: string[]) => {
      own();
      const r = runGitCommand(repo, args, { timeout: ship.timeoutSec * 1000,
        env: { ...process.env, GIT_INDEX_FILE: index, GIT_SSH_COMMAND: ship.gitSsh } });
      return r.status === 0 ? r.stdout.trim() : null;
    };
    const headMismatch = (check: string, fields: Record<string, string>) => {
      const info = Object.entries(fields)
        .map(([k, v]) => `${k}=${redactSecretText(v.replace(/\s+/g, ' ').trim()) || 'none'}`)
        .join(' ');
      return Error(`head-mismatch [${check}] ${info}`);
    };
    const call = device?.gh ?? ((args: string[], canary?: CanaryPublication) => canaryGh(repo, ship.timeoutSec * 1000, args, canary));
    // CANARY-PR-WAITS-LIMIT: GitHub refused both PR opens of the 12-22 19:27 install and 25 min of finished work counted as «not measured».
    // The work is kept; only the call waits as long as the refusal says, at most pr_wait_min in all.
    const gh = async (args: string[], canary?: CanaryPublication) => {
      const verb = args[1] === 'close' ? 'close' : 'open';
      for (;;) {
        if (stop.signal.aborted && verb === 'open') throw Error('PR open failed: the observing canary is late'); // no draft any more
        if (verb === 'open') own();
        try { return call(args, canary); } catch (error) {
          let wait = (error as { retryAfterMs?: number }).retryAfterMs ?? 0;
          if (wait <= 0) throw error;
          if (wait > prWait) throw Object.assign(Error('PR ' + verb + ' failed: not measured, GitHub\'s limit outlasted the wait. ' + String(error)), { retryAfterMs: wait });
          prWait -= wait;
          for (; wait > 0 && !(stop.signal.aborted && verb === 'open'); wait -= 5000) {
            if (verb === 'open') own();
            await (ports.sleep ?? Bun.sleep)(Math.min(wait, 5000));
          }
        }
      }
    };
    // Only publish the single verified blob on a private index. Never push a worker tree or its history.
    const probeTree = (parent: string, blob: string) => {
      git(['read-tree', parent]);
      git(['update-index', '--add', '--cacheinfo', '100644', blob, file]);
      // The repair gate runs the draft's focused test against the worker edit.
      if (template.kind === 'repair' && parent === installSha) {
        const test = byTest ? markingTest(suffix, file) : `import {test, expect} from 'bun:test';
test('probe', async () => expect(await Bun.file('${file}').text()).toBe('${suffix}\\n'));
`;
        git(['update-index','--add','--cacheinfo','100644',git(['hash-object','-w','--stdin'],test),file + '.test.js']);
      }
      return git(['write-tree']);
    };
    const title = 'Fleet canary ' + goal;
    const draft = async (head: string, existing = false) => {
      if (existing) {
        pr = Number(await gh(['pr','list','--head',branch,'--base',ship.base,'--state','open',
          '--json','number,headRefOid,isDraft,isCrossRepository','--jq',
          `.[] | select(.isDraft and (.isCrossRepository | not) and .headRefOid == "${head}") | .number`]));
      }
      if (!pr) {
        const url = await gh(['pr','create','--draft','--base',ship.base,'--head',branch,'--title',title,'--body','Disposable fleet probe. Do not merge.'],
          { installSha, head, remote: ship.remote, base: ship.base, git });
        pr = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
        if (!pr) throw Error('PR open failed');
      }
      close = () => gh(['pr','close',String(pr)]);
    };
    const publish = async (parent: string, blob: string) => {
      const head = git(['commit-tree', probeTree(parent,blob), '-p', parent, '-m', title]);
      git(['push', ship.remote, head + ':refs/heads/' + branch]);
      if (!pr) await draft(head);
      return head;
    };
    git(['fetch','--no-tags','--no-write-fetch-head',ship.remote,installSha]);
    const existing = git(['ls-remote','--heads',ship.remote,'refs/heads/' + branch]).split('\t')[0];
    const pending = template.kind === 'repair' ? git(['hash-object','-w','--stdin'], 'pending\n') : null;
    let base = installSha;
    if (existing) {
      // A killed harvest can leave a pending draft or the final verified marker.
      // Rebuild the exact trees and check every parent, including the full install SHA.
      git(['fetch','--no-tags','--no-write-fetch-head',ship.remote,existing]);
      const commitMeta = (commit: string) => {
        const out = tryGit(['show', '-s', '--format=%P%n%T%n%B', commit]);
        if (!out) return null;
        const [parent = '', tree = '', ...body] = out.split('\n');
        return { parent, tree, body: body.join('\n').trim() };
      };
      const matches = (commit: string, parent: string, blob: string) => {
        const expectedTree = probeTree(parent, blob);
        const meta = commitMeta(commit);
        return !!meta && meta.parent === parent && meta.tree === expectedTree && meta.body === title;
      };
      const verifyDraftCommit = (check: string, commit: string, parent: string, blob: string) => {
        const expectedTree = probeTree(parent, blob);
        const meta = commitMeta(commit);
        if (meta && meta.parent === parent && meta.tree === expectedTree && meta.body === title) return;
        const observedBlob = tryGit(['rev-parse', `${commit}:${file}`]) ?? 'missing';
        throw headMismatch(check, {
          commit,
          expectedParent: parent,
          observedParent: meta?.parent ?? 'missing',
          expectedTree,
          observedTree: meta?.tree ?? 'missing',
          expectedBlob: blob,
          observedBlob,
          ...(meta && meta.body !== title ? { expectedTitle: title, observedTitle: meta.body } : {}),
        });
      };
      if (pending && matches(existing,installSha,pending)) {
        base = existing;
        await draft(existing, true);
      } else {
        if (pending) {
          base = git(['show','-s','--format=%P',existing]);
          if (!/^[a-f0-9]{40}$/.test(base)) {
            throw headMismatch('existing-draft-pending-parent-format', {
              commit: existing,
              expectedParent: '40-hex',
              observedParent: base || 'none',
            });
          }
          verifyDraftCommit('existing-draft-pending-parent', base, installSha, pending);
        }
        verifyDraftCommit('existing-draft-verified-commit', existing, base, git(['hash-object','-w','--stdin'],want));
        await draft(existing, true);
        sha = existing;
        resumed = true;
        code = classifyCapsuleStage({ state: 'done' });
        return;
      }
    } else if (pending) base = await publish(installSha,pending);
    const batch = loadFleetBatchPolicy(), local = liveBatchHost();
    const remote = liveBatchRemote(git(['remote','get-url',ship.remote]), batch.goalTimeoutMin * 60_000,
      { ...device?.seams, policy: conductor }, { repo, facts, runId: goal, harvestAtHq: true, implementBase: pr ? undefined : installSha, onProgress });
    const proof = { kind: 'sim', ref: 'supervisors/GOAL-FLEET-CANARY-AFTER-RAIL-PROOF', status: 'exists' } as const;
    // On 12-23 the review of a right repair asked to delete the test the draft was opened with. The body did, and no later round could pass.
    const given = template.kind === 'repair' ? `. ${file}.test.js was in this pull request before the repair and stays as it is` : '';
    const block = contractDocumentBlock({
      contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: `${file} holds the new marker of ${suffix} and nothing else is changed${given}`, security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'A missing worker repository holds placement', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Inject a verified rail installation', proof }],
    });
    const how = byTest ? `Run \`bun test ./${file}.test.js\` once. The test itself writes ${file}. Do not write that file by hand. Commit only ${file}. `
      : `Edit only ${file} to contain exactly "${suffix}" followed by a newline. `;
    const task = { id: goal, pr, files: [file], indivisible: true, probe: true, ...(byTest ? { body: 'subagent' } : {}), goal: `${template.task} ${how}${given && given.slice(2) + '. '}Commit locally only. HQ owns ${branch}. Never push, open a PR or touch the board. This is the whole job: ${byTest ? 'run the test' : 'write the file'}, commit, stop. Do not run the scene, any ${byTest ? 'other ' : ''}test or the reproduce steps below. The gate and HQ check the result.\n\n${block}` };
    const queued = !device && queueWork({ host, kind: 'rail-canary', repo, head: base, budget: batch.goalTimeoutMin * 60_000, steps: [task] });
    let ref = ship.fetchRefPrefix + goal, expected = '';
    if (queued) {
      await queued.wait();
      if (typeof harvestGateway(repo, queued.id, host, queued.port) !== 'string') throw Error('HQ ship failed');
      ref = 'refs/spot/verified/' + queued.id;
      code = classifyCapsuleStage({ state: 'done' });
    } else {
      const result = await runFleetBatch({ policy: batch, sleep: ports.sleep, host: local, hqHost: local.hostname, hqIdentity: 'hq', kind: 'child-harness',
        remote, remoteRoom: { slots: { [host]: 1 }, skipped: [] }, fleet: { spawn: unavailable, collect: unavailable, stop: unavailable },
        goals: [task], signal: stop.signal, onProgress });
      const e = result.envelopes[0]!;
      code = classifyCapsuleStage(e);
      if (e.state === 'done') {
        const receipt = /CAPSULE_SHIP (\S+) branch=([\w./-]+) head=([a-f0-9]+)(?: original=([a-f0-9]+))?\s*$/.exec(e.summary);
        if (!receipt || receipt[1] !== goal || receipt[2]!.includes('..') || (pr && receipt[4] !== base)) throw Error('HQ ship failed');
        expected = receipt[3]!;
        git(['fetch','--no-write-fetch-head',host + ':' + placement.remoteRepo.replace(/^~\//,''),'refs/heads/' + receipt[2] + ':' + ref]);
      } else { detail = redactSecretText(e.summary).slice(-300); return; }
    }
    {
      const head = git(['rev-parse',ref]), blob = git(['hash-object','--stdin'], want);
      if (!queued && (!/^(?:[a-f0-9]{12}|[a-f0-9]{40})$/.test(expected) || !head.startsWith(expected))) {
        throw headMismatch('harvested-receipt-commit', {
          expectedCommit: expected || 'none',
          observedCommit: head,
        });
      }
      const observedBlob = tryGit(['rev-parse', `${head}:${file}`]) ?? 'missing';
      if (observedBlob !== blob) {
        throw headMismatch('harvested-probe-blob', {
          commit: head,
          path: file,
          expectedBlob: blob,
          observedBlob,
        });
      }
      if (!pr) {
        const observedParent = tryGit(['rev-parse', `${head}^`]) ?? 'missing';
        if (observedParent !== installSha) {
          throw headMismatch('harvested-parent', {
            commit: head,
            expectedParent: installSha,
            observedParent,
          });
        }
      }
      const changedPaths = git(['diff', '--name-only', base, head]).split('\n').map(s => s.trim()).filter(Boolean);
      if (changedPaths.length !== 1 || changedPaths[0] !== file) {
        throw headMismatch('harvested-changed-paths', {
          commit: head,
          base,
          expectedPaths: file,
          observedPaths: changedPaths.join(',') || 'none',
        });
      }
      if (pr && git(['ls-remote','--heads',ship.remote,'refs/heads/' + branch]).split('\t')[0] !== base) throw Error('head-moved');
      sha = await publish(base, blob);
    }
  }
  let late: ReturnType<typeof setTimeout> | undefined, isLate = false, gaveWay = false;
  let asking: ReturnType<typeof setTimeout> | undefined;
  let resolveLate: ((v: boolean) => void) | undefined;
  const pauseLate = () => { if (late) { clearTimeout(late); late = undefined; } };
  const armLate = () => {
    if (!lateMs || isLate) return;
    pauseLate();
    late = setTimeout(() => { isLate = true; resolveLate?.(true); }, lateMs);
  };
  const onProgress = (line: string) => {
    if (line.startsWith('[waiting]') || line.startsWith('slot wait on ')) pauseLate();
    else if (line.startsWith('[started]')) armLate();
  };
  try {
    const work = execute();
    if (lateMs || giveWay) {
      work.catch(() => {}); // abandoned when late
      const ask = () => { asking = setTimeout(() => { if (sha || !giveWay!()) return ask(); gaveWay = true; resolveLate?.(true); }, ports.nextDue ? 20 : 60_000); };
      if (giveWay) ask();
      isLate = await Promise.race([work.then(() => false), new Promise<boolean>(r => { resolveLate = r; })]);
      // Close the SSH channel now, before the row waits for the gating probe: the host stops the work when it closes.
      if (isLate) stop.abort(gaveWay ? 'the next install is due' : 'observing canary is late');
    } else await work;
  } catch (error) { detail = redactSecretText(String(error)); code = classifyCapsuleStage(detail); }
  finally {
    clearTimeout(late);
    clearTimeout(asking);
    try { await close?.(); } catch (error) {
      detail += String(error);
      // A draft left open by GitHub's limit says nothing about the work.
      if (!(error as { retryAfterMs?: number }).retryAfterMs) code = classifyCapsuleStage('failed before receipt');
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  if (code.stage === 'unclassified') code = classifyCapsuleStage('failed before receipt');
  const ms = Date.now() - start, trail = unmeasuredResult ? {} : isLate || !sha ? { trail: await canaryTrail(host, goal, seams) } : {};
  if (isLate && gaveWay) return { kind: 'fleet-canary', installSha, host, spot, goal, stage: 'unmeasured', reason: GAVE_WAY, owner: 'OP', sha: null, pr: pr || null,
    ms, detail: `not measured: the next install was due after ${Math.round(ms / 60_000)} min`, ...trail };
  if (isLate) return { kind: 'fleet-canary', installSha, host, spot, goal, stage: 'late', reason: 'observe/late', owner: 'OP', sha: null, pr: pr || null,
    ms, detail: `not finished after ${Math.round(lateMs / 60_000)} min`, ...trail };
  if (unmeasuredResult) return { kind: 'fleet-canary', installSha, host, spot, goal, stage: 'unmeasured', reason: unmeasuredResult.reason, owner: 'OP', sha: null, pr: pr || null,
    ms, detail: unmeasuredResult.detail, ...trail };
  // A resumed canary only checked again what an earlier run had pushed, maybe from another host.
  return { kind: 'fleet-canary', installSha, host, spot, goal, ...code, sha, pr: pr || null, ms, detail, ...trail, ...(resumed ? { resumed } : {}) };
}

/** CANARY-GIVES-WAY: a gating probe has `alone_min` to itself. After that it ends when the next install
 *  is due, and is not tried again. On 12-23 one ran 38 minutes and the next over 20, both on a server with an old main, and the repairs the
 *  fleet was waiting for could not be installed. */
const GAVE_WAY = 'canary/next-install-due';
/** Not `hold_min`: the CEO set the hold of ordinary work to 1 minute, and on 12-23 that ended a healthy canary after 4 minutes. */
export const aloneMs = (root: string) => opsNumber('fleet-canary.yaml#bulk_open.alone_min', root) * 60_000;
async function nextInstallDue(root: string, installSha: string, ports: Ports, installedAt = new Date().toISOString()): Promise<() => boolean> {
  if (ports.nextDue || ports.device) return ports.nextDue ?? (() => false);
  const alone = Date.now() + aloneMs(root);
  const [{ liveRailInputs }, { landingFacts }] = await Promise.all([import('../loops/trigger-facts.js'), import('../loops/rail-landing.js')]);
  return () => {
    if (Date.now() < alone) return false;
    try {
      const { landing, lastRailAt } = liveRailInputs(seatStateRoot(), { commit: installSha, installedAt });
      const due = landing && landingFacts(landing, new Date(), root, lastRailAt);
      return !!due?.['rail.opsAhead'] && Date.now() >= Date.parse(String(due['rail.opsDueAt']));
    } catch { return false; } // Unknown: the canary goes on.
  };
}

// CANARY-GATE-ON-IDLE-HOST (12-23 06:36): the next install waited 22 minutes for a gating probe that timed out on msb1 at load 40-50.
// The hosts a canary may run on. CANARY-ON-FASTEST-HOST (12-23 12:33): the server with the most room, an idle one with 8 cores, needed over
// 20 minutes for what others did in 6. So the one that will finish first comes first, from its own last three canaries in steps of five
// minutes; a server without one counts as average. Equal ones keep the order every placement uses, most room first.
// CANARY-ON-THE-NEW-BUILD: on 12-23 four probes ran on servers the rail had passed by, so they measured an old build. `got`: installed so far.
function canaryHosts(root: string, facts: ResourceFacts, failed: readonly { host: string }[] = [], got?: readonly string[]) {
  const fenced = installingHosts(root), out = new Set(railLeaveOut(root).map(hostKey)), has = got && new Set(got.map(hostKey));
  const able = facts.hosts.filter(h => !fenced.has(hostKey(h.host)) && !out.has(hostKey(h.host)) && (!has || has.has(hostKey(h.host))) && h.source === 'ledger' && !h.hq && h.health === 'healthy' &&
    !failed.some(f => f.host === h.host) && !newWorkHold(h.host, facts) && eligibility(h,'hand-placement',undefined,undefined,undefined,{ stateRoot: root }).ok).sort((a,b) => a.priority - b.priority);
  const order = capacityRouteOrder(able, loadCapacityPolicy(undefined, { stateRoot: root }), Date.now());
  const at = new Map(order.map((host,i) => [host,i]));
  const took = canaryMinutes(root), step = (h: string) => Math.round((took.get(hostKey(h)) ?? took.get('') ?? 0) / 5);
  return [...new Map(able.map(h => [hostKey(h.host), h])).values()].sort((a,b) => step(a.host) - step(b.host) || at.get(a.host)! - at.get(b.host)!);
}

/** Median minutes of each host's last three canaries that ended or ran out of time ('' = of all hosts). A resumed one measured nothing. */
function canaryMinutes(root: string): Map<string, number> {
  const db = canaryLedger(root), by = new Map<string, number[]>();
  try {
    for (const [json] of db.query('SELECT row FROM results ORDER BY rowid DESC').values() as [string][]) {
      const r = JSON.parse(json) as { host?: string; stage?: string; reason?: string; ms?: number; resumed?: boolean };
      if (!r.host || !r.ms || r.resumed || !(r.stage === 'late' || r.reason === 'ok')) continue;
      const own = by.get(hostKey(r.host)) ?? [];
      if (own.length < 3) by.set(hostKey(r.host), [...own, r.ms / 60_000]);
    }
  } finally { db.close(); }
  const middle = (v: number[]) => (v.sort((a,b) => a - b)[(v.length - 1) >> 1]! + v[v.length >> 1]!) / 2;
  const all = [...by.values()].flat();
  return new Map([...[...by].map(([h, v]) => [h, middle(v)] as const), ...(all.length ? [['', middle(all)] as const] : [])]);
}

/** The hosts with free cores. When every one is busy, the gating probe still goes to one with the memory for it (RAIL-CANARY-SHORT). */
function roomFor(hosts: ResourceFacts['hosts'], batchPolicy: ReturnType<typeof loadFleetBatchPolicy>) {
  const free = hosts.filter(h => hostHasSlots(h, batchPolicy));
  return { free: !!free.length, hosts: free.length ? free : hosts.filter(h => hostHasSlots(h, probeBatchPolicy(batchPolicy, [{ probe: true }]))) };
}

/** The probe an install waits for gets its host to itself while it asks for a slot and starts: 12-23 it stood in line behind tests for 7 minutes. */
async function seated<T>(root: string, host: string, run: () => Promise<T>): Promise<T> {
  const leave = takeHostSeat(root, 'canary', host, Date.now() + opsNumber('fleet-canary.yaml#bulk_open.hold_min', root) * 60_000);
  try { return await run(); } finally { leave(); }
}

// Preflight is evidence only. The graph still requires a verified result for this exact request.
// CANARY-STARTS-BEFORE-SLOW-SERVER: on 12-23 14 servers were ready and one took over 10 minutes. The first look found no room, and nobody
// looked again. While the install goes on (`over` says no) it looks again as more servers get ready.
export async function probeAfterHQ(root: string, id: string, sha: string, ports: Ports = {}, over: () => boolean = () => true, got?: readonly string[]) {
  const db = canaryLedger(root);
  try {
    if (!db.query('SELECT 1 FROM installing WHERE request=? AND installSha=?').get(id,sha)
      || db.query('SELECT 1 FROM results WHERE installSha=?').get(sha)) return;
    const p = policy(ports.canaryPolicy), batchPolicy = loadFleetBatchPolicy();
    if (!p.gates.includes(0)) return;
    const look = () => { const facts = ports.facts ?? resourceFacts({ fresh: true }); return { facts, h: roomFor(canaryHosts(root, facts, [], got), batchPolicy).hosts[0] }; };
    let { facts, h } = look();
    while (!h && !over()) { await (ports.sleep ?? Bun.sleep)(batchPolicy.pollMs); ({ facts, h } = look()); }
    if (!h) return;
    const due = await nextInstallDue(root, sha, ports), at = h;
    const row = await seated(root, at.host, () => probe(root,sha,at.host,!!at.preemptible,p.goals[0]!,1,p.file,p.prefix,facts,ports,0,undefined,due));
    db.query('INSERT OR REPLACE INTO probes VALUES (?,?)').run(id,JSON.stringify(row));
  } finally { db.close(); }
}

export async function harvestCanary(root: string, id: string, ports: Ports = {}) {
  const entry = projectRail(readRailRows(root)).entries.find(r => r.id === id);
  const installSha = entry?.target;
  if (!entry || entry.kind !== 'rail' || !hqInstalled(entry) || !entry.endedAt || !installSha ||
      !/^[a-f0-9]{40}$/.test(installSha)) throw Error('Unverified rail request');
  queueCanary(root, id, loadFleetConductorPolicy().placement.launchTimeoutSec);
  const db = canaryLedger(root);
  let lease: number | undefined;
  let gated = () => {};
  try {
    if (!db.query('SELECT 1 FROM events WHERE request=? AND installSha=?').get(id,installSha)) throw Error('Missing verified install event');
    // Legacy started=1 without results is abandoned. A killed worker's lease expires.
    // One probe's work and its waits for GitHub: a second harvest must not take over meanwhile. Every git or GitHub call renews it.
    const leaseMs = (loadFleetBatchPolicy().goalTimeoutMin + policy(ports.canaryPolicy).prWaitMin) * 60_000, now = Date.now();
    // Only started rows are reaped; a terminal result wins even if it races this harvest.
    for (const [goal, json] of db.query("SELECT goal, row FROM results WHERE installSha=? AND json_extract(row,'$.reason')='observe/started'").values(installSha) as [string, string][]) {
      const row = JSON.parse(json);
      if (now - row.startedAt >= policy(ports.canaryPolicy).observeMin * 60_000)
        db.query('UPDATE results SET row=? WHERE installSha=? AND goal=? AND row=?').run(JSON.stringify({ ...row, stage: 'dead', reason: 'observe/dead', detail: 'observation ended without a result' }), installSha, goal, json);
    }
    let until = now + leaseMs;
    const renew = () => {
      const next = Date.now() + leaseMs;
      if (!db.query('UPDATE installs SET started=? WHERE installSha=? AND started=?').run(next,installSha,until).changes) return false;
      lease = until = next;
      return true;
    };
    if (db.query(`UPDATE installs SET started=? WHERE installSha=? AND started<=?
        AND NOT EXISTS (SELECT 1 FROM results WHERE installSha=? AND coalesce(json_extract(row,'$.observed'),0)=0)`).run(until,installSha,now,installSha).changes) {
      lease = until;
      const p = policy(ports.canaryPolicy), facts = ports.facts ?? resourceFacts({ fresh: true });
      const allDistinct = canaryHosts(root, facts, entry.failedHosts, entry.installedHosts);
      const batchPolicy = loadFleetBatchPolicy();
      const { free, hosts: distinct } = roomFor(allDistinct, batchPolicy);
      const skippedZeroSlot = !free || distinct.length < allDistinct.length;
      // FLEET-CANARY-ONE-PROBE: enough hosts = every gating probe gets one (goals order) · observe probes run only on spare hosts.
      const early = db.query('SELECT row FROM probes WHERE request=?').get(id) as {row:string} | null;
      const first = early && JSON.parse(early.row) as Awaited<ReturnType<typeof probe>>;
      const useFirst = first && !entry.failedHosts?.some(f => f.host === first.host) && first.installSha === installSha && p.gates.length === 1 && p.gates[0] === 0;
      // After a preflight the gating probe is already done: the others go to the hosts it did not use.
      // Busy hosts take the gating probes only: watching probes are for spare cores.
      const gating = useFirst ? 0 : Math.max(...p.gates) + 1;
      const hosts = distinct.filter(h => !useFirst || h.host !== first!.host).slice(0,free ? p.goals.length - (useFirst ? 1 : 0) : gating);
      // A spot is wanted: with room for more than the gating probes, one of the others goes to it.
      const spot = distinct.find(h => h.preemptible);
      if (spot && !hosts.includes(spot) && !(useFirst && first!.spot) && hosts.length > gating) hosts[hosts.length - 1] = spot;
      const short = hosts.length < gating;
      // 12-22: three fixed servers were ready and the canary still ran nowhere, because no spot was up. A fixed server stands in.
      const spots = distinct.filter(h => h.preemptible).length, standIn = spots < p.minSpot ? ` · ${spots} spot host(s), ${p.minSpot} wanted: a fixed server stood in` : '';
      // Gating probes decide now · observe probes keep running and are recorded/reported when they finish (never awaited here).
      const placed = short ? [] : hosts.map((h,k) => ({ h, i: k + (useFirst ? 1 : 0) }));
      const giveWay = await nextInstallDue(root, installSha, ports, entry.endedAt);
      const runs = useFirst ? [{ i: 0, run: Promise.resolve(first!) }] : placed.filter(r => p.gates.includes(r.i))
        .map(({ h, i }) => ({ i, run: seated(root, h.host, () => probe(root,installSha,h.host,!!h.preemptible,p.goals[i]!,i+1,p.file,p.prefix,facts,ports,0,renew,giveWay)) }));
      // CANARY-OBSERVE-LETS-GO: an observe probe lives in its own process. In this one it kept the rail's runner alive, and the next
      // install waited for it («previous tick running», 12-22 19:12). A sim device stays in this process.
      const gate = new Promise<void>(resolve => { gated = resolve; });
      const done: Promise<void>[] = [], unlaunched: ObservedRow[] = [], startedRows: [string, string][] = [];
      for (const { h, i } of placed.filter(r => !p.gates.includes(r.i))) {
        const goal = p.goals[i]!.kind + '-' + installSha.slice(0,12) + '-' + (i + 1);
        startedRows.push([goal, JSON.stringify({ kind: 'fleet-canary', installSha, host: h.host, spot: !!h.preemptible, goal, stage: 'started', reason: 'observe/started', owner: 'OP', sha: null, pr: null, ms: 0, detail: '', observed: true, startedAt: Date.now() })]);
        if (!ports.device || ports.observe) await (ports.observe ?? launchObserve(root))([installSha,h.host,String(i + 1)]).catch(e => {
          unlaunched.push({ kind: 'fleet-canary', installSha, host: h.host, spot: !!h.preemptible, goal,
            ...NOT_LAUNCHED, owner: 'OP', sha: null, pr: null, ms: 0, detail: String(e).slice(0,300) }); });
        else done.push(observeCanary(root,installSha,h.host,i + 1,{ ...ports, facts },gate).then(() => {},() => {}));
      }
      if (done.length) ports.observed?.(Promise.all(done).then(() => {}));
      if (!short && skippedZeroSlot) {
        const placedIndices = new Set(placed.map(r => r.i));
        for (let i = 0; i < p.goals.length; i++) {
          if (!p.gates.includes(i) && !placedIndices.has(i)) {
            unlaunched.push({ kind: 'fleet-canary', installSha, host: null, spot: false, goal: p.goals[i]!.kind + '-' + installSha.slice(0,12) + '-' + (i + 1),
              stage: 'unmeasured', reason: 'observe/not-measured', owner: 'OP', sha: null, pr: null, ms: 0, detail: 'no eligible host with free slots' });
          }
        }
      }
      const retry = async ({ i, run }: typeof runs[number]) => {
        let row = await run;
        if (row.reason === 'ok' || row.reason === GAVE_WAY || p.regressions.has(row.reason)) return row;
        const report = (r: typeof row) => reportProbe(root, r, p).catch(e => console.error(`canary ${installSha.slice(0, 12)}: ${String(e)}`)); // never fails the rail
        if (row.stage !== 'unmeasured') await report(row);
        // CANARY-UNREADABLE-TRIES-AGAIN: a result nobody could read is tried again too. If the first try had published, the second finds its
        // branch, checks that commit and opens no second PR.
        const busy = installingHosts(root);
        const others = distinct.filter(h => hostKey(h.host) !== hostKey(row.host) && !busy.has(hostKey(h.host)));
        // A host that already runs an observing probe only when no other is left: the next install waits for this one.
        const other = others.find(h => !placed.some(q => q.h === h)) ?? others[0];
        // The lease is still this harvest's own, or another one has taken over and starts its own probes.
        if (other && renew()) {
          row = await seated(root, other.host, () => probe(root,installSha,other.host,!!other.preemptible,p.goals[i]!,i+1,p.file,p.prefix,facts,ports,0,renew,giveWay));
          if (row.stage !== 'unmeasured' && row.reason !== 'ok' && !p.regressions.has(row.reason)) await report(row);
        }
        return row;
      };
      const rows = short ? [{ kind: 'canary-short', installSha, ...classifyCapsuleStage('no eligible'), goal: 'canary-short', host: null, spot: false, sha: null, pr: null, ms: 0,
        detail: 'Eligible hosts: ' + hosts.map(h => h.host).join(', ') }] :
        (await Promise.all(runs.filter(r => p.gates.includes(r.i)).map(retry))).map(r => r.spot || !standIn ? r : { ...r, detail: `${r.detail ?? ''}${standIn}` });
      db.transaction(() => {
        // A reaped lease is terminal even if a detached worker returns late.
        if (db.query("SELECT 1 FROM results WHERE installSha=? AND coalesce(json_extract(row,'$.observed'),0)=0").get(installSha)) return;
        // Fence a late worker if a retry has already taken over.
        if (!db.query('UPDATE installs SET started=1 WHERE installSha=? AND started=?').run(installSha,until).changes)
          throw Error('Canary harvest lease lost for ' + installSha);
        // A verified regression arriving after an automatic timeout overrides only that automatic decision.
        if (rows.some(r => p.regressions.has(r.reason))) {
          const removed = db.query("DELETE FROM decisions WHERE installSha=? AND by='fleet-watch'").run(installSha);
          if (removed.changes) db.query("UPDATE installs SET fact='fleet-canary-pending' WHERE installSha=?").run(installSha);
        }
        for (const row of rows) {
          db.query('INSERT INTO results VALUES (?, ?, ?)').run(installSha,row.goal,JSON.stringify(row));
          if (row.stage !== 'unmeasured' && (row.stage !== p.pass.stage || row.reason !== p.pass.reason || !row.sha || !row.pr))
            db.query('INSERT INTO pending VALUES (?, ?, ?)').run(installSha,row.goal,JSON.stringify(row));
        }
        for (const [goal, started] of startedRows)
          db.query('INSERT OR IGNORE INTO results VALUES (?,?,?)').run(installSha, goal, started);
      }).immediate();
      lease = undefined;
      if (unlaunched.length) await recordObserved(root,installSha,unlaunched,p.gates.map(i => p.goals[i]!.kind + '-' + installSha.slice(0,12) + '-' + (i+1)),ports);
    } else {
      // A probe whose process never started has a row that says so. The next harvest of this install starts it again and drops
      // exactly that row: a probe that already ended has put its own row there.
      for (const [goal, json] of db.query('SELECT goal, row FROM results WHERE installSha=?').values(installSha) as [string,string][]) {
        const row = JSON.parse(json) as ObservedRow;
        if (row.reason !== NOT_LAUNCHED.reason || (ports.device && !ports.observe)) continue;
        const started = JSON.stringify({ ...row, stage: 'started', reason: 'observe/started', startedAt: Date.now() });
        if (!db.query('UPDATE results SET row=? WHERE installSha=? AND goal=? AND row=?').run(started,installSha,goal,json).changes) continue;
        if (!await (ports.observe ?? launchObserve(root))([installSha,row.host!,goal.slice(goal.lastIndexOf('-') + 1)]).then(() => true,() => false))
          db.query('UPDATE results SET row=? WHERE installSha=? AND goal=? AND row=?').run(json,installSha,goal,started);
      }
    }
    if (!db.query('SELECT 1 FROM results WHERE installSha=?').get(installSha))
      throw Error('Canary harvest incomplete for ' + installSha);
    return installSha;
  } finally {
    try {
      if (lease !== undefined) db.query('UPDATE installs SET started=0 WHERE installSha=? AND started=?').run(installSha,lease);
    } finally { db.close(); gated(); }
  }
}

// FLEET-CANARY-ONE-PROBE: only gate=open probes decide bulk placement · gate=observe results are reported, never counted.
export function verifyCanary(root: string, installSha: string, ports: Ports = {}) {
  const db = canaryLedger(root);
  try {
    const p = policy(ports.canaryPolicy);
    const rows = db.query('SELECT row FROM results WHERE installSha=?').all(installSha) as { row: string }[];
    const results = rows.map(r => JSON.parse(r.row) as Awaited<ReturnType<typeof probe>>);
    const ok = (i: number) => results.some(r => r.installSha === installSha &&
      r.goal === p.goals[i]!.kind + '-' + installSha.slice(0,12) + '-' + (i+1) &&
      r.stage === p.pass.stage && r.reason === p.pass.reason && r.sha && r.pr);
    const passed = p.gates.filter(ok).length;
    const observed = p.goals.map((_,i) => i).filter(i => !p.gates.includes(i));
    const failures = results.filter(r => r.stage !== 'unmeasured' && (r.stage !== p.pass.stage || r.reason !== p.pass.reason || !r.sha || !r.pr));
    // An OP decision row (`eln rail canary-open`) opens without a pass · recorded, never overwritten by fleet-lead.
    const decided = !!db.query('SELECT 1 FROM decisions WHERE installSha=?').get(installSha);
    return { passed, failures, required: p.required, open: passed >= p.required || decided, decided,
      observed: { passed: observed.filter(ok).length, total: observed.length } };
  } finally { db.close(); }
}

export function applyCanaryFact(root: string, installSha: string, open: boolean, ports: Ports = {}) {
  const db = canaryLedger(root);
  try {
    const verification = verifyCanary(root, installSha, ports);
    if (open && !verification.open)
      throw Error('Cannot open bulk placement without every gating probe');
    open ||= verification.decided;
    const fact = open ? 'fleet-canary-open' : 'fleet-canary-pending';
    if (!db.query('UPDATE installs SET fact=? WHERE installSha=?').run(fact,installSha).changes)
      throw Error('Unknown canary install');
    return { fact, failures: verification.failures, unreported: deliver(db, root, installSha, open, ports) };
  } finally { db.close(); }
}

// Pending canary rows → incidents. A hold fails on any undelivered row (the rail retries). An open never fails on a report: the row
// stays pending and the next `eln rail canary <request>` (afterRail · queueCanary relaunches while pending exists) delivers it.
function deliver(db: ReturnType<typeof canaryLedger>, root: string, installSha: string, open: boolean, ports: Ports) {
  const pending = db.query('SELECT issue, row FROM pending WHERE installSha=?').all(installSha) as { issue: string; row: string }[];
  const unreported: string[] = [];
  for (const {issue: key, row: json} of pending) {
    try {
      const row = JSON.parse(json);
      const by = landingPolicy().owner;
      const io = ports.incident ?? liveIncidentIo(root, msgStoreMail(by));
      if (!io) throw Error('Missing incident policy');
      const r = raise(io,{ key: INCIDENT + String(row.reason).replace('/','-'), owner: row.owner, coordinator: 'OP', by,
        severity: 'P1', actionRequired: true, detail: `${row.kind} ${installSha} ${row.host ?? '-'} ${row.goal} ${row.stage}/${row.reason} · ${open ? 'bulk open (observe probe)' : 'canary pending'} · ${redactSecretText(String(row.detail ?? '')).split(/\r?\n/).find(line => line.trim()) ?? 'no detail'}` },new Date());
      if (r.outcome === 'refused') throw Error(r.error);
      db.query('DELETE FROM pending WHERE installSha=? AND issue=?').run(installSha,key);
    } catch (error) { if (!open) throw error; unreported.push(key); }
  }
  return unreported;
}

// CANARY-FAIL-REACHES-ITS-OWNER. On 12-23 35 canaries failed, 11 by a fault of ours, and nobody saw one: every report said «host», so HEAL closed it
// when the host was well, and 32 incidents, one per install and probe, were folded into the flood row of their detector.
const INCIDENT = 'fleet-canary-'; // one per cause, so a cause that is new opens under its own name
type Policy = ReturnType<typeof policy>;
type ProbeRow = Pick<ObservedRow, 'installSha' | 'host' | 'goal' | 'stage' | 'reason' | 'detail'>;
/** One failed probe → the failure inbox. The signature folds the same cause and counts it. */
async function reportProbe(root: string, r: ProbeRow, p: Policy) {
  const { submitFailure } = await import('../kit/failure-inbox/index.js');
  const host = p.environment.has(r.reason);
  await submitFailure(`Fleet canary ${r.installSha} ${r.stage}/${r.reason} on ${r.host}`, { kind: host ? 'host' : 'test', ref: host ? r.host ?? undefined : 'fleet-canary',
    by: 'fleet-canary', signature: `fleet-canary:${r.stage}/${r.reason}`, evidence: `${r.goal} on ${r.host}: ${String(r.detail ?? '').slice(-600)}` }, root);
}
const measured = (r: ObservedRow) => r.stage !== 'unmeasured' && r.reason !== NOT_LAUNCHED.reason;
const passes = (r: ObservedRow, p: Policy) => r.stage === p.pass.stage && r.reason === p.pass.reason && !!r.sha && !!r.pr;

/** What the results of one install say, each thing once. A thing that could not be said is tried again by the next caller; it never stops the rail. */
export async function settleCanary(root: string, installSha: string, ports: Ports = {}) {
  const db = canaryLedger(root), p = policy(ports.canaryPolicy), by = landingPolicy().owner;
  const once = async (sha: string, what: string, say: () => unknown) => {
    if (!db.query('INSERT OR IGNORE INTO told VALUES (?,?)').run(sha, what).changes) return;
    try { await say(); } catch (error) {
      db.query('DELETE FROM told WHERE installSha=? AND what=?').run(sha, what);
      console.error(`canary ${sha.slice(0, 12)}: could not say ${what}: ${String(error)}`);
    }
  };
  const results = (sha: string) => (db.query('SELECT row FROM results WHERE installSha=? ORDER BY goal').values(sha) as [string][]).map(([r]) => JSON.parse(r) as ObservedRow & { observed?: boolean });
  const line = async (sha: string, rows: ObservedRow[]) => {
    const why = new Map<string, string[]>();
    for (const r of rows.filter(r => !passes(r, p))) { const k = `${r.stage}/${r.reason}`; why.set(k, [...why.get(k) ?? [], r.host ?? '-']); }
    if (rows.length < p.goals.length) why.set('결과 없음', Array(p.goals.length - rows.length).fill('-'));
    const body = `카나리 ${rows.filter(r => passes(r, p)).length}/${p.goals.length} · 설치 ${sha.slice(0, 12)}` +
      [...why].map(([k, hosts]) => ` · ${k}${hosts.length > 1 ? ` ${hosts.length}건` : ''} (${hosts.join(', ')})`).join('');
    const mail = ports.mail ?? (ports.incident ? undefined : msgStoreMail(by).accept);
    for (const to of mail ? p.tell : []) await once(sha, 'line:' + to, () => { if (!mail!(`fleet-canary-line:${sha}:${to}`, to, body)) throw Error('mail refused'); });
  };
  try {
    const rows = results(installSha);
    // A gating probe that failed for another reason than a known fault of the build was reported by the harvest, which tries it again.
    for (const r of rows) if (measured(r) && !passes(r, p) && r.reason !== 'observe/late' && r.reason !== 'observe/started' && r.goal !== 'canary-short' && (r.observed || p.regressions.has(r.reason)))
      await once(installSha, r.goal, () => reportProbe(root, r, p));
    // Earlier installs without a line: a probe whose process died left no result, or the letter was refused. One still at work is left alone.
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    for (const [sha] of db.query('SELECT installSha FROM installs WHERE at > ? AND at < ? AND installSha != ? ORDER BY at').values(ago(p.observeMin + 180), ago(p.observeMin + 15), installSha) as [string][])
      if (results(sha).length) await line(sha, results(sha));
    if (rows.some(r => r.reason === 'observe/started')) return;
    if (rows.filter(r => r.reason !== NOT_LAUNCHED.reason).length < p.goals.length && !rows.some(r => r.goal === 'canary-short')) return;
    await line(installSha, rows);
    const io = ports.incident ?? liveIncidentIo(root, msgStoreMail(by));
    const newest = !db.query('SELECT 1 FROM installs WHERE at > (SELECT at FROM installs WHERE installSha=?)').get(installSha);
    if (io && newest && rows.length === p.goals.length && rows.every(r => passes(r, p)))
      for (const i of readIncidents(io)) if (i.state !== 'resolved' && i.key.startsWith(INCIDENT))
        resolve(io, i.key, { by, why: `all ${rows.length} canaries of ${installSha.slice(0, 12)} passed` }, new Date());
  } catch (error) { console.error(`canary ${installSha.slice(0, 12)}: ${String(error)}`); } finally { db.close(); }
}

const NOT_LAUNCHED = { stage: 'late', reason: 'observe/not-launched' } as const;
type ObservedRow = { kind: string; installSha: string; host: string | null; spot: boolean; goal: string; stage: string; reason: string; owner: string;
  sha: string | null; pr: number | null; ms: number; detail: string };

const launchObserve = (root: string) => async (args: string[]) => {
  const { launchCanary } = await import('./fleet-canary-ledger.js');
  await launchCanary(root, 'canary-observe', ...args);
};

// One observe probe on its own: at most observe_min, then its row says «late» and the host is let go. Each records itself when it ends.
export async function observeCanary(root: string, installSha: string, host: string, n: number, ports: Ports = {}, gate?: Promise<void>) {
  const p = policy(ports.canaryPolicy), goal = p.goals[n - 1];
  if (!/^[a-f0-9]{40}$/.test(installSha) || !goal || p.gates.includes(n - 1)) throw Error('Not an observe probe');
  const facts = ports.facts ?? resourceFacts({ fresh: true });
  const target = facts.hosts.find(h => h.host === host);
  const row = target && !hostHasSlots(target)
    ? { kind: 'fleet-canary', installSha, host, spot: !!target.preemptible, goal: goal.kind + '-' + installSha.slice(0, 12) + '-' + n,
        stage: 'unmeasured', reason: 'observe/not-measured', owner: 'OP', sha: null, pr: null, ms: 0, detail: 'host has 0 free slots' }
    : await probe(root,installSha,host,!!target?.preemptible,goal,n,p.file,p.prefix,facts,ports,p.observeMin * 60_000);
  // Observe rows land only after the gating rows (the harvest fence reads «any result» as terminal). started = the harvest's lease
  // until it writes them; 0 or 1 afterwards.
  await (gate ?? (async () => {
    const db = canaryLedger(root);
    try {
      for (;;) {
        const started = Number(db.query('SELECT started FROM installs WHERE installSha=?').values(installSha)[0]?.[0] ?? 0);
        if (started <= Date.now()) return;
        await (ports.sleep ?? Bun.sleep)(5000);
      }
    } finally { db.close(); }
  })());
  await recordObserved(root, installSha, [row], p.gates.map(i => p.goals[i]!.kind + '-' + installSha.slice(0,12) + '-' + (i+1)), ports);
  return row;
}

// Observe probes finish after the gating decision: record them (replacing only a «not-launched» row) and report failures as observation.
async function recordObserved(root: string, installSha: string, obs: readonly ObservedRow[],
  gating: string[], ports: Ports) {
  const db = canaryLedger(root);
  try {
    const p = policy(ports.canaryPolicy);
    db.transaction(() => {
      // A harvest that lost its lease wrote no gating rows — its observations are dropped (a retry re-runs every probe).
      if (gating.some(goal => !db.query('SELECT 1 FROM results WHERE installSha=? AND goal=?').get(installSha, goal))) return;
      for (const row of obs) {
        db.query("INSERT INTO results VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET row=excluded.row WHERE json_extract(results.row,'$.reason') IN (?,?)")
          .run(installSha,row.goal,JSON.stringify({ ...row, observed: true }),NOT_LAUNCHED.reason,'observe/started');
        const skipPending = row.reason === NOT_LAUNCHED.reason || row.stage === 'unmeasured';
        if (!skipPending && (row.stage !== p.pass.stage || row.reason !== p.pass.reason || !row.sha || !row.pr))
          db.query('INSERT OR IGNORE INTO pending VALUES (?, ?, ?)').run(installSha,row.goal,JSON.stringify(row));
      }
    }).immediate();
    const fact = (db.query('SELECT fact FROM installs WHERE installSha=?').get(installSha) as { fact: string } | null)?.fact;
    const hasLate = obs.some(r => r.reason === 'observe/late');
    if (fact === 'fleet-canary-open' || hasLate) {
      try { deliver(db, root, installSha, fact === 'fleet-canary-open', ports); }
      catch (e) { if (fact === 'fleet-canary-open') throw e; }
    }
  } finally { db.close(); }
  await settleCanary(root, installSha, ports);
}

// FLEET-CANARY-ONE-PROBE: the OP decision door (`eln rail canary-open <sha> --by OP --reason …`) — opens bulk placement for an
// installed SHA without a canary pass, as one audited row (decisions) plus a fresh event so this install is the latest. Writers =
// the ops-value writers. A bypass install (no verified rail row) gets its installs row here. fleet-lead and the rail read the row.
export function openCanaryByDecision(root: string, installSha: string, by: string, reason: string, now = new Date()) {
  const writers = loadOpsRegistry().reg?.writers ?? [];
  if (!/^[a-f0-9]{40}$/.test(installSha)) throw Error('installSha must be 40 hex');
  if (!writers.includes(by)) throw Error(`--by ${by} is not an ops-value writer (${writers.join(', ')})`);
  if (!reason.trim()) throw Error('--reason is required');
  const db = canaryLedger(root), at = now.toISOString(), request = 'op-open-' + now.getTime().toString(36);
  try {
    db.transaction(() => {
      db.query('INSERT OR REPLACE INTO decisions VALUES (?, ?, ?, ?)').run(installSha, by, reason.trim(), at);
      db.query("INSERT OR IGNORE INTO installs VALUES (?, ?, 'fleet-canary-open', ?, 0)").run(installSha, at, request);
      db.query("UPDATE installs SET fact='fleet-canary-open' WHERE installSha=?").run(installSha);
      db.query('INSERT INTO events VALUES (?, ?, ?)').run(request, installSha, at);
    }).immediate();
    return { installSha, by, reason: reason.trim(), at, request, held: bulkHeld(root) };
  } finally { db.close(); }
}

// Fleet lead can request recovery outside the rail graph.
export async function afterRail(root: string, id: string, ports: Ports = {}) {
  const sha = await harvestCanary(root, id, ports);
  applyCanaryFact(root, sha, verifyCanary(root, sha, ports).open, ports);
  await settleCanary(root, sha, ports);
}
