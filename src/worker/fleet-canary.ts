import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canaryPolicy as policy, type CanaryPublication } from '../kit/pr-steward/fleet-canary.js';
import { contractDocumentBlock } from '../kit/goal-contract/index.js';
import { runGitCommand } from '../git-fs/runner.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { projectRail, readRailRows } from '../kit/stage-ledger/rail.js';
import { eligibility, newWorkHold, resourceFacts, type ResourceFacts } from '../kit/resource-facts/index.js';
import { raise, type IncidentIo } from '../kit/incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../kit/incident/live.js';
import { loadFleetConductorPolicy } from '../kit/fleet-conductor/graph-nodes.js';
import { landingPolicy } from '../loops/rail-landing-policy.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import { liveBatchHost, loadFleetBatchPolicy, runFleetBatch } from './fleet-batch.js';
import { queueWork } from '../kit/compute-grant/spot-work.js';
import { harvestGateway } from '../kit/fleet-conductor/spot-harvest.js';
import { liveBatchRemote, type LiveBatchRemoteSeams } from './fleet-batch-remote.js';
import { classifyCapsuleStage, type CapsuleCode } from './capsule-stage.js';
import { bulkHeld, canaryLedger, queueCanary, installingHosts, hostKey } from './fleet-canary-ledger.js';
import { loadOpsRegistry } from '../kit/ops-values/reader.js';

export type CanaryHost = { repo: string; seams?: LiveBatchRemoteSeams; gh?: (args: string[], publication?: CanaryPublication) => string };
// canaryPolicy = policy YAML source for sim mutants (FLEET-CANARY-ONE-PROBE) · live reads graphs/policies/fleet-canary.yaml.
export type Ports = { sleep?: (ms: number) => Promise<void>; facts?: ResourceFacts; incident?: IncidentIo; device?: (host: string) => CanaryHost;
  canaryPolicy?: string; observed?: (done: Promise<void>) => void };
const unavailable = async (): Promise<never> => { throw Error('Remote placement required'); };

