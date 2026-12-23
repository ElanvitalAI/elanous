import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canaryPolicy as policy, type CanaryPublication } from '../kit/pr-steward/fleet-canary.js';
import { contractDocumentBlock } from '../kit/goal-contract/index.js';
import { runGitCommand } from '../git-fs/runner.js';
import { liveGhGovernor, runGhCliWithResult } from '../git-fs/gh-cli.js';
import { activeCooldown, classifyGhCall, detectRateLimit } from '../kit/gh-governor/index.js';
import { railLeaveOut } from '../kit/stage-ledger/rail-world-install.js';
import { hqInstalled, projectRail, readRailRows } from '../kit/stage-ledger/rail.js';
import { eligibility, newWorkHold, resourceFacts, type ResourceFacts } from '../kit/resource-facts/index.js';
import { capacityRouteOrder, loadCapacityPolicy } from '../kit/resource-facts/capacity.js';
import { raise, type IncidentIo } from '../kit/incident/index.js';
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
import { loadOpsRegistry, opsNumber } from '../kit/ops-values/reader.js';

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
export type Ports = { sleep?: (ms: number) => Promise<void>; facts?: ResourceFacts; incident?: IncidentIo; device?: (host: string) => CanaryHost;
  canaryPolicy?: string; observed?: (done: Promise<void>) => void;
  /** Starts `eln rail canary-observe <installSha> <host> <n>` on its own (live default: a detached process). */
  observe?: (args: string[]) => Promise<void>;
  /** The next install is due (live default: nextInstallDue), asked every 20 ms by a test and every minute otherwise. */
  nextDue?: () => boolean };

