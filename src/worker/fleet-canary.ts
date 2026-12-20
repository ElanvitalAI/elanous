import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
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
import { liveBatchRemote, type LiveBatchRemoteSeams } from './fleet-batch-remote.js';
import { classifyCapsuleStage, type CapsuleCode } from './capsule-stage.js';
import { canaryLedger } from './fleet-canary-ledger.js';

type Template = { kind: 'implement' | 'repair'; task: string };
function policy() {
  const p = parse(readFileSync(new URL('../../graphs/policies/fleet-canary.yaml', import.meta.url), 'utf8'));
  const goals: Template[] = p.goals.slice(0, 3);
  if (goals.map(g => g.kind).join() !== 'implement,repair,repair' || goals.some(g => !g.task?.trim()) ||
      !/^\.fleet-canary\/[a-z0-9-]+\.txt$/.test(p.file) || p.pass.stage !== 'S10' || p.pass.reason !== 'ok')
    throw Error('Invalid fleet canary policy');
  return { goals, file: String(p.file), pass: p.pass, minSpot: Math.min(goals.length, Math.max(1, Math.trunc(p.min_spot) || 1)) };
}

export type CanaryHost = { repo: string; seams?: LiveBatchRemoteSeams; gh?: (args: string[]) => string };
type Ports = { sleep?: (ms: number) => Promise<void>; facts?: ResourceFacts; incident?: IncidentIo; device?: (host: string) => CanaryHost };
const unavailable = async (): Promise<never> => { throw Error('Remote placement required'); };

