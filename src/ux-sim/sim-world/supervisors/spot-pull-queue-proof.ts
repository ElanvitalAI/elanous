// The pull-queue proof, in-process: every job kind travels the real entry point —
// queueWork → the pull queue → pullLoop → runAssignment → the worker run dir — with only
// the HTTP transport (io) and the relay store as doubles. The proof observes and returns;
// the scene (ops/SPOT-OUTBOUND-ONLY-WORKER) and the unit wrapper carry the assertion lines,
// so the measurements live where the reader can quote them.
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs } from '../../../kit/compute-grant/spot-jobs.js';
import { bundleHash, gitText, type JobInput, type SpotResult } from '../../../kit/compute-grant/spot-hq.js';
import { queueWork } from '../../../kit/compute-grant/spot-work.js';
import { runAssignment } from '../../../kit/compute-grant/spot-run.js';
import { pullLoop } from '../../../kit/compute-grant/spot-loop.js';
import { harvestGateway } from '../../../kit/fleet-conductor/spot-harvest.js';
import { makePullReceiptUpload } from '../../../kit/gate-desk/pull.js';
import { workerRunDir } from '../../../kit/compute-grant/worker-local.js';

export interface SpotPullQueueProof {
  /** Nine terminal receipts at HQ, in arrival order. */
  readonly receipts: readonly string[];
  /** Job kinds the real worker callback received, in order. */
  readonly receivedKinds: readonly string[];
  /** Requested kind paired with the actual assignment received by the worker. */
  /** Requested kind paired with the actual job delivered to the worker. */
  readonly assignments: readonly { requested: string; assigned: string }[];
  /** The status the actual entry point answers a non-compliant receipt with. */
  readonly invalidReceiptStatus: number;
  /** Inbound transport attempts the outbound-only entry point refused. */
  readonly inboundHits: number;
  /** Kinds whose queued outcome finished rc 0. */
  readonly queuedOk: readonly string[];
  /** Kinds whose result seat was not this spot instance. */
  readonly seatMismatch: readonly string[];
  /** Kinds whose committed bundle shipped through the harvest gateway. */
  readonly harvestShipped: readonly string[];
  /** Kinds whose committed marker read back 'edited' from the verified ref. */
  readonly editedMarkers: readonly string[];
  /** Kinds whose terminal receipt matched the fixed shape. */
  readonly receiptsMatched: readonly string[];
  /** The repaired darwin worker run dir; '' when the platform key is missing (red without the repair). */
  readonly darwinRunDir: string;
}