async function probe(installSha: string, host: string, spot: boolean, template: ReturnType<typeof policy>['goals'][number], n: number,
  file: string, prefix: string, facts: ResourceFacts, ports: Ports) {
  const start = Date.now(), suffix = installSha.slice(0, 12) + '-' + n;
  const branch = prefix + suffix, goal = template.kind + '-' + suffix;
  let sha: string | null = null, pr: number | undefined, detail = '';
  let code: CapsuleCode = classifyCapsuleStage('failed before receipt');
  let dir: string | undefined;
  let close: (() => void) | undefined;
  async function execute() {
    dir = mkdtempSync(join(tmpdir(), 'fleet-canary-'));
    const index = join(dir, 'index');
    const device = ports.device?.(host);
    const conductor = device?.seams?.policy ?? loadFleetConductorPolicy();
    const { ship, placement } = conductor;
    const repo = device?.repo ?? ship.cwd.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
    const git = (args: string[], input?: string) => {
      const r = runGitCommand(repo, args, { input, timeout: ship.timeoutSec * 1000,
        env: { ...process.env, GIT_INDEX_FILE: index, GIT_SSH_COMMAND: ship.gitSsh } });
      if (r.status !== 0) {
        const why = args[0] === 'push' ? 'push failed' : ['fetch','ls-remote'].includes(args[0]!) ? 'HQ ship failed' : 'git commit failed';
        throw Error(why + ' ' + r.stderr.slice(-200));
      }
      return args.includes('-z') ? r.stdout : r.stdout.trim();
    };
    const gh = device?.gh ?? ((args: string[], canary?: CanaryPublication) => {
      const r = runGhCliWithResult(args, { cwd: repo, canary, timeoutMs: ship.timeoutSec * 1000 });
      if (!r.ok) throw Error('PR ' + (args[1] === 'close' ? 'close' : 'open') + ' failed: ' + r.stderr.toString().slice(-200));
      return r.stdout.toString().trim();
    });
    // Only publish the single verified blob on a private index. Never push a worker tree or its history.
    const probeTree = (parent: string, blob: string) => {
      git(['read-tree', parent]);
      git(['update-index', '--add', '--cacheinfo', '100644', blob, file]);
      // The repair gate runs the draft's focused test against the worker edit.
      if (template.kind === 'repair' && parent === installSha) {
        const test = `import {test, expect} from 'bun:test';
test('probe', async () => expect(await Bun.file('${file}').text()).toBe('${suffix}\\n'));
`;
        git(['update-index','--add','--cacheinfo','100644',git(['hash-object','-w','--stdin'],test),file + '.test.js']);
      }
      return git(['write-tree']);
    };
    const title = 'Fleet canary ' + goal;
    const draft = (head: string, existing = false) => {
      if (existing) {
        pr = Number(gh(['pr','list','--head',branch,'--base',ship.base,'--state','open',
          '--json','number,headRefOid,isDraft,isCrossRepository','--jq',
          `.[] | select(.isDraft and (.isCrossRepository | not) and .headRefOid == "${head}") | .number`]));
      }
      if (!pr) {
        const url = gh(['pr','create','--draft','--base',ship.base,'--head',branch,'--title',title,'--body','Disposable fleet probe. Do not merge.'],
          { installSha, head, remote: ship.remote, base: ship.base, git });
        pr = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
        if (!pr) throw Error('PR open failed');
      }
      close = () => gh(['pr','close',String(pr)]);
    };
    const publish = (parent: string, blob: string) => {
      const head = git(['commit-tree', probeTree(parent,blob), '-p', parent, '-m', title]);
      git(['push', ship.remote, head + ':refs/heads/' + branch]);
      if (!pr) draft(head);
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
        draft(existing, true);
      } else {
        if (pending) {
          base = git(['show','-s','--format=%P',existing]);
          if (!/^[a-f0-9]{40}$/.test(base) || !matches(base,installSha,pending)) throw Error('head-mismatch');
        }
        if (!matches(existing,base,git(['hash-object','-w','--stdin'],suffix + '\n'))) throw Error('head-mismatch');
        draft(existing, true);
        sha = existing;
        code = classifyCapsuleStage({ state: 'done' });
        return;
      }
    } else if (pending) base = publish(installSha,pending);
    const batch = loadFleetBatchPolicy(), local = liveBatchHost();
    const remote = liveBatchRemote(git(['remote','get-url',ship.remote]), batch.goalTimeoutMin * 60_000,
      { ...device?.seams, policy: conductor }, { repo, facts, runId: goal, harvestAtHq: true, implementBase: pr ? undefined : installSha });
    const proof = { kind: 'sim', ref: 'supervisors/GOAL-FLEET-CANARY-AFTER-RAIL-PROOF', status: 'exists' } as const;
    const block = contractDocumentBlock({
      contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: `Only ${file} contains the new marker ${suffix}`, security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'A missing worker repository holds placement', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Inject a verified rail installation', proof }],
    });
    const task = { id: goal, pr, files: [file], indivisible: true, goal: `${template.task} Edit only ${file} to contain exactly "${suffix}" followed by a newline. Commit locally only. HQ owns ${branch}. Never push, open a PR or touch the board.\n\n${block}` };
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
        goals: [task] });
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
      const head = git(['rev-parse',ref]), blob = git(['hash-object','--stdin'], suffix + '\n');
      if ((!queued && (!/^(?:[a-f0-9]{12}|[a-f0-9]{40})$/.test(expected) || !head.startsWith(expected))) || git(['rev-parse',head + ':' + file]) !== blob ||
          (!pr && git(['rev-parse',head + '^']) !== installSha) || git(['diff','--name-only',base,head]) !== file) throw Error('head-mismatch');
      if (pr && git(['ls-remote','--heads',ship.remote,'refs/heads/' + branch]).split('\t')[0] !== base) throw Error('head-moved');
      sha = publish(base, blob);
    }
  }
  try { await execute(); } catch (error) { detail = String(error); code = classifyCapsuleStage(detail); }
  finally {
    try { close?.(); } catch (error) { detail += String(error); code = classifyCapsuleStage('failed before receipt'); }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  if (code.stage === 'unclassified') code = classifyCapsuleStage('failed before receipt');
  return { kind: 'fleet-canary', installSha, host, spot, goal, ...code, sha, pr: pr || null, ms: Date.now() - start, detail };
}

