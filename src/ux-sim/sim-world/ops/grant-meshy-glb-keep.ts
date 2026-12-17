import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { FAKE_MESHY_GLB, FAKE_MESHY_KEY, gen3dRecoveryFixture } from '../simkit/atelier-gen3d-recover.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRANT-MESHY-GLB-KEEP',
  title: 'Meshy GLBs survive signed link expiry for the owning seat',
  async run(ctx) {
    const f = gen3dRecoveryFixture({ root: join(ctx.universeRoot, 'glb-keep'), job: 'text-to-3d', finish: 'SUCCEEDED' });
    try {
      const settled = () => f.store.db.query<{ job_ref: string }, []>(
        "SELECT job_ref FROM compute_grant_ledger WHERE kind='settle'",
      ).get()?.job_ref;
      let copiedRun: string | undefined;
      let signed = '';
      let expired = false;
      let copies = 0;
      const asset = (url: string) => {
        if (expired) return new Response(null, { status: 403 });
        assert.equal(new URL(url).host, 'assets.meshy.test');
        assert.ok(new URL(url).searchParams.has('Signature'));
        return new Response(FAKE_MESHY_GLB);
      };
      const files = new GrantFiles(f.store.db, join(f.root, 'files'), () => f.policy.files, {
        now: f.now,
        fetch: async (url) => {
          copies++;
          copiedRun = settled();
          signed = url;
          return asset(url);
        },
      });
      const relay = makeGrantRelay({
        store: f.store, files, now: f.now, policy: () => f.policy, adapters: { meshy: f.adapter },
        keyFor: async () => FAKE_MESHY_KEY, peer: () => 'fixture', record: row => f.audit.push(row),
      });
      const auth = (token: string) => ({ authorization: `Bearer ${token}` });
      const response = await relay.handle(new Request('https://relay.test/v1/grant/run', {
        method: 'POST', headers: auth(f.owner.token), body: JSON.stringify({ job: f.job, input: f.input }),
      }));
      assert.equal(response.status, 200);
      const run = settled();
      assert.ok(run);
      assert.equal(copiedRun, run);
      const url = `https://relay.test/v1/grant/files/${run}`;
      const { output } = await response.json() as { output: Record<string, unknown> };
      assert.equal(output.fileUrl, url);
      assert.equal(output.modelUrl, url);
      const path = join(files.root, f.grant.id, f.owner.seat, `${run}.glb`);
      assert.ok(readFileSync(path).equals(FAKE_MESHY_GLB));

      const row = files.row(run);
      assert.ok(row);
      assert.deepEqual(row, {
        run, grant_id: f.grant.id, seat_id: f.owner.seat, job: 'text-to-3d', status: 'kept',
        reason: null, ext: 'glb', created_at: new Date(f.now()).toISOString(),
        sha256: '3f2c6471cee55726cb7fca044d5b618a313cdd016ad004a59d5da072530141d1', bytes: 64,
      });
      const ledger = f.store.db.query('SELECT * FROM compute_grant_ledger').all();
      assert.ok(!/assets\.meshy\.test|Signature=|glTF/.test(JSON.stringify([ledger, f.audit])));
      ctx.recorder.event('grant.file.kept', { settledBeforeCopy: true, bytes: row.bytes, sha256: row.sha256 });

      expired = true;
      assert.equal(asset(signed).status, 403);
      const download = (token: string) => relay.handle(new Request(url, { headers: auth(token) }));
      // COMPUTE-GRANT §9e — sweep removes copies older than 30 days.
      assert.equal(f.policy.files.retainDays, 30);
      f.advance(30 * 86_400_000);
      assert.equal(files.sweep(), 0);
      const denied = await download(f.other.token);
      assert.equal(denied.status, 403);
      const got = await download(f.owner.token);
      assert.equal(got.status, 200);
      assert.ok(Buffer.from(await got.arrayBuffer()).equals(FAKE_MESHY_GLB));
      assert.equal(copies, 1);
      f.advance(1);
      assert.equal(files.sweep(), 1);
      assert.equal(existsSync(path), false);
      const gone = await download(f.owner.token);
      assert.equal(gone.status, 410);
      ctx.recorder.event('grant.file.download', { copies, owner: got.status, other: denied.status, swept: gone.status });
      return { ok: true };
    } finally { f.close(); }
  },
}];
