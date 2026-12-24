import { prewarmSeed } from './spot-prewarm-fixture.js';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { loadSpotPolicy, nodeHand, type SpotDeps } from '../../../res-graphs/spot-workers';

import { expect, test } from 'bun:test';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy';
import { spotJobs, pullPolicy } from '../../../kit/compute-grant/spot-jobs';
import { expectSpot } from '../../../kit/compute-grant/spot';
import { GrantStore } from '../../../kit/compute-grant/store';
import { makeGrantRelay } from '../../../kit/compute-grant/relay';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server';
import { RelayAdmission } from '../../../llm/brain-relay/admission';
import { RELAY_OFF } from '../../../llm/brain-relay/policy';

test('gateway client → grant → HQ, seat hold and revocation fence the next turn', async () => {
  const store = new GrantStore(':memory:');
  const policy = loadGrantPolicy();
  const identity = policy.spot!;
  const instanceId = 'i-01234567';
  expectSpot(store.db, identity, { instanceId, region: Object.keys(identity.certificates)[0]!,
    accountId: '1'.repeat(12), roles: ['hand'], pool: 'sim' });
  const token = 'est_' + sha256(crypto.randomUUID());
  store.db.run('UPDATE expected_cells SET token_sha256=?,expires=lease WHERE instance=?', [sha256(token), instanceId]);
  const key = crypto.randomUUID();
  const id = 'synthetic';
  const hqPolicy = { ...RELAY_OFF, enabled: true, order: [id],
    backends: { [id]: { id, route: id, payer: id, maxSessions: policy.spotBrain!.concurrent, enabled: true } } };
  const peer = '100.64.0.9';
  const hq = makeBrainRelayHandler({ token: () => key, policy: () => hqPolicy, admission: new RelayAdmission(hqPolicy),
    tailnetPeer: () => peer, refOf: () => ({ ref: id, provider: id }), endSession: () => 0, record() {},
    provider: () => ({ name: id, defaultModel: id, available: () => true, async *chat() {},
      async *streamChat() { yield { type: 'text', delta: 'answer' }; } }) });
  let fallbacks = 0;
  const sent: string[] = [];
  const relay = makeGrantRelay({ policy: () => policy, store, adapters: {}, peer: () => null, record() {}, keyFor: async () => null,
    spot: { url: () => 'http://' + peer, token: async () => key, send: req => {
      sent.push(req.headers.get('authorization')!);
      return hq.handle(req);
    } } });
  let bearer = token;
  const client = makeHqRelayProvider(id, { url: () => policy.redeem.defaultRelay + '/v1/spot/brain', token: () => bearer,
    log() {}, fallback: async () => { fallbacks++; return null; },
    fetch: (async (url, init) => relay.handle(new Request(String(url), init))) as typeof fetch });
  async function turn() {
    let answer = '';
    for await (const text of client.chat([{ role: 'user', content: 'test' }])) answer += text;
    return answer;
  }
  expect(await turn()).toBe('answer');
  const usage = store.db.query<{tokens:number}, []>('SELECT tokens FROM spot_brain_holds').get()!;
  expect(usage.tokens).toBeGreaterThan(policy.spotBrain!.maxOutput);
  identity.hourly.brainTokens = usage.tokens;

  await expect(turn()).rejects.toThrow('seat-cap-reached');
  identity.hourly.brainTokens *= 3;
  policy.spotBrain!.turns = 1;
  await expect(turn()).rejects.toThrow('rate-limited');
  policy.spotBrain!.turns = 3;
  const jobs = spotJobs(store.db, pullPolicy(identity));
  jobs.admin('enqueue', { id, kind: 'fleet-goal', host: instanceId, ref: id, head: sha256(id).slice(0, 40),
    steps: [id], budget: identity.ttl, deadline: Date.now() + identity.ttl, version: id, policyHash: sha256(id),
    bundle_url: policy.redeem.defaultRelay!, sha256: sha256(id) });
  const lease = await relay.handle(new Request(policy.redeem.defaultRelay + '/v1/spot/lease', { headers: { authorization: 'Bearer ' + token } }));
  const job = await lease.json() as { brainToken: string; lease: string };
  bearer = job.brainToken;
  expect(await turn()).toBe('answer');
  expect(jobs.submit({ seat: instanceId, host: instanceId, roles: ['fleet-goal'] }, 'result',
    { id, lease: job.lease, artifact: { sha256: sha256(id) } })).toBe(true);
  await expect(turn()).rejects.toThrow('unknown-seat');
  bearer = token;
  store.db.run('DELETE FROM expected_cells');
  await expect(turn()).rejects.toThrow('unknown-seat');
  expect(sent).toEqual(['Bearer ' + key, 'Bearer ' + key]);
  expect(fallbacks).toBe(0);
  store.db.close();
});