// Preflight is evidence only. The graph still requires a verified result for this exact request.
export async function probeAfterHQ(root: string, id: string, sha: string, ports: Ports = {}) {
  const db = canaryLedger(root);
  try {
    if (!db.query('SELECT 1 FROM installing WHERE request=? AND installSha=?').get(id,sha)
      || db.query('SELECT 1 FROM results WHERE installSha=?').get(sha)) return;
    const facts = ports.facts ?? resourceFacts({ fresh: true }), p = policy(ports.canaryPolicy);
    const busy = installingHosts(root);
    const h = facts.hosts.find(h => h.source === 'ledger' && !h.hq && h.health === 'healthy' &&
      !busy.has(hostKey(h.host)) && !newWorkHold(h.host, facts) && eligibility(h,'hand-placement').ok);
    if (!h || !p.gates.includes(0)) return;
    const row = await probe(sha,h.host,!!h.preemptible,p.goals[0]!,1,p.file,p.prefix,facts,ports);
    db.query('INSERT OR REPLACE INTO probes VALUES (?,?)').run(id,JSON.stringify(row));
  } finally { db.close(); }
}

export async function harvestCanary(root: string, id: string, ports: Ports = {}) {
  const entry = projectRail(readRailRows(root)).entries.find(r => r.id === id);
  const installSha = entry?.target;
  if (!entry || entry.kind !== 'rail' || entry.outcome !== 'ok' || !entry.endedAt || !installSha ||
      !/^[a-f0-9]{40}$/.test(installSha)) throw Error('Unverified rail request');
  queueCanary(root, id, loadFleetConductorPolicy().placement.launchTimeoutSec);
  const db = canaryLedger(root);
  let lease: number | undefined;
  let gated = () => {};
  try {
    if (!db.query('SELECT 1 FROM events WHERE request=? AND installSha=?').get(id,installSha)) throw Error('Missing verified install event');
    // Legacy started=1 without results is abandoned. A killed worker's lease expires.
    const now = Date.now(), until = now + loadFleetBatchPolicy().goalTimeoutMin * 60_000;
    if (db.query(`UPDATE installs SET started=? WHERE installSha=? AND started<=?
        AND NOT EXISTS (SELECT 1 FROM results WHERE installSha=?)`).run(until,installSha,now,installSha).changes) {
      lease = until;
      const p = policy(ports.canaryPolicy), facts = ports.facts ?? resourceFacts({ fresh: true });
      const fenced = installingHosts(root);
      const candidates = facts.hosts.filter(h => !fenced.has(hostKey(h.host)) && h.source === 'ledger' && !h.hq && h.health === 'healthy' &&
        !entry.failedHosts?.some(f => f.host === h.host) && !newWorkHold(h.host, facts) && eligibility(h,'hand-placement').ok);
      const distinct = [...new Map(candidates.map(h => [h.host.toLowerCase().split('.')[0], h])).values()];
      const hosts = distinct.sort((a,b) => Number(!!b.preemptible) - Number(!!a.preemptible) || a.priority - b.priority).slice(0,p.goals.length);
      // FLEET-CANARY-ONE-PROBE: enough hosts = every gating probe gets one (goals order) · observe probes run only on spare hosts.
      const early = db.query('SELECT row FROM probes WHERE request=?').get(id) as {row:string} | null;
      const first = early && JSON.parse(early.row) as Awaited<ReturnType<typeof probe>>;
      const useFirst = first && !entry.failedHosts?.some(f => f.host === first.host) && first.installSha === installSha && p.gates.length === 1 && p.gates[0] === 0;
      const short = !useFirst && (hosts.length < Math.max(...p.gates) + 1 || hosts.filter(h => h.preemptible).length < p.minSpot);
      // Gating probes decide now · observe probes keep running and are recorded/reported when they finish (never awaited here).
      const runs = useFirst ? [{ i: 0, run: Promise.resolve(first!) }] : short ? [] : hosts.reverse().map((h,i) => ({ i, run: probe(installSha,h.host,!!h.preemptible,p.goals[i]!,i+1,p.file,p.prefix,facts,ports) }));
      const observing = runs.filter(r => !p.gates.includes(r.i));
      // Observe rows land only after the gating rows (the harvest fence reads «any result» as terminal).
      const gate = new Promise<void>(resolve => { gated = resolve; });
      if (observing.length) {
        const done = Promise.all([gate, ...observing.map(r => r.run)])
          .then(([, ...obs]) => recordObserved(root, installSha, obs as Awaited<ReturnType<typeof probe>>[], p.gates.map(i => p.goals[i]!.kind + '-' + installSha.slice(0,12) + '-' + (i+1)), ports)).catch(() => {});
        ports.observed?.(done);
      }
      const retry = async ({ i, run }: typeof runs[number]) => {
        let row = await run;
        if (row.reason === 'ok' || p.regressions.has(row.reason)) return row;
        const { submitFailure } = await import('../kit/failure-inbox/index.js');
        const report = (r: typeof row) => submitFailure(`Fleet canary ${installSha} ${r.stage}/${r.reason} on ${r.host}`,
          { kind: 'host', ref: r.host, by: 'fleet-canary', evidence: r.goal }, root);
        await report(row);
        if (row.reason === 'harvest/receipt-unparsed') return row; // No evidence that publication is safe to repeat.
        const busy = installingHosts(root);
        const other = distinct.find(h => hostKey(h.host) !== hostKey(row.host) && !busy.has(hostKey(h.host)));
        if (other) {
          row = await probe(installSha,other.host,!!other.preemptible,p.goals[i]!,i+1,p.file,p.prefix,facts,ports);
          if (row.reason !== 'ok' && !p.regressions.has(row.reason)) await report(row);
        }
        return row;
      };
      const rows = short ? [{ kind: 'canary-short', installSha, ...classifyCapsuleStage('no eligible'), goal: 'canary-short', host: null, spot: false, sha: null, pr: null, ms: 0,
        detail: 'Eligible hosts: ' + hosts.map(h => h.host).join(', ') }] :
        await Promise.all(runs.filter(r => p.gates.includes(r.i)).map(retry));
      db.transaction(() => {
        // A reaped lease is terminal even if a detached worker returns late.
        if (db.query('SELECT 1 FROM results WHERE installSha=?').get(installSha)) return;
        // Fence a late worker if a retry has already taken over.
        if (!db.query('UPDATE installs SET started=1 WHERE installSha=? AND started=?').run(installSha,until).changes)
          throw Error('Canary harvest lease lost for ' + installSha);
        // A verified regression arriving after an automatic timeout overrides only that automatic decision.
        if (rows.some(r => p.regressions.has(r.reason))) {
          const removed = db.query("DELETE FROM decisions WHERE installSha=? AND by='fleet-watch'").run(installSha);
          if (removed.changes) db.query("UPDATE installs SET fact='fleet-bulk-hold' WHERE installSha=?").run(installSha);
        }
        for (const row of rows) {
          db.query('INSERT INTO results VALUES (?, ?, ?)').run(installSha,row.goal,JSON.stringify(row));
          if (row.stage !== p.pass.stage || row.reason !== p.pass.reason || !row.sha || !row.pr)
            db.query('INSERT INTO pending VALUES (?, ?, ?)').run(installSha,row.goal,JSON.stringify(row));
        }
      }).immediate();
      lease = undefined;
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
    const fact = open ? 'fleet-canary-open' : 'fleet-bulk-hold';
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
        severity: 'P1', actionRequired: true, detail: `${row.kind} ${installSha} ${row.host ?? row.detail} ${row.goal} ${row.stage}/${row.reason} · ${open ? 'bulk open (observe probe)' : 'bulk held'}` },new Date());
      if (r.outcome === 'refused') throw Error(r.error);
      db.query('DELETE FROM pending WHERE installSha=? AND issue=?').run(installSha,key);
    } catch (error) { if (!open) throw error; unreported.push(key); }
  }
  return unreported;
}

