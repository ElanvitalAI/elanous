// REVIEW-VIA-BODY-DOOR. The loop owns the slot and watches this small placement process.
// Only the selected body boots the review CLI. POSIX workers use the gate process-group watchdog.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactSecretText } from '../debug/secret-redaction.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { spawnElanous } from '../instance/spawn-elanous.js';
import { shellQuote as q } from '../kit/fleet-conductor/index.js';
import { REVIEW_FULL_BY_ENV } from '../kit/review-loop/full-request.js';
import { liveAdaptivePolicy } from '../kit/review-mix/live.js';
import { remoteSupervisorScript } from '../self-implement/gate-remote.js';
import { REVIEW_BRAIN_ENV, placedReviewArgv, reviewBrainRequest, type PlacedReviewBrain } from './review-brain-placement.js';
import { EX_TEMPFAIL, REVIEW_PLACED_ENV, livePlacementDeps, loadReviewPlacementPolicy, placementUnavailableResult,
  placeSelfReview, reviewResultsFromStdout, staleReview, selfReviewOptionsOf, type PlacementRunDeps, type ReviewPlacementPolicy } from './review-placement.js';

export type ReviewPorts = PlacementRunDeps & { localHost: string; unavailable?: (reason: string) => void };
type Timing = Parameters<typeof remoteSupervisorScript>[1];

export function publishReview(root: string, host: string, pr: number, head: string, raw: Buffer) {
  const { name, output } = JSON.parse(raw.toString());
  const suffix = pr + '-' + head.slice(0, 12);
  if (typeof name !== 'string' || !/^[a-f0-9]{40}$/u.test(head) || output.headCommit !== head || output.currentHeadCommit !== head
    || output.reviewed !== true || output.stale || output.invalid || output.reviewHost !== host
    || Number(output.pr) !== pr || typeof output.verdict !== 'string'
    || !(name === `pr-${suffix}.json` && !output.reviewScope
      || output.reviewScope && /^[a-z][a-z-]*$/u.test(output.reviewScope)
        && new RegExp(`^scoped-${output.reviewScope}-${suffix}(?:[.][a-f0-9-]+)?[.]json$`, 'u').test(name))) {
    throw new Error('Review publication does not match this job');
  }
  const dir = join(root, 'review-results');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  const data = JSON.stringify(output) + '\n';
  try { if (readFileSync(path, 'utf8') === data) return; } catch { /* first pull */ }
  if (!output.reviewScope && readdirSync(dir).some(n => n.endsWith(suffix + '.json'))
    && (require('./self-review-cli.js') as typeof import('./self-review-cli.js')).sameHeadLoweringOf(path, pr, head, output).lowering) {
    throw new Error('A newer HQ review has open findings');
  }
  const tmp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
  renameSync(tmp, path);
}

// Only the waiter inherits SSH descriptors. A new session owns the job and its stable directory
// through the supervisor's final reap. Reconnecting to the waiter never launches another review.
export function reviewJobCommands(job: string, command: string, limit: number, timing?: Timing) {
  const init = `export W="${job}"`;
  const owner = [
    'export GATE_REMOTE_SSH_SHELL=$$',
    'sh "$W/watch" >"$W/stdout" 2>"$W/stderr"',
    'echo $? >"$W/status.tmp" && mv "$W/status.tmp" "$W/status"',
  ].join('\n');
  const launch = [
    ': ELANOUS_REVIEW_PLACED=1 self review', // keep placedReviewsByHost visible on the first ps line
    'umask 077', init, 'mkdir "$W" || exit 125',
    `printf '%s\\n' ${q('export ELANOUS_REVIEW_JOB="$W"\n' + command)} >"$W/run.sh" || exit 125`,
    `printf '%s' ${q(remoteSupervisorScript(limit, timing))} >"$W/watch" || exit 125`,
    `perl -MPOSIX -e 'POSIX::setsid() >= 0 or die; exec @ARGV' sh -c ${q(owner)} </dev/null >/dev/null 2>&1 &`,
    'echo $! >"$W/owner"',
  ].join('\n');
  const wait = [
    init, 'test -f "$W/owner" || exit 125',
    'while ! test -f "$W/status"; do kill -0 "$(cat "$W/owner")" 2>/dev/null || exit 125; sleep 1; done',
    'cat "$W/stdout"; exit "$(cat "$W/status")"',
  ].join('\n');
  return { start: 'sh -c ' + q(launch + '\n' + wait), resume: 'sh -c ' + q(wait) };
}

