import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSeats, redeemCode } from '../../../kit/compute-grant/client.js';
import { applyClassLlm } from '../../../kit/compute-grant/codex-setup.js';
import { syncGrantKeys, type LlmKeysClient, type ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { makeLlmRelay } from '../../../kit/compute-grant/llm-relay.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { createStudioRegistry } from '../../../kit/studio-mcp/registry.js';
import { createSeatImageRunner } from '../../../kit/studio-mcp/runner-image.js';
import { createSeatGen3dRunner } from '../../../kit/studio-mcp/runner-seat.js';
import { createStudioServer } from '../../../kit/studio-mcp/server.js';
import type { SimWorldScenario } from '../types.js';

// One synthetic charge consumes the entire fixture seat. No live price is inferred here.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFTkAAAAASUVORK5CYII=';
const origin = 'http://relay.test';
const now = () => Date.parse('2027-01-04T01:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-IMAGE-RELAY',
  title: 'Studio saves one class-funded booth PNG through the pinned image relay',
  async run(ctx) {
    const home = ctx.universeRoot;
    const seatsPath = join(home, 'seats.json');
    const cwd = join(realpathSync(home), 'workspace');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'brief.txt'), 'Booth');
    const store = new GrantStore(':memory:', () => new Date(now()));
    try {
      const policy = loadGrantPolicy();
      const surface = policy.llmKeys['openrouter-relay']!.surfaces.openai!;
      assert.ok(surface.image);
      // One picture uses up the whole share, and the share is the smallest one that opens the pictures.
      const share = surface.image.fromPerSeatMicros ?? 39_000;
      const route = '/llm/openai/' + surface.image.path;
      const grant = store.createGrant({
        label: 'Class', provider: 'openrouter-relay', secretRef: 'fixture', allow: ['llm-key'],
        expiresAt: '2027-01-04T14:59:59Z', budgetMicros: share * 2, perSeatMicros: share, runsPerHour: 0, concurrent: 0,
      });
      const code = store.share(grant.id, 1, null).code;
      const keys: ProviderKeyInfo[] = [];
      const client: LlmKeysClient = {
        async create(info) {
          keys.push({ ...info, hash: 'fixture', disabled: false, usageUsd: 0 });
          return { hash: 'fixture', key: 'fixture-provider-key' };
        },
        async list() { return keys; },
        async get(hash) { return keys.find(k => k.hash === hash) ?? null; },
        async disable() { throw new Error('unexpected disable'); },
        async enable() { throw new Error('unexpected enable'); },
      };
      const audit: unknown[] = [];
      const deps = { store, policy: () => policy, now, llmKeysFor: async () => client, record: (row: unknown) => audit.push(row) };
      const calls: Request[] = [];
      const llm = makeLlmRelay({ ...deps, fetch: async (url, init) => {
        calls.push(new Request(url, init));
        keys[0]!.usageUsd += share / 1e6;
        return Response.json({ data: [{ b64_json: png }], usage: { cost: share / 1e6 } });
      } });
      const relay = makeGrantRelay({ ...deps, llm, adapters: {}, keyFor: async () => null, peer: () => 'fixture' });
      const via = async (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
      const redeemed = await redeemCode(origin + '/g/' + code, {
        install: 'install-studio-0001', name: 'studio', now: () => new Date(now()), seatsPath, fetch: via,
        onLlm: (setup, context) => applyClassLlm(setup, { home, platform: 'win32', env: {}, protect: path => chmodSync(path, 0o600) }, context.grant),
      });
      assert.ok(redeemed.ok && redeemed.llm?.applied, 'Windows setup failed');
      const seat = readSeats(seatsPath)[0]!;
      const studio = createStudioServer(createStudioRegistry(), {
        cwd, runner: createSeatGen3dRunner({ seatsPath }), imageRunner: createSeatImageRunner({ seatsPath, now, fetch: via }),
      });
      const reply = await studio({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'image', arguments: { prompt: '부스 배경 이미지 만들어줘' } } });
      assert.equal(calls.length, 1);
      const request = calls[0]!;
      assert.equal(request.url, surface.upstream + '/' + surface.image.path);
      assert.equal(request.method, 'POST');
      assert.ok(request.headers.get('authorization') === 'Bearer fixture-provider-key');
      const body = await request.text();
      assert.ok(!JSON.stringify([request.url, [...request.headers], body]).includes(seat.token));
      assert.deepEqual(JSON.parse(body), {
        prompt: '부스 배경 이미지 만들어줘', model: surface.image.model, n: 1, response_format: 'b64_json',
      });
      const result = reply?.result as { structuredContent?: { png_path?: string } } | undefined;
      assert.equal(result?.structuredContent?.png_path, join(cwd, 'image.png'));
      assert.equal(readFileSync(join(cwd, 'image.png')).toString('base64'), png);
      assert.equal(readFileSync(join(cwd, 'brief.txt'), 'utf8'), 'Booth');

      const refuse = async (path: string, model: string, status: number, code: string, message: string) => {
        const response = await via(origin + path, { method: 'POST', headers: { authorization: 'Bearer ' + seat.token },
          body: JSON.stringify({ model, prompt: 'another' }) });
        assert.equal(response.status, status);
        const error = (await response.json()).error;
        assert.equal(error.code, code);
        assert.equal(error.message, message);
        assert.equal(calls.length, 1);
      };
      for (const method of ['GET', 'HEAD', 'PUT']) {
        const response = await via(origin + route, { method, headers: { authorization: 'Bearer ' + seat.token } });
        assert.equal(response.status, 404, method);
        assert.equal(calls.length, 1);
      }
      await refuse(route + '?model=other', '', 404, 'path-not-allowed', 'Not available through the class relay.');
      const secretPrompt = await via(origin + route, {
        method: 'POST', headers: { authorization: 'Bearer ' + seat.token },
        body: JSON.stringify({ prompt: 'draw ' + seat.token }),
      });
      assert.equal(secretPrompt.status, 400);
      assert.equal(calls.length, 1);
      await refuse(route, 'other/image', 403, 'model-not-allowed', 'That model is not part of the class credit.');
      await refuse(route + '/edits', '', 404, 'path-not-allowed', 'Not available through the class relay.');
      keys[0]!.disabled = true;
      await syncGrantKeys(store, client, grant.id, now());
      const [charged] = store.keys(grant.id, { seatId: seat.seat });
      assert.equal(charged?.final_usage_micros, share);
      await refuse(route, '', 402, 'seat-cap-reached', 'You have used your share of the class credit.');
      store.revokeGrant(grant.id);
      await refuse(route, '', 403, 'grant-revoked', 'The class session has ended.');
      assert.equal(keys.length, 1);
      const visible = JSON.stringify([reply, audit]);
      assert.ok(!visible.includes(seat.token) && !visible.includes('fixture-provider-key'));
      ctx.recorder.event('studio.image', { providerCalls: calls.length, syntheticUsageMicros: charged.final_usage_micros });
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