// Observe probes finish after the gating decision: record them (never replacing a row) and report failures as observation.
async function recordObserved(root: string, installSha: string, obs: { goal: string; stage: string; reason: string; sha: string | null; pr: number | null }[],
  gating: string[], ports: Ports) {
  const db = canaryLedger(root);
  try {
    const p = policy(ports.canaryPolicy);
    db.transaction(() => {
      // A harvest that lost its lease wrote no gating rows — its observations are dropped (a retry re-runs every probe).
      if (gating.some(goal => !db.query('SELECT 1 FROM results WHERE installSha=? AND goal=?').get(installSha, goal))) return;
      for (const row of obs) {
        db.query('INSERT OR IGNORE INTO results VALUES (?, ?, ?)').run(installSha,row.goal,JSON.stringify({ ...row, observed: true }));
        if (row.stage !== p.pass.stage || row.reason !== p.pass.reason || !row.sha || !row.pr)
          db.query('INSERT OR IGNORE INTO pending VALUES (?, ?, ?)').run(installSha,row.goal,JSON.stringify(row));
      }
    }).immediate();
    const fact = (db.query('SELECT fact FROM installs WHERE installSha=?').get(installSha) as { fact: string } | null)?.fact;
    if (fact === 'fleet-canary-open') deliver(db, root, installSha, true, ports);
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