/** One GitHub call of a probe. A call held by GitHub's limit carries `retryAfterMs`: nothing was created, so it can be made again. */
export function canaryGh(repo: string, timeoutMs: number, args: string[], canary?: CanaryPublication): string {
  const r = runGhCliWithResult(args, { cwd: repo, canary, timeoutMs });
  if (r.ok) return r.stdout.toString().trim();
  const governor = liveGhGovernor(), cool = governor && activeCooldown(governor, classifyGhCall(args).kind === 'rest' ? 'rest' : 'graphql'), stderr = r.stderr.toString(), now = Date.now();
  const error = Error('PR ' + (args[1] === 'close' ? 'close' : 'open') + ' failed: ' + stderr.slice(-200));
  // Another caller's cooldown says nothing about this answer: only a held call or GitHub's own limit text is worth another try.
  if (!r.refused && !detectRateLimit(stderr)) throw error;
  // The burst limit sets the shared cooldown. An empty hourly quota has its own reset. Neither known: ask again in a minute.
  const quota = governor?.rateWindow?.()?.[classifyGhCall(args).kind === 'rest' ? 'core' : 'graphql'];
  const until = cool ? cool.until : quota && quota.remaining <= 0 ? quota.reset * 1000 : now;
  throw Object.assign(error, { retryAfterMs: until > now ? until - now + 1000 : 60_000 });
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

async function probe(installSha: string, host: string, spot: boolean, template: ReturnType<typeof policy>['goals'][number], n: number,
  file: string, prefix: string, facts: ResourceFacts, ports: Ports, lateMs = 0, renew: () => boolean = () => true, giveWay?: () => boolean) {
  const start = Date.now(), suffix = installSha.slice(0, 12) + '-' + n, stop = new AbortController();
  const branch = prefix + suffix, goal = template.kind + '-' + suffix, byTest = template.body === 'subagent';
  const want = (byTest ? testMark(suffix) : suffix) + '\n';
  let sha: string | null = null, pr: number | undefined, detail = '', resumed = false;
  let code: CapsuleCode = classifyCapsuleStage('failed before receipt');
  let dir: string | undefined, seams: LiveBatchRemoteSeams | undefined;
  let close: (() => Promise<unknown>) | undefined;
  let prWait = policy(ports.canaryPolicy).prWaitMin * 60_000;
  async function execute() {
    dir = mkdtempSync(join(tmpdir(), 'fleet-canary-'));
    const index = join(dir, 'index');
    const device = ports.device?.(host);
    seams = device?.seams;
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
        throw Error(why + ' ' + r.stderr.slice(-200));
      }
      return args.includes('-z') ? r.stdout : r.stdout.trim();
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
      const matches = (commit: string, parent: string, blob: string) =>
        git(['show','-s','--format=%P%n%T%n%B',commit]) === [parent,probeTree(parent,blob),title].join('\n');
      if (pending && matches(existing,installSha,pending)) {
        base = existing;
        await draft(existing, true);
      } else {
        if (pending) {
          base = git(['show','-s','--format=%P',existing]);
          if (!/^[a-f0-9]{40}$/.test(base) || !matches(base,installSha,pending)) throw Error('head-mismatch');
        }
        if (!matches(existing,base,git(['hash-object','-w','--stdin'],want))) throw Error('head-mismatch');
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
      } else { detail = e.summary.slice(-300); return; }
    }
    {
      const head = git(['rev-parse',ref]), blob = git(['hash-object','--stdin'], want);
      if ((!queued && (!/^(?:[a-f0-9]{12}|[a-f0-9]{40})$/.test(expected) || !head.startsWith(expected))) || git(['rev-parse',head + ':' + file]) !== blob ||
          (!pr && git(['rev-parse',head + '^']) !== installSha) || git(['diff','--name-only',base,head]) !== file) throw Error('head-mismatch');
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
      armLate();
      const ask = () => { asking = setTimeout(() => { if (sha || !giveWay!()) return ask(); gaveWay = true; resolveLate?.(true); }, ports.nextDue ? 20 : 60_000); };
      if (giveWay) ask();
      isLate = await Promise.race([work.then(() => false), new Promise<boolean>(r => { resolveLate = r; })]);
      // Close the SSH channel now, before the row waits for the gating probe: the host stops the work when it closes.
      if (isLate) stop.abort(gaveWay ? 'the next install is due' : 'observing canary is late');
    } else await work;
  } catch (error) { detail = String(error); code = classifyCapsuleStage(detail); }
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
  const ms = Date.now() - start, trail = isLate || !sha ? { trail: await canaryTrail(host, goal, seams) } : {};
  if (isLate && gaveWay) return { kind: 'fleet-canary', installSha, host, spot, goal, stage: 'unmeasured', reason: GAVE_WAY, owner: 'OP', sha: null, pr: pr || null,
    ms, detail: `not measured: the next install was due after ${Math.round(ms / 60_000)} min`, ...trail };
  if (isLate) return { kind: 'fleet-canary', installSha, host, spot, goal, stage: 'late', reason: 'observe/late', owner: 'OP', sha: null, pr: pr || null,
    ms, detail: `not finished after ${Math.round(lateMs / 60_000)} min`, ...trail };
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
    !failed.some(f => f.host === h.host) && !newWorkHold(h.host, facts) && eligibility(h,'hand-placement').ok).sort((a,b) => a.priority - b.priority);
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
    const row = await probe(sha,h.host,!!h.preemptible,p.goals[0]!,1,p.file,p.prefix,facts,ports,0,undefined,await nextInstallDue(root, sha, ports));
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
    let until = now + leaseMs;
    const renew = () => {
      const next = Date.now() + leaseMs;
      if (!db.query('UPDATE installs SET started=? WHERE installSha=? AND started=?').run(next,installSha,until).changes) return false;
      lease = until = next;
      return true;
    };
    if (db.query(`UPDATE installs SET started=? WHERE installSha=? AND started<=?
        AND NOT EXISTS (SELECT 1 FROM results WHERE installSha=?)`).run(until,installSha,now,installSha).changes) {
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
        .map(({ h, i }) => ({ i, run: probe(installSha,h.host,!!h.preemptible,p.goals[i]!,i+1,p.file,p.prefix,facts,ports,0,renew,giveWay) }));
      // CANARY-OBSERVE-LETS-GO: an observe probe lives in its own process. In this one it kept the rail's runner alive, and the next
      // install waited for it («previous tick running», 12-22 19:12). A sim device stays in this process.
      const gate = new Promise<void>(resolve => { gated = resolve; });
      const done: Promise<void>[] = [], unlaunched: ObservedRow[] = [];
      for (const { h, i } of placed.filter(r => !p.gates.includes(r.i))) {
        if (!ports.device || ports.observe) await (ports.observe ?? launchObserve(root))([installSha,h.host,String(i + 1)]).catch(e => {
          unlaunched.push({ kind: 'fleet-canary', installSha, host: h.host, spot: !!h.preemptible, goal: p.goals[i]!.kind + '-' + installSha.slice(0,12) + '-' + (i + 1),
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
        const { submitFailure } = await import('../kit/failure-inbox/index.js');
        const report = (r: typeof row) => submitFailure(`Fleet canary ${installSha} ${r.stage}/${r.reason} on ${r.host}`,
          { kind: 'host', ref: r.host, by: 'fleet-canary',
            signature: `fleet-canary:${r.stage}/${r.reason}`, evidence: r.goal }, root);
        await report(row);
        // CANARY-UNREADABLE-TRIES-AGAIN: a result nobody could read is tried again too. If the first try had published, the second finds its
        // branch, checks that commit and opens no second PR.
        const busy = installingHosts(root);
        const others = distinct.filter(h => hostKey(h.host) !== hostKey(row.host) && !busy.has(hostKey(h.host)));
        // A host that already runs an observing probe only when no other is left: the next install waits for this one.
        const other = others.find(h => !placed.some(q => q.h === h)) ?? others[0];
        // The lease is still this harvest's own, or another one has taken over and starts its own probes.
        if (other && renew()) {
          row = await probe(installSha,other.host,!!other.preemptible,p.goals[i]!,i+1,p.file,p.prefix,facts,ports,0,renew,giveWay);
          if (row.reason !== 'ok' && row.reason !== GAVE_WAY && !p.regressions.has(row.reason)) await report(row);
        }
        return row;
      };
      const rows = short ? [{ kind: 'canary-short', installSha, ...classifyCapsuleStage('no eligible'), goal: 'canary-short', host: null, spot: false, sha: null, pr: null, ms: 0,
        detail: 'Eligible hosts: ' + hosts.map(h => h.host).join(', ') }] :
        (await Promise.all(runs.filter(r => p.gates.includes(r.i)).map(retry))).map(r => r.spot || !standIn ? r : { ...r, detail: `${r.detail ?? ''}${standIn}` });
      db.transaction(() => {
        // A reaped lease is terminal even if a detached worker returns late.
        if (db.query('SELECT 1 FROM results WHERE installSha=?').get(installSha)) return;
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
          if (row.reason !== GAVE_WAY && (row.stage !== p.pass.stage || row.reason !== p.pass.reason || !row.sha || !row.pr))
            db.query('INSERT INTO pending VALUES (?, ?, ?)').run(installSha,row.goal,JSON.stringify(row));
        }
      }).immediate();
      lease = undefined;
      if (unlaunched.length) await recordObserved(root,installSha,unlaunched,p.gates.map(i => p.goals[i]!.kind + '-' + installSha.slice(0,12) + '-' + (i+1)),ports);
    } else {
      // A probe whose process never started has a row that says so. The next harvest of this install starts it again and drops
      // exactly that row: a probe that already ended has put its own row there.
      for (const [goal, json] of db.query('SELECT goal, row FROM results WHERE installSha=?').values(installSha) as [string,string][]) {
        const row = JSON.parse(json) as ObservedRow;
        if (row.reason !== NOT_LAUNCHED.reason || (ports.device && !ports.observe)) continue;
        if (await (ports.observe ?? launchObserve(root))([installSha,row.host!,goal.slice(goal.lastIndexOf('-') + 1)]).then(() => true,() => false))
          db.query('DELETE FROM results WHERE installSha=? AND goal=? AND row=?').run(installSha,goal,json);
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
    const failures = results.filter(r => r.stage !== p.pass.stage || r.reason !== p.pass.reason || !r.sha || !r.pr);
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
      const r = raise(io,{ key: 'fleet-canary-' + installSha + '-' + key.replace('/','-'), owner: row.owner, by,
        severity: 'P1', actionRequired: true, detail: `${row.kind} ${installSha} ${row.host ?? row.detail} ${row.goal} ${row.stage}/${row.reason} · ${open ? 'bulk open (observe probe)' : 'canary pending'}` },new Date());
      if (r.outcome === 'refused') throw Error(r.error);
      db.query('DELETE FROM pending WHERE installSha=? AND issue=?').run(installSha,key);
    } catch (error) { if (!open) throw error; unreported.push(key); }
  }
  return unreported;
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
    : await probe(installSha,host,!!target?.preemptible,goal,n,p.file,p.prefix,facts,ports,p.observeMin * 60_000);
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
        db.query("INSERT INTO results VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET row=excluded.row WHERE json_extract(results.row,'$.reason')=?")
          .run(installSha,row.goal,JSON.stringify({ ...row, observed: true }),NOT_LAUNCHED.reason);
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
}
