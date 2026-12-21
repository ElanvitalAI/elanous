import { expect, test } from 'bun:test';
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

test('supervisors/GOAL-SPOT-PULL-QUEUE-ALL-WORK-PROOF · outbound only, HQ reads nine terminal receipts', async () => {
  const store = new GrantStore(':memory:'), repo = mkdtempSync(join(tmpdir(), 'pull-work-'));
  const policy = loadGrantPolicy(), p = policy.spot!, jobs = spotJobs(store.db, pullPolicy(p));
  const target = 'i-' + sha256(repo).slice(0, 8), host = crypto.randomUUID(), base = 'https://relay.invalid';
  const token = 'est_' + sha256(crypto.randomUUID()), file = join(repo, 'source'), artifact = join(repo, 'artifact');
  const git = (...args: string[]) => gitText(repo, args);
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
      download(_: string, path: string, digest: string) {
        expect(bundleHash(artifact)).toBe(digest);
        copyFileSync(artifact, path);
      },
    };
    const receipts: string[] = [];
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
        if (String(url) !== base + '/v1/spot/brain') throw Error('Inbound transport forbidden');
        const event = kind !== 'review' && !turns++ ? { type: 'tool_call', id, name: 'RunShell', args: { command: 'printf edited > marker' } }
          : { type: 'text', delta: 'reviewed' };
        return new Response([JSON.stringify({ event }), '{"done":true}'].join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
      };
      const done = Promise.withResolvers<void>();
      const worker = pullLoop(base, token, (url, init) => relay.handle(new Request(url, init)), async (job, signal, post, hooks) => {
        try {
          expect(job.kind).toBe(kind);
          if (kind === 'heal-recipe') {
            const invalid = await relay.handle(new Request(base + '/v1/spot/result', { method: 'POST',
              headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ id, lease: job.lease,
                receipt: { id, head, steps: [{}] } }) }));
            expect(invalid.status).toBe(409);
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
      if (queued && kind !== 'mission' && kind !== 'rail-canary') expect(queued.outcome(await queued.wait()).rc).toBe(0);
      const row = port.result(id);
      expect(row.result?.seat).toBe(target);
      if (kind === 'mission' || kind === 'rail-canary' || kind === 'fleet-goal' || kind === 'land-repair') {
        expect(harvestGateway(repo, id, host, port)).toContain('CAPSULE_SHIP');
        expect(git('show', 'refs/spot/verified/' + id + ':marker')).toBe('edited');
      } else if (kind !== 'pregate') {
        expect(row.result?.receipt).toMatchObject({ id, head, steps: [{ rc: 0, stdout: kind === 'review' ? 'reviewed' : kind === 'heal-recipe' ? 'healthy' : 'verified' }] });
      }
      receipts.push(row.job.kind);
    }
    expect(new Set(receipts).size).toBe(9);
  } finally { store.close(); rmSync(repo, { recursive: true, force: true }); }
}, 30000);
