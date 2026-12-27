// Synthetic spot notices enter the real heartbeat → authenticated relay → pull queue → assignment port.
// The production port is bound by the heartbeat. Only external execution is synthetic here.
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { spotStatus } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs } from '../../../kit/compute-grant/spot-jobs.js';
import { runSpotHeartbeat } from '../../../kit/compute-grant/spot-cell.js';
import type { SpotSubagentRuntime } from '../../../kit/compute-grant/spot-subagent-live.js';
import { runFleetAssignment } from '../../../kit/compute-grant/spot-fleet.js';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { bundleHash } from '../../../kit/compute-grant/spot-hq.js';
import type { SimWorldScenario } from '../types.js';

export async function proveSpotSubagent(edge: 'run' | 'preempt' | 'missing-deps', shipped = false) {
  const root = mkdtempSync(join(tmpdir(), 'spot-source-')), repo = join(root, 'repo');
  const store = new GrantStore(shipped ? join(root, 'relay.sqlite') : ':memory:'), policy = loadGrantPolicy(), p = policy.spot!;
  let now = Date.now();
  const expires = now + p.ttl;
  const jobs = spotJobs(store.db, pullPolicy(p), () => now);
  const relay = makeGrantRelay({ store, policy: () => policy, now: () => now,
    adapters: {}, peer: () => null, record() {}, keyFor: async () => null });
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=fixture',
    '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('commit', '--allow-empty', '-qm', 'source'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const head = git('rev-parse', 'HEAD'), source = join(root, 'source.bundle');
  const ref = 'refs/spot/fixture-goal/' + head;
  git('update-ref', ref, head); git('bundle', 'create', source, ref);
  const base = 'https://relay.invalid';
  const uploads: string[] = [];
  let job = { id: 'fixture-goal', kind: 'fleet-goal' as const, capsule: 'subagent' as const,
    host: 'fixture-spot', ref: head, head, main: head, steps: [{ id: 'fixture-cell', goal: 'Inspect fixture', attempts: 2, model: 'hq:fixture' }],
    upload: base + '/upload', save: base + '/save', resume: base + '/resume',
    budget: p.ttl, deadline: expires, bundle_url: base + '/bundle', sha256: bundleHash(source),
    policyHash: sha256('policy'), version: 'fixture' };
  if (shipped) {
    const bin = join(root, 'bin'); mkdirSync(bin);
    writeFileSync(join(bin, 'gcloud'), `#!${process.execPath}\nconst fs = require('fs'), a = process.argv.slice(2);\nif (a.includes('describe')) console.log('enforced');\nelse if (a.includes('cp')) fs.copyFileSync(a[a.indexOf('cp')+1], ${JSON.stringify(source)});\nelse if (a.includes('sign-url')) { const x=a[a.indexOf('sign-url')+1]; console.log('https://relay.invalid/' + (x.endsWith('/source') ? 'bundle' : x.endsWith('/result') ? 'upload' : a.includes('--http-verb=PUT') ? 'save' : 'resume')); }\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'ssh'), `#!${process.execPath}\nconst fs=require('fs'); const {Database}=require('bun:sqlite'); const {spotJobs,pullPolicy}=require(${JSON.stringify(join(import.meta.dir, '../../../kit/compute-grant/spot-jobs.ts'))}); const {loadGrantPolicy}=require(${JSON.stringify(join(import.meta.dir, '../../../kit/compute-grant/policy.ts'))}); const db=new Database(${JSON.stringify(join(root, 'relay.sqlite'))}); const x=JSON.parse(fs.readFileSync(0,'utf8')); const jobs=spotJobs(db,pullPolicy(loadGrantPolicy().spot)); console.log(JSON.stringify(jobs.admin('enqueue',x))); db.close();\n`, { mode: 0o755 });
    const childEnv = { ...process.env }; delete childEnv.ELANOUS_CONFIG_DIR;
    try { execFileSync(process.execPath, [join(import.meta.dir, '../enterprise/spot-launch-fixture.ts'), root], { env: { ...childEnv,
      PATH: bin + ':' + process.env.PATH, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_SPOT_GCS_BUCKET: 'gs://fixture-bucket', ELANOUS_SPOT_GCS_SIGNER: 'fixture' }, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { throw Error(`fixture launch failed: ${String((e as { stderr?: Buffer }).stderr).replace(/\s+/g, ' ')}`); }
    job = (jobs.admin('result', { id: 'fixture-goal' }) as { job: typeof job }).job;
  } else jobs.admin('enqueue', job);
  const beats: Array<{ host: string; lease?: string; subagent?: { slots: number; reason: string } }> = [];
  const runs: string[] = [], statuses: number[] = [], drivers: string[] = [];
  let leased = 0;
  let aborted = false, oldLease = '', parked = false, staleRejected = false;
  async function host(name: string, preempt: boolean, ready: boolean) {
    const token = 'est_' + sha256(name), document = JSON.stringify({ instanceId: name });
    store.db.run('INSERT INTO expected_cells(instance,launch,created,lease,token_sha256,document,expires) VALUES(?,?,?,?,?,?,?)',
      [name, JSON.stringify({ instanceId: name, roles: ['impl'], pool: 'fixture' }), now, expires,
        sha256(token), sha256(document), expires]);
    const started = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>();
    let notice: unknown, clock = now, slept = false;
    const pending: Promise<unknown>[] = [];
    const runtime: SpotSubagentRuntime = {
      available: () => ready,
      async execute(assignment, signal, hooks) {
        runs.push(name); oldLease ||= assignment.lease;
        signal.addEventListener('abort', () => { aborted = true; }, { once: true });
        return runFleetAssignment(assignment, signal, hooks, async (url, init) => {
          if (url === base + '/bundle') return new Response(Bun.file(source));
          if (url === base + '/upload') {
            const file = join(root, `output-${uploads.length}.bundle`);
            await Bun.write(file, init.body as Blob);
            // Verify the shipped commit is readable against the original source.
            git('fetch', file, 'refs/heads/spot-result');
            uploads.push(git('show', 'FETCH_HEAD:output.txt'));
            return new Response(null, { status: 200 });
          }
          throw Error('Unexpected artifact request');
        }, {
          scratch: () => mkdtempSync(join(root, 'job-')), tokenFile: join(root, 'brain-token'),
          spawn(argv, options) {
            drivers.push(argv.includes('--kind') ? argv[argv.indexOf('--kind') + 1]! : 'child-harness');
            const script = preempt ? 'setInterval(() => {}, 1000)' : `
              const { execFileSync } = require('node:child_process');
              const { writeFileSync } = require('node:fs');
              const git = (...args) => execFileSync('git', ['-c', 'user.name=fixture',
                '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args]);
              git('checkout', '-b', 'fixture-output'); writeFileSync('output.txt', 'usable output');
              git('add', 'output.txt'); git('commit', '-qm', 'output');
              process.stdout.write(JSON.stringify({ envelopes: [{ id: 'fixture-cell', state: 'done',
                summary: 'CAPSULE_SHIP fixture-cell branch=fixture-output' }] }));`;
            const child = spawn(process.execPath, ['-e', script], { cwd: options?.cwd,
              signal, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
            started.resolve();
            return child;
          },
        });
      },
    };
    const send = async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/document')) return new Response(document);
      if (path.includes('/latest/')) return new Response('fixture-identity');
      if (path.endsWith('/nonce')) return Response.json({ nonce: 'fixture' });
      if (path.endsWith('/hello')) return Response.json({ token, expires, heartbeatMs: p.heartbeat });
      // Event transport waits for abort; the synthetic notice arrives through the heartbeat entry.
      if (path.endsWith('/events')) return new Promise<Response>(resolve => {
        if (init.signal?.aborted) resolve(Response.json(null));
        else init.signal?.addEventListener('abort', () => resolve(Response.json(null)), { once: true });
      });
      if (path.endsWith('/heartbeat')) beats.push({ host: name, ...JSON.parse(String(init.body)) });
      const response = relay.handle(new Request(url, init));
      pending.push(response);
      const result = await response;
      if (path.endsWith('/lease') && result.ok && await result.clone().json()) leased++;
      if (path.endsWith('/heartbeat')) statuses.push(result.status);
      if (path.endsWith('/checkpoint')) parked = result.ok;
      if (path.endsWith('/result')) finished.resolve();
      return result;
    };
    await runSpotHeartbeat(base, base + '/v1/spot/nonce', send, {
      subagentRuntime: runtime, notice: () => notice, now: () => clock,
      heal: { rows: [], probe: () => 'GREEN', ack() {}, lease() {} },
      sleep: async () => {
        if (!ready) { clock = expires; return; }
        if (preempt && !slept) {
          const didStart = await Promise.race([started.promise.then(() => true), Bun.sleep(2000).then(() => false)]);
          if (didStart) { notice = { reason: 'synthetic-preempt' }; slept = true; }
          else clock = expires;
        } else {
          if (!preempt) await Promise.race([finished.promise, Bun.sleep(2000)]);
          clock = expires;
        }
      },
    });
    await Promise.all(pending);
    return spotStatus(store.db, p, name, now);
  }
  try {
    const first = await host('fixture-spot', edge === 'preempt', edge !== 'missing-deps');
    let moved = false;
    if (edge === 'preempt') {
      const before = jobs.admin('result', { id: job.id }) as { result: unknown; checkpoint: unknown };
      parked &&= before.result === null && before.checkpoint !== null;
      await host('fixture-replacement', false, true);
      const after = jobs.admin('result', { id: job.id }) as { result: { seat: string }; job: typeof job };
      // WIN-OUTBOUND-PULL-WORKER: the stored envelope also carries its resolved capability requirements.
      moved = after.result?.seat === 'fixture-replacement' && JSON.stringify({ ...after.job, requirements: undefined }) === JSON.stringify({ ...job, requirements: undefined });
      staleRejected = !jobs.submit({ seat: 'fixture-spot', host: 'fixture-spot', roles: ['fleet-goal'] }, 'result', {
        id: job.id, lease: oldLease, receipt: { id: 'fixture-cell', head }, artifact: { sha256: sha256('late') } });
    }
    const result = jobs.admin('result', { id: job.id }) as { result: unknown };
    return { runs, drivers, uploads, statuses, leased, beats: beats.map(b => ({ host: b.host, lease: !!b.lease, ...b.subagent })),
      eligibility: first.subagent, completed: !!result.result, aborted, parked, moved, staleRejected };
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}
export function validSpotProof(edge: 'run' | 'preempt' | 'missing-deps', r: Awaited<ReturnType<typeof proveSpotSubagent>>) {
  if (r.statuses.some(s => s !== 200)) return false;
  if (edge === 'missing-deps') return r.leased === 0 && !r.completed && !r.runs.length && r.eligibility.slots === 0 && r.eligibility.reason === 'missing-deps';
  if (r.uploads.length !== 1 || r.uploads[0] !== 'usable output' || r.drivers.some(d => d !== 'subagent')) return false;
  if (r.beats[0]?.slots !== 1 || r.runs[0] !== 'fixture-spot' || !r.completed) return false;
  return edge === 'run' || (r.aborted && r.parked && r.moved && r.staleRejected && r.runs.length === 2
    && r.beats[1]?.reason === 'draining' && r.beats[1]?.slots === 0 && !r.beats[1]?.lease);
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['run', 'preempt', 'missing-deps'] as const).map(edge => ({
  id: edge === 'run' ? 'GOAL-SUBAGENT-FLEET-SPOT-HOST-PROOF' : `SUBAGENT-FLEET-SPOT-HOST-${edge.toUpperCase()}`,
  title: `Spot subagent pull capsule: ${edge}`,
  async run(ctx) {
    const result = await proveSpotSubagent(edge);
    ctx.recorder.event('spot-subagent', result);
    return validSpotProof(edge, result) ? { ok: true } : { ok: false, reason: 'spot-subagent', diff: JSON.stringify(result) };
  },
}));