test('a big implementation turn passes, settles to the reported usage and both hour caps still refuse', async () => {
  const store = new GrantStore(':memory:');
  const policy = loadGrantPolicy();
  const identity = policy.spot!, brain = policy.spotBrain!;
  const seats = ['i-01234567', 'i-89abcdef'].map(instanceId => {
    expectSpot(store.db, identity, { instanceId, region: Object.keys(identity.certificates)[0]!, accountId: '1'.repeat(12), roles: ['hand'], pool: 'sim' });
    const token = 'est_' + sha256(crypto.randomUUID());
    store.db.run('UPDATE expected_cells SET token_sha256=?,expires=lease WHERE instance=?', [sha256(token), instanceId]);
    return token;
  });
  const P90_INPUT = 90_538; // Source: the p90 turn of HQ's relay audit 12-22
  let done: object = { usage: { inputTokens: P90_INPUT, outputTokens: 299 } };
  const relay = makeGrantRelay({ policy: () => policy, store, adapters: {}, peer: () => null, record() {}, keyFor: async () => null,
    searchProviders: async () => [{ id: 'sim', displayName: 'Sim', available: () => true,
      search: async () => ({ providerName: 'Sim', durationMs: 1, hits: [] }) }],
    spot: { url: () => 'http://100.64.0.9', token: async () => 'synthetic', send: async () => {
      // The usage line arrives split across chunks and after other lines.
      const wire = JSON.stringify({ event: { type: 'text', delta: '답' } }) + '\n' + JSON.stringify({ done }) + '\n';
      const bytes = new TextEncoder().encode(wire), at = [bytes.indexOf(10) + 1, bytes.length - 9];
      return new Response(new ReadableStream({ start(c) {
        for (const part of [bytes.slice(0, at[0]), bytes.slice(at[0], at[1]), bytes.slice(at[1])]) c.enqueue(part);
        c.close();
      } }), { headers: { 'content-type': 'application/x-ndjson' } });
    } } });
  // Bytes, not tokens: about four per token for code.
  const turn = async (seat = 0) => {
    const r = await relay.handle(new Request(policy.redeem.defaultRelay + '/v1/spot/brain', { method: 'POST', headers: { authorization: 'Bearer ' + seats[seat] },
      body: JSON.stringify({ backend: 'x', capsule: 'c', messages: [{ role: 'user', content: 'x'.repeat(P90_INPUT * 4) }] }) }));
    const body = await r.text();
    await Bun.sleep(0);
    return r.ok ? 'ok' : JSON.parse(body).error.code;
  };
  const held = () => store.db.query<{ n: number }, []>('SELECT sum(tokens) n FROM spot_brain_holds').get()!.n;
  expect(await turn()).toBe('ok');
  expect(held()).toBe(P90_INPUT + 299);
  done = {};
  expect(await turn()).toBe('ok');
  const estimate = held() - (P90_INPUT + 299);
  // Source: #50490 — graphs/policies/compute-grant.yaml bytes_per_token and max_output; the fixture sends four bytes per input token.
  expect(estimate).toBeGreaterThan(P90_INPUT + brain.maxOutput);
  identity.hourly.brainTokens = held();
  expect(await turn()).toBe('seat-cap-reached');
  expect(await turn(1)).toBe('ok');
  identity.hourly.brainTokens *= 3;
  brain.tokensAll = held();
  expect(await turn(1)).toBe('relay-cap-reached');
  const searchRes = await relay.handle(new Request(policy.redeem.defaultRelay + '/v1/spot/search', {
    method: 'POST', headers: { authorization: 'Bearer ' + seats[1] },
    body: JSON.stringify({ op: 'probe' }),
  }));
  expect(searchRes.status).toBe(200);
  store.db.close();
});