export async function dispatchReview(argv: string[], env: NodeJS.ProcessEnv, root: string, ports: ReviewPorts,
  local: (args: string[], env: NodeJS.ProcessEnv) => Promise<number>, policy = loadReviewPlacementPolicy(), timing?: Timing) {
  const [, , arg, ...options] = argv;
  const pr = Number(arg);
  const limit = policy.loopBodyLimitSec;
  if (!limit || !arg || !Number.isSafeInteger(pr) || pr <= 0) throw new Error('Invalid review body request');
  const deadline = ports.now() + limit * 1000;
  const remaining = () => deadline - ports.now();
  const value = (key: string) => options.includes(key) ? options[options.indexOf(key) + 1] : undefined;
  const selection = reviewBrainRequest(pr, { model: value('--model'), acp: options.includes('--acp'),
    acpModel: value('--acp-model'), acpBackend: value('--acp-backend') }, env, p => liveAdaptivePolicy(p, root));
  if (!selection.brain) throw new Error(selection.refusal);
  const neutral = selfReviewOptionsOf(options, new Set(['--model', '--acp-backend', '--acp-model', '--context-text']),
    new Set(['--model', '--acp', '--acp-model', '--acp-backend']));
  const argsFor = (brain: PlacedReviewBrain) => placedReviewArgv(arg, options, neutral, brain, false);
  const transferMs = policy.sshConnectTimeoutSec * 1000;
  const ssh: ReviewPorts['ssh'] = async (host, cmd, opts) => {
    const timeoutMs = Math.min(remaining(), opts.timeoutMs ?? transferMs);
    if (timeoutMs <= 0) return { rc: null };
    try { return await ports.ssh(host, cmd, { ...opts, timeoutMs }); }
    catch { return { rc: null }; }
  };
  const loopBody = async (host: string, command: string, outbox: string, canRetry: boolean, stands: () => Promise<boolean>) => {
    // Keep time for the SSH waiter to observe the remote watchdog's final reap.
    const available = remaining() - transferMs;
    const seconds = Math.floor(available / (canRetry ? 2 : 1) / 1000);
    if (seconds < 1) return { rc: null };
    const job = outbox + '-job';
    const exports = ['GH_REPO', REVIEW_FULL_BY_ENV].filter(k => env[k]).map(k => `export ${k}=${q(env[k]!)}`);
    const script = reviewJobCommands(job, [...exports, `export ELANOUS_REVIEW_HOST=${q(host)}`, command].join('\n'), seconds, timing);
    const end = Math.min(deadline, ports.now() + seconds * 1000 + transferMs);
    const run = (cmd: string) => ssh(host, cmd, { capture: true, timeoutMs: Math.max(1, end - ports.now()) });
    let result = await run(script.start);
    if (result.rc === 255 && ports.now() < end) result = await run(script.resume);
    const row = result.stdout && reviewResultsFromStdout(result.stdout)[0];
    if ((result.rc !== 0 && result.rc !== 1) || !row) {
      // The watchdog ends a review that runs past its share with 124. That is not a connection failure.
      const why = result.rc === 124 || result.rc === null && ports.now() >= end ? 'time limit' : undefined;
      ports.log('body-lost', { host, job, rc: result.rc, ...(why ? { why } : {}) });
      // A disconnected owner may still be running. Only reap scratch after its atomic terminal marker.
      if (result.rc !== null && result.rc !== 255) await ssh(host, `test -f "${job}/status" && rm -rf "${job}"`, {});
      return { rc: null, ...(why ? { why } : {}) };
    }
    if (row.reviewed === true && !row.invalid && !row.stale) {
      const expected = env.ELANOUS_REVIEW_LOOP_HEAD;
      if (expected && typeof row.headCommit === 'string' && !row.headCommit.startsWith(expected)) {
        return { rc: 1, stdout: Buffer.from(JSON.stringify({ pr, reviewed: false, stale: true, headCommit: row.headCommit })) };
      }
      if (!await stands()) {
        ports.log('head-moved', { host, prs: [pr], head: row.headCommit });
        await ssh(host, `rm -rf "${job}"`, {});
        return staleReview(pr, String(row.headCommit));
      }
      const got = await ssh(host, `cat "${job}/publication.json"`, { capture: true });
      if (got.rc !== 0 || !got.stdout) return { rc: null };
      try { publishReview(root, host, pr, String(row.headCommit), got.stdout); }
      catch (error) { ports.log('body-pull-failed', { host, job, error: String(error) }); return { rc: null }; }
    }
    await ssh(host, `rm -rf "${job}"`, {});
    return result;
  };
  let roomReason: string | undefined, failure: string | undefined;
  // Two bodies can fail for two reasons. Keep both: a time limit counts as a run even when the other host was unreachable.
  const failed = (why: string) => { failure = failure && failure !== why ? `${failure} · ${why}` : why; };
  const attempts = new Set<string>();
  const fleetHost = env.ELANOUS_REVIEW_FLEET_HOST;
  if (fleetHost) {
    const { fleetRoom } = await import('../kit/review-loop/fleet.js');
    const { liveRoom } = await import('../kit/gate-desk/live.js');
    const hosts = ports.hosts;
    policy = { ...policy, localSlots: {} };
    ports = { ...ports, hosts: () => {
      const candidate = hosts().hosts.find(h => h.host === fleetHost);
      const now = ports.now();
      const ready = candidate && fleetRoom(now, liveRoom('review', now, root)).includes(fleetHost);
      roomReason = !candidate ? 'absent from placement candidates' : !ready ? 'no remaining fleet room' : undefined;
      if (roomReason) ports.log('fleet-host-refused', { pr, host: fleetHost, why: roomReason });
      return { localCap: 0, hosts: candidate && ready ? [candidate] : [] };
    } };
  }
  const code = await placeSelfReview({ localHost: ports.localHost, env, policy, brain: selection.brain, loopBody,
    prArgs: [arg], reviewArgv: [arg, ...options], remoteArgv: argsFor,
    ...(options.includes('--full') ? { takeStdout: (stdout: Buffer) => ports.out?.(stdout) }
      : { takeResults: (rows: readonly Record<string, unknown>[]) => ports.out?.(Buffer.from(JSON.stringify(rows) + '\n')) }),
    runLocal: brain => local(['self', 'review', ...argsFor(brain)], { ...env, [REVIEW_PLACED_ENV]: '1',
      [REVIEW_BRAIN_ENV]: JSON.stringify(brain), ELANOUS_REVIEW_HOST: brain.pull?.host ?? ports.localHost,
      ELANOUS_REVIEW_OVERCAP_ALLOW: ports.overCapAllow()?.includes(pr) ? arg : '' }),
  }, { ...ports, ssh, fail: why => { failed(why); ports.fail?.(why); },
    log(event, data) {
      if (event === 'decision') attempts.add(String(data.reviewer) + '=' + String(data.kind));
      if (event === 'body-infra') failed(String(data.why ?? data.outcome));
      if (event === 'relay-retry-wait' || event === 'body-infra' || event === 'wait-expired') attempts.add(event);
      ports.log(event, data);
    }, sleep: async ms => {
      const left = remaining();
      return left > 0 && await ports.sleep(Math.min(ms, left)) !== false && remaining() > 0;
    } }) ?? EX_TEMPFAIL;
  if (code === EX_TEMPFAIL) {
    const safeFailure = failure ? redactSecretText(failure) : undefined;
    const reason = [fleetHost, roomReason, safeFailure].filter(Boolean).join(' · ');
    // Preserve actionable placement refusal reasons for the inbox while redacting sensitive provider diagnostics.
    ports.unavailable?.([fleetHost, roomReason, ...attempts, safeFailure].filter(Boolean).join(' · '));
    ports.out?.(Buffer.from(JSON.stringify(placementUnavailableResult(pr, reason)) + '\n'));
  }
  return code;
}