async function probe(installSha: string, host: string, spot: boolean, template: Template, n: number,
  file: string, facts: ResourceFacts, ports: Ports) {
  const start = Date.now(), suffix = installSha.slice(0, 12) + '-' + n;
  const branch = 'canary/' + suffix, goal = template.kind + '-' + suffix;
  let sha: string | null = null, pr: number | undefined, detail = '';
  let code: CapsuleCode = classifyCapsuleStage('failed before receipt');
  let dir: string | undefined;
  let close: (() => void) | undefined;
  try {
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
      return r.stdout.trim();
    };
    const gh = device?.gh ?? ((args: string[]) => {
      const r = runGhCliWithResult(args, { cwd: repo, timeoutMs: ship.timeoutSec * 1000 });
      if (!r.ok) throw Error('PR ' + (args[1] === 'close' ? 'close' : 'open') + ' failed: ' + r.stderr.toString().slice(-200));
      return r.stdout.toString().trim();
    });
    // Only publish the single verified blob on a private index. Never push a worker tree or its history.
    const publish = (parent: string, blob: string) => {
      git(['read-tree', parent]);
      git(['update-index', '--add', '--cacheinfo', '100644', blob, file]);
      // The repair gate runs the draft's focused test against the worker edit.
      if (template.kind === 'repair' && !pr) {
        const test = `import {test, expect} from 'bun:test';
test('probe', async () => expect(await Bun.file('${file}').text()).toBe('${suffix}\\n'));
`;
        git(['update-index','--add','--cacheinfo','100644',git(['hash-object','-w','--stdin'],test),file + '.test.js']);
      }
      const head = git(['commit-tree', git(['write-tree']), '-p', parent, '-m', 'Fleet canary ' + goal]);
      git(['push', ship.remote, head + ':refs/heads/' + branch]);
      if (!pr) {
        const url = gh(['pr','create','--draft','--base',ship.base,'--head',branch,'--title','Fleet canary ' + goal,'--body','Disposable fleet probe. Do not merge.']);
        pr = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
        if (!pr) throw Error('PR open failed');
        close = () => gh(['pr','close',String(pr)]);
      }
      return head;
    };
    git(['fetch','--no-tags','--no-write-fetch-head',ship.remote,installSha]);
    if (git(['ls-remote','--heads',ship.remote,'refs/heads/' + branch])) throw Error('head-mismatch');
    const base = template.kind === 'repair' ? publish(installSha, git(['hash-object','-w','--stdin'], 'pending\n')) : installSha;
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
    const result = await runFleetBatch({ policy: batch, sleep: ports.sleep, host: local, hqHost: local.hostname, hqIdentity: 'hq', kind: 'child-harness',
      remote, remoteRoom: { slots: { [host]: 1 }, skipped: [] }, fleet: { spawn: unavailable, collect: unavailable, stop: unavailable },
      goals: [{ id: goal, pr, files: [file], indivisible: true, goal: `${template.task} Edit only ${file} to contain exactly "${suffix}" followed by a newline. Commit locally only. HQ owns ${branch}. Never push, open a PR or touch the board.\n\n${block}` }] });
    const e = result.envelopes[0]!;
    code = classifyCapsuleStage(e);
    if (e.state === 'done') {
      const receipt = /CAPSULE_SHIP (\S+) branch=([\w./-]+) head=([a-f0-9]+)(?: original=([a-f0-9]+))?\s*$/.exec(e.summary);
      if (!receipt || receipt[1] !== goal || receipt[2]!.includes('..') || (pr && receipt[4] !== base)) throw Error('HQ ship failed');
      const ref = ship.fetchRefPrefix + goal;
      git(['fetch','--no-write-fetch-head',host + ':' + placement.remoteRepo.replace(/^~\//,''),'refs/heads/' + receipt[2] + ':' + ref]);
      const head = git(['rev-parse',ref]), blob = git(['hash-object','--stdin'], suffix + '\n');
      if (!/^(?:[a-f0-9]{12}|[a-f0-9]{40})$/.test(receipt[3]!) || !head.startsWith(receipt[3]!) || git(['rev-parse',head + ':' + file]) !== blob ||
          (!pr && git(['rev-parse',head + '^']) !== installSha) || git(['diff','--name-only',base,head]) !== file) throw Error('head-mismatch');
      if (pr && git(['ls-remote','--heads',ship.remote,'refs/heads/' + branch]).split('\t')[0] !== base) throw Error('head-moved');
      sha = publish(base, blob);
    } else detail = e.summary.slice(-300);
  } catch (error) { detail = String(error); code = classifyCapsuleStage(detail); }
  finally {
    try { close?.(); } catch (error) { detail += String(error); code = classifyCapsuleStage('failed before receipt'); }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  if (code.stage === 'unclassified') code = classifyCapsuleStage('failed before receipt');
  return { kind: 'fleet-canary', installSha, host, spot, goal, ...code, sha, pr: pr || null, ms: Date.now() - start, detail };
}

export async function afterRail(root: string, id: string, ports: Ports = {}) {
  const entry = projectRail(readRailRows(root)).entries.find(r => r.id === id);
  const installSha = entry?.target;
  if (!entry || entry.kind !== 'rail' || entry.outcome !== 'ok' || !entry.endedAt || !installSha ||
      !/^[a-f0-9]{40}$/.test(installSha)) return;
  const db = canaryLedger(root);
  try {
    if (!db.query('SELECT 1 FROM events WHERE request=? AND installSha=?').get(id,installSha)) return;
    if (db.query('UPDATE installs SET started=1 WHERE installSha=? AND started=0').run(installSha).changes) {
      const p = policy(), facts = ports.facts ?? resourceFacts({ fresh: true });
      const candidates = facts.hosts.filter(h => h.source === 'ledger' && !h.hq && h.health === 'healthy' &&
        !entry.failedHosts?.some(f => f.host === h.host) && !newWorkHold(h.host, facts) && eligibility(h,'hand-placement').ok);
      const distinct = [...new Map(candidates.map(h => [h.host.toLowerCase().split('.')[0], h])).values()];
      const hosts = distinct.sort((a,b) => Number(!!b.preemptible) - Number(!!a.preemptible) || a.priority - b.priority).slice(0,p.goals.length);
      const short = hosts.length < p.goals.length || hosts.filter(h => h.preemptible).length < p.minSpot;
      const rows = short ? [{ kind: 'canary-short', installSha, ...classifyCapsuleStage('no eligible'), goal: 'canary-short', host: null, spot: false, sha: null, pr: null, ms: 0,
        detail: 'Eligible hosts: ' + hosts.map(h => h.host).join(', ') }] :
        await Promise.all(hosts.reverse().map((h,i) => probe(installSha,h.host,!!h.preemptible,p.goals[i]!,i+1,p.file,facts,ports)));
      const failures = new Map<string, typeof rows[number]>();
      db.transaction(() => {
        for (const row of rows) {
          db.query('INSERT INTO results VALUES (?, ?, ?)').run(installSha,row.goal,JSON.stringify(row));
          if (row.stage !== p.pass.stage || row.reason !== p.pass.reason) failures.set(row.stage + '-' + row.reason,row);
        }
        for (const [key,row] of failures)
          db.query('INSERT INTO pending VALUES (?, ?, ?)').run(installSha,key,JSON.stringify(row));
        if (!failures.size) db.query("UPDATE installs SET fact='fleet-canary-open' WHERE installSha=?").run(installSha);
      }).immediate();
    }
    const pending = db.query('SELECT issue, row FROM pending WHERE installSha=?').all(installSha) as { issue: string; row: string }[];
    for (const {issue: key, row: json} of pending) {
      const row = JSON.parse(json);
      const by = landingPolicy().owner;
      const io = ports.incident ?? liveIncidentIo(root, msgStoreMail(by));
      if (!io) throw Error('Missing incident policy');
      const r = raise(io,{ key: 'fleet-canary-' + installSha + '-' + key.replace('/','-'), owner: row.owner, by,
        severity: 'P1', actionRequired: true, detail: `${row.kind} ${installSha} ${row.host ?? row.detail} ${row.goal} ${row.stage}/${row.reason} · bulk held` },new Date());
      if (r.outcome === 'refused') throw Error(r.error);
      db.query('DELETE FROM pending WHERE installSha=? AND issue=?').run(installSha,key);
    }
  } finally { db.close(); }
}