test('gateway golden, user-data and env scan clean, incremental fetch works and push fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-image-'));
  const bake = resolve('scripts/dr/spot-gateway-image.sh');
  try {
    const result = spawnSync('bash', ['-e'], { cwd: root, encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', BAKE: bake }, input: `
      git init -q -b main seed
      ${prewarmSeed}
      commit() {
        echo "$1" >> seed/file
        git -C seed add file
        git -C seed -c user.name=sim -c user.email=sim@example.invalid commit -qm update
        git -C seed update-ref refs/remotes/origin/main HEAD
      }
      commit base
      git -C seed bundle create "$PWD/base" refs/remotes/origin/main
      echo 'https://user:password@example.invalid' > .git-credentials
      echo 'ELANOUS_SPOT_POOL=fixture' > env
      echo 'exec eln spot cell' > boot
      bash "$BAKE" bake image "$PWD/base" boot env
      # The executable contains credential vocabulary, not worker credential state.
      cmp "$(command -v bun)" image/.local/share/elanous/spot-heal/bun
      # The prewarmed image carries repo modules, so scan the configuration, user-data and environment only.
      ! grep -Ei 'password|credential|OPENROUTER_API_KEY|BRAIN_RELAY_TOKEN' image/source/.git/config boot env || exit 1
      test ! -e image/.git-credentials
      commit next
      cat > gcloud <<'STORAGE'
#!/bin/bash
case "$2" in
  buckets) echo enforced ;;
  cp) test "$3" = --quiet && cp "$4" "$PWD/inc" ;;
  *) exit 1 ;;
esac
STORAGE
      chmod +x gcloud
      ELANOUS_SPOT_GCS_BUCKET=gs://fixture PATH="$PWD:$PATH" bash "$BAKE" daily seed "$(git -C seed rev-parse HEAD~)" > receipt
      grep -Fq "$(sha256sum inc | cut -d' ' -f1)" receipt
      bash "$BAKE" refresh image/source "$PWD/inc" "$(git -C seed rev-parse HEAD)" "$(cut -d' ' -f2 receipt)"
      cmp seed/file image/source/file
      if git -C image/source push origin HEAD:main 2>/dev/null; then exit 1; fi
      echo 'ELANOUS_BRAIN_RELAY_TOKEN=fixture' >> env
      if bash "$BAKE" bake refused "$PWD/base" boot env; then exit 1; fi
    ` });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('Gateway image refused');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('gateway refuses manual leases, tailnet still leases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-lease-'));
  const leased: string[] = [];
  try {
    mkdirSync(join(root, 'spot-workers'));
    const workers = ['gateway', 'tailnet'].map(transport => ({ host: transport, transport, state: 'ready' }));
    writeFileSync(join(root, 'spot-workers/fleet.json'), JSON.stringify({ workers }));
    const deps = { root, now: new Date(), policy: loadSpotPolicy(), lease: async (host: string) => {
      leased.push(host); return { ok: true, detail: '' };
    } } as unknown as SpotDeps;
    for (const { host } of workers) await nodeHand(deps, 'hand-lease', host);
    expect(leased).toContain('tailnet');
    expect(leased).not.toContain('gateway');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