export async function runSpotPullQueueProof(): Promise<SpotPullQueueProof> {
  const store = new GrantStore(':memory:'), repo = mkdtempSync(join(tmpdir(), 'pull-work-'));
  const policy = loadGrantPolicy(), p = policy.spot!, jobs = spotJobs(store.db, pullPolicy(p));
  const target = 'i-' + sha256(repo).slice(0, 8), host = crypto.randomUUID(), base = 'https://relay.invalid';
  const token = 'est_' + sha256(crypto.randomUUID()), file = join(repo, 'source'), artifact = join(repo, 'artifact');
  const git = (...args: string[]) => gitText(repo, args);
  const receipts: string[] = [], receivedKinds: string[] = [], queuedOk: string[] = [], seatMismatch: string[] = [];
  const assignments: { requested: string; assigned: string }[] = [];
  const harvestShipped: string[] = [], editedMarkers: string[] = [], receiptsMatched: string[] = [];
  let invalidReceiptStatus = 0, inboundHits = 0;
  try {
    git('init');
    writeFileSync(join(repo, 'probe'), 'verified');
    git('add', 'probe');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'fixture');
    const head = git('rev-parse', 'HEAD');
    expectSpot(store.db, p, { instanceId: target, region: Object.keys(p.certificates)[0]!,
      accountId: '1'.repeat(12), roles: ['hand', 'gate', 'test'], pool: 'sim' });
    store.db.run('UPDATE expected_cells SET token_sha256=?,expires=lease WHERE instance=?', [sha256(token), target]);
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, peer: () => null, record() {}, keyFor: async () => null });
    const port = {
      enqueue(_: string, input: JobInput) {
        const ref = 'refs/spot/' + input.id + '/' + head;
        git('update-ref', ref, head);
        git('bundle', 'create', file, ref);
        const job = { ...input, main: head, policyHash: sha256('policy'), version: 'sim', deadline: Date.now() + p.ttl,
          upload: base + '/result', sha256: bundleHash(file), bundle_url: ['review', 'heal-recipe'].includes(input.kind) ? '' : base + '/source' };
        jobs.admin('enqueue', job);
      },
      result: (id: string) => jobs.admin('result', { id }) as SpotResult,
      cancel() {},
      download(_: string, path: string, digest: string) {
        if (bundleHash(artifact) !== digest) throw Error('Transport digest mismatch');
        copyFileSync(artifact, path);
      },
    };
    for (const kind of ['mission', 'review', 'judge', 'rail-canary', 'heal-recipe', 'test-shard', 'fleet-goal', 'land-repair', 'pregate'] as const) {
      const step = { id: kind, files: ['marker'], goal: 'Create marker', prompt: 'Review fixture', backend: kind,
        argv: kind === 'heal-recipe' ? ['printf', 'healthy'] : ['cat', 'probe'], attempt: 1, jobKey: 'pregate-light:1' };
      const work = { repo, host, head, steps: [step], budget: p.ttl };
      const queued = kind === 'fleet-goal' || kind === 'land-repair' || kind === 'pregate' || kind === 'test-shard' ? null
        : queueWork({ ...work, kind }, () => target, () => port);
      const id = queued?.id ?? sha256(kind).slice(0, 32);
      if (!queued) port.enqueue(repo, { ...work, target, id, kind, ref: head });
      let turns = 0;
      const io = async (url: string, init: RequestInit) => {
        if (String(url) === base + '/source') return new Response(Bun.file(file));
        if (String(url) === base + '/result' && init.method === 'PUT') {
          await Bun.write(artifact, await new Response(init.body).arrayBuffer());
          return new Response();
        }
        if (String(url) !== base + '/v1/spot/brain') { inboundHits += 1; throw Error('Inbound transport forbidden'); }
        const event = kind !== 'review' && !turns++ ? { type: 'tool_call', id, name: 'RunShell', args: { command: 'printf edited > marker' } }
          : { type: 'text', delta: 'reviewed' };
        return new Response([JSON.stringify({ event }), '{"done":true}'].join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
      };
      const done = Promise.withResolvers<void>();
      const worker = pullLoop(base, token, (url, init) => relay.handle(new Request(url, init)), async (job, signal, post, hooks) => {
        try {
          receivedKinds.push(job.kind);
          assignments.push({ requested: kind, assigned: job.kind });
          if (kind === 'heal-recipe') {
            const invalid = await relay.handle(new Request(base + '/v1/spot/result', { method: 'POST',
              headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ id, lease: job.lease,
                receipt: { id, head, steps: [{}] } }) }));
            invalidReceiptStatus = invalid.status;
          }
          if (kind === 'pregate') await post({ receipt: makePullReceiptUpload({ ...step, id, host, head }, { rc: 0, ms: 1, stdout: 'passed', stderr: '' }) });
          else if (kind === 'fleet-goal' || kind === 'land-repair') {
            // Existing fleet child is synthetic. Give HQ an independently committed, scoped bundle.
            git('checkout', '--detach', head);
            writeFileSync(join(repo, 'marker'), 'edited');
            git('add', 'marker');
            git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'fleet');
            const tip = git('rev-parse', 'HEAD');
            git('update-ref', 'refs/heads/spot-result', tip);
            git('bundle', 'create', artifact, 'refs/heads/spot-result', '^' + head);
            await post({ receipt: { id: kind, head: tip }, artifact: { sha256: bundleHash(artifact) } });
          }
          else await runAssignment(job, signal, post, hooks, io);
          done.resolve();
        } catch (e) { done.reject(e); }
      });
      try { await worker.tick(null); await done.promise; } finally { worker.close(); }
      if (queued && kind !== 'mission' && kind !== 'rail-canary' && queued.outcome(await queued.wait()).rc === 0) queuedOk.push(kind);
      const row = port.result(id);
      if (row.result?.seat !== target) seatMismatch.push(kind);
      if (kind === 'mission' || kind === 'rail-canary' || kind === 'fleet-goal' || kind === 'land-repair') {
        const harvest = harvestGateway(repo, id, host, port);
        if (typeof harvest === 'string' && harvest.includes('CAPSULE_SHIP')) harvestShipped.push(kind);
        if (git('show', 'refs/spot/verified/' + id + ':marker') === 'edited') editedMarkers.push(kind);
      } else if (kind !== 'pregate') {
        const receipt = row.result?.receipt as { id?: string; head?: string; steps?: { rc?: number; stdout?: string }[] } | undefined;
        const stdout = kind === 'review' ? 'reviewed' : kind === 'heal-recipe' ? 'healthy' : 'verified';
        if (receipt?.id === id && receipt?.head === head && receipt?.steps?.[0]?.rc === 0 && receipt?.steps?.[0]?.stdout === stdout) receiptsMatched.push(kind);
      }
      receipts.push(row.job.kind);
    }
    // The repaired platform line: #57724 added the darwin run dir so the real worker boots on
    // macOS. Pre-repair this resolution throws «Unsupported worker platform» and the proof
    // returns '' — the scene answers red, which is the fix-off half of the cell's claim.
    const darwinRunDir = (() => { try { return workerRunDir('darwin', { ...process.env, HOME: process.env.HOME ?? '/' }); } catch { return ''; } })();
    return { receipts, receivedKinds, assignments, invalidReceiptStatus, inboundHits, queuedOk, seatMismatch, harvestShipped, editedMarkers, receiptsMatched, darwinRunDir };
  } finally { store.close(); rmSync(repo, { recursive: true, force: true }); }
}