export interface ReviewBodyIo {
  readonly ports?: ReviewPorts; readonly local?: (args: string[], env: NodeJS.ProcessEnv) => Promise<number>;
  readonly policy?: ReviewPlacementPolicy;
  readonly print?: (text: string) => void; readonly err?: (text: string) => void;
}

/** One review of the loop from its request to its exit code: here, or inside the shared waiter (review-wait-serve.ts). */
export async function runReviewBody(args: string[], env: NodeJS.ProcessEnv, root: string, io: ReviewBodyIo = {}): Promise<number> {
  let code = EX_TEMPFAIL;
  let refusal = 'review body setup failed';
  try {
    code = await dispatchReview(args, env, root, {
      ...(io.ports ?? livePlacementDeps(root, { loopRoute: 'review' })), unavailable: reason => { refusal = reason; },
    }, io.local ?? ((argv, childEnv) => new Promise((resolve, reject) => {
      const child = spawnElanous(argv, { env: childEnv, stdio: 'inherit' });
      const stop = () => child.kill('SIGTERM');
      process.once('SIGTERM', stop);
      child.once('error', reject);
      child.once('exit', rc => { process.off('SIGTERM', stop); resolve(rc ?? EX_TEMPFAIL); });
    })), io.policy);
  } catch (error) {
    (io.err ?? (text => { process.stderr.write(text); }))(String(error) + '\n');
    (io.print ?? (text => { process.stdout.write(text); }))(JSON.stringify(placementUnavailableResult(Number(args[2]), undefined)) + '\n');
  }
  if (code === EX_TEMPFAIL && env.ELANOUS_REVIEW_FLEET_HOST) {
    const { recoverFleet } = await import('../kit/review-loop/fleet.js');
    await recoverFleet(root, Date.now(), 'review', 'PR ' + args[2] + ' placement unavailable: ' + refusal);
  }
  // POST-LAND-FAIL-OPENS-REPAIR: a review just ended — a landed PR it (or an earlier one) failed gets its repair cell now, not at a tick.
  try {
    const { livePostLandRepairs } = await import('../cli/land-graph-cli.js');
    const { resolveLandRepo } = await import('../land-graph/land-repo.js');
    livePostLandRepairs(root, resolveLandRepo().root ?? process.cwd());
  } catch (error) { console.error('post-land repair cells not opened (asked again after the next review): ' + String(error)); }
  return code;
}

if (import.meta.main) process.exitCode = await runReviewBody(process.argv.slice(2), process.env, effectiveInstanceRoot());
