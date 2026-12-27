import grantPolicy from '../../../../graphs/policies/compute-grant.yaml';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { holdMicros, parseGrantPolicy, newSeatToken } from '../../../kit/compute-grant/policy.js';
import { redeemCode } from '../../../kit/compute-grant/client.js';
import { codexConfigPath, codexEnvPath, configureMeshySeat } from '../../../kit/compute-grant/codex-setup.js';
import { meshyAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRANT-MESHY-IN-CODEX', title: 'A Codex seat can spend one Meshy share and download the kept GLB',
  async run(ctx) {
    const policy = parseGrantPolicy(grantPolicy);
    const base = 'https://' + policy.relay.bind;
    policy.relay.publicBase = base;
    const job = 'text-to-3d';
    const cost = holdMicros(policy.jobs[job]!);
    const key = 'synthetic-provider-key';
    const audit: GrantAuditRow[] = [];
    let calls = 0;
    let clock = Date.parse('2027-01-01T00:00:00Z');
    const now = () => clock;
    const store = new GrantStore(':memory:', () => new Date(now()));
    try {
      const grant = store.createGrant({ provider: 'meshy', label: 'Simulation', secretRef: 'sim', budgetMicros: cost * 3,
        perSeatMicros: cost, expiresAt: '2027-01-02T00:00:00Z', allow: [job, 'image-to-3d'], runsPerHour: 3, concurrent: 1 });
      const code = store.share(grant.id, 1, null).code;
      const bytes = Buffer.alloc(4096);
      bytes.write('glTF');
      const files = new GrantFiles(store.db, join(ctx.universeRoot, 'files'), () => policy.files,
        { now, fetch: async () => new Response(bytes) });
      const adapter = meshyAdapter({ apiBase: base, now, sleep: async ms => { clock += ms; }, fetch: async (_, init) => {
        if (init.method === 'POST') {
          calls++;
          assert.equal(JSON.parse(String(init.body)).prompt, 'wooden chair');
          return Response.json({ result: '0193a1b2-task-0001' }, { status: 202 });
        }
        return Response.json({ id: '0193a1b2-task-0001', status: 'SUCCEEDED', model_urls: { glb: base + '/model.glb' }, thumbnail_url: base + '/' + key });
      } });
      const relay = makeGrantRelay({ store, now, policy: () => policy, files, adapters: { meshy: adapter },
        keyFor: async () => key, peer: () => 'sim', record: r => audit.push(r) });
      const redeem = await relay.handle(new Request(base + '/v1/grant/redeem', { method: 'POST',
        body: JSON.stringify({ code, install: 'simulation-device', name: 'sim' }) }));
      const { token, seat } = await redeem.json() as { token: string; seat: string };
      assert.ok(token);
      const call = { name: job, arguments: { prompt: 'wooden chair' } };
      async function rpc(method: string, params = {}, auth = token, status = 200) {
        const response = await relay.handle(new Request(base + '/mcp', { method: 'POST',
          headers: auth ? { authorization: 'Bearer ' + auth } : {},
          body: JSON.stringify({ jsonrpc: '2.0', id: 'turn', method, params }) }));
        assert.equal(response.status, status, method + " HTTP " + response.status + " expected " + status);
        const wire = await response.text();
        assert.ok(!wire.includes(key) && !wire.includes(token));
        const message = JSON.parse(wire);
        if (status === 200) assert.equal(message.id, 'turn');
        else assert.ok(message.error);
        return message.result;
      }
      assert.ok((await rpc('initialize', { protocolVersion: '2025-06-18' })).capabilities.tools);
      const initialized = await relay.handle(new Request(base + '/mcp', { method: 'POST',
        headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }));
      assert.equal(initialized.status, 202);
      assert.deepEqual((await rpc('tools/list')).tools.map((t: { name: string }) => t.name), [job]);
      for (const bad of ['', newSeatToken()]) await rpc('tools/call', call, bad, 401);
      for (const name of ['image-to-3d', 'image-to-3d-meshy']) await rpc('tools/call', { ...call, name }, token, 403);
      assert.equal(calls, 0);
      const result = await rpc('tools/call', call);
      const link = result.content[0].text;
      assert.ok(link.startsWith(base + '/v1/grant/files/'), link);
      const file = await relay.handle(new Request(link, { headers: { authorization: 'Bearer ' + token } }));
      assert.equal(file.status, 200);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
      const exhausted = await rpc('tools/call', call);
      assert.equal(exhausted.isError, true);
      assert.match(exhausted.content[0].text, /used your share/);
      store.revokeSeat(grant.id, seat);
      await rpc('tools/call', call, token, 403);
      await rpc('tools/list', {}, token, 403);
      assert.equal(calls, 1);
      const rows = store.db.query('SELECT kind,job_ref FROM compute_grant_ledger ORDER BY rowid').all();
      assert.deepEqual(rows, ['hold', 'settle', 'release'].map(kind => ({ kind, job_ref: link.split('/').pop() })));
      assert.ok(!JSON.stringify(audit).includes(key));

      // A second seat exercises the same client entry used by redeem, without altering the original MCP journey.
      const setupCode = store.share(grant.id, 1, null).code;
      const home = join(ctx.universeRoot, 'codex-home');
      const codex = { home, platform: process.platform };
      mkdirSync(join(home, '.codex'), { recursive: true });
      const configPath = codexConfigPath(home), envPath = codexEnvPath(home);
      const originalConfig = Buffer.from('# existing config\nmodel = "scene"\n');
      const originalEnv = Buffer.from('# existing environment\nOTHER=scene\n');
      writeFileSync(configPath, originalConfig);
      writeFileSync(envPath, originalEnv);
      const setup = await redeemCode(setupCode, { install: 'codex-setup-device', name: 'sim',
        seatsPath: join(home, 'seats.json'), relay: base, now: () => new Date(now()), meshyCodex: codex,
        fetch: (url, init) => relay.handle(new Request(url, init)) });
      assert.equal(setup.ok, true, `C2 expected successful redeem, observed ${JSON.stringify(setup)}`);
      if (!setup.ok) throw new Error('C2 redeem did not return a seat');
      const setupToken = setup.seats[0]!.token;
      const config = readFileSync(configPath, 'utf8');
      const env = readFileSync(envPath, 'utf8');
      const table = (Bun.TOML.parse(config) as any).mcp_servers?.['elanous-meshy'];
      assert.deepEqual(table, { url: base + '/mcp', bearer_token_env_var: 'ELANOUS_MESHY_SEAT' },
        `C2 expected URL and environment variable only, observed ${JSON.stringify(table)}`);
      assert.ok(!config.includes(key) && !config.includes(setupToken), 'C2 expected no key or seat token in config');
      assert.ok(env.includes(`ELANOUS_MESHY_SEAT=${setupToken}`), 'C2 expected seat token in environment file');
      assert.equal(configureMeshySeat(codex), true, 'C2 expected undo to remove Meshy setup');
      assert.deepEqual(readFileSync(configPath), originalConfig, 'C2 expected byte-exact config restoration');
      assert.deepEqual(readFileSync(envPath), originalEnv, 'C2 expected byte-exact environment restoration');
      ctx.recorder.event('meshy.download', { status: file.status, calls });
      return { ok: true };
    } finally { store.close(); }
  },
}];
