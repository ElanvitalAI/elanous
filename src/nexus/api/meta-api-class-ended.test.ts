// CLASS-RELAY-REVOKE-FEEDBACK — the real SSE chat turn (handlePromptStreamPost) on a device whose class code was withdrawn:
// a thrown provider refusal and an error stopReason both answer with the plain class notice (turn-end · end_turn) and the seat
// is cleared through the real `eln grant release` door (seat record · vault key); a refusal with no ended seat keeps its error.
// Isolated config dir and HOME · in-process relay on a loopback port · synthetic provider keys.
import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import * as coreTurnModule from '../../core-turn/run-core-turn.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { readSeats, redeemCode, seatsFile } from '../../kit/compute-grant/client.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../kit/compute-grant/llm-keys.js';
import { loadGrantPolicy } from '../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../kit/compute-grant/relay.js';
import { GrantStore } from '../../kit/compute-grant/store.js';
import { createSession } from '../../session/index.js';
import { DaemonSessionHistory } from '../../boot/daemon-runtime.js';
import { handlePromptStreamPost } from './meta-api.js';

afterEach(() => { mock.restore(); });

async function drainSse(res: Response): Promise<Array<{ event: string; data: Record<string, unknown> }>> {
  const text = await res.text();
  return text.trim().split('\n\n').flatMap((block) => { const data = block.match(/^data: (.+)$/m)?.[1]; return data ? [{ event: block.match(/^event: (.+)$/m)?.[1] ?? '', data: JSON.parse(data) as Record<string, unknown> }] : []; });
}

test('a withdrawn class key: thrown refusal and error stopReason → the plain notice as the answer · the seat cleared · no ended seat → the error stays', async () => {
  const root = mkdtempSync(join(tmpdir(), 'class-ended-sse-'));
  const oldHome = process.env.HOME;
  const oldSession = process.env.ELANOUS_SESSION_ROOT;
  const store = new GrantStore(':memory:');
  const policy = loadGrantPolicy();
  const provider = Object.keys(policy.llmKeys).find((p) => policy.llmKeys[p]!.delivery !== 'relay')!;
  const spec = policy.llmKeys[provider]!;
  const keys: ProviderKeyInfo[] = [];
  const client: LlmKeysClient = {
    async create(k) { const hash = `k${keys.length}`; keys.push({ hash, name: k.name, disabled: false, limitUsd: k.limitUsd, usageUsd: 0, expiresAt: k.expiresAt }); return { hash, key: `sim-secret-${hash}` }; },
    async list() { return keys; },
    async get(hash) { return keys.find((k) => k.hash === hash) ?? null; },
    async disable(hash) { const key = keys.find((k) => k.hash === hash); if (key) key.disabled = true; },
    async enable(hash) { const key = keys.find((k) => k.hash === hash); if (key) key.disabled = false; },
  };
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => 'p', record: () => {}, llmKeysFor: async () => client });
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => relay.handle(req) });
  try {
    process.env.HOME = join(root, 'home');
    mkdirSync(process.env.HOME, { recursive: true });
    setElanousConfigDir(join(root, 'config'));
    process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
    const seatsPath = seatsFile(effectiveInstanceRoot());
    const opts = { noAuth: true, history: new DaemonSessionHistory(), toolCwd: root, toolSurface: { kind: 'chat' as const, specs: [], dispatch: async () => ({ ok: true }) } };
    const turn = async (_label: string) => { const sessionId = createSession().id; const res = await handlePromptStreamPost(new Request('http://test/v1/prompt/stream', {
      method: 'POST', headers: { 'content-type': 'application/json', 'accept-language': 'ko-KR,ko;q=0.9' }, body: JSON.stringify({ sessionId, userText: '고마워' }),
    }), opts); if (!(res.headers.get('content-type') ?? '').includes('event-stream')) throw new Error(`not a stream: ${res.status} ${await res.text()}`); return drainSse(res); };
    const take = async (label: string) => {
      const g = store.createGrant({ label, provider, secretRef: spec.managementSecret, budgetMicros: 400000, perSeatMicros: 200000, expiresAt: '2099-01-01T00:00:00.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
      const code = store.share(g.id, 2, null).code;
      const r = await redeemCode(code, { relay: server.url.origin, install: `install-${label.replace(/\W/g, '')}`, name: 'pc', seatsPath, onLlm: async () => ({ ok: true }) });
      expect(r.ok).toBe(true);
      return g;
    };

    // no ended seat: the refusal keeps its own error (nothing cleared)
    const running = await take('Class Running');
    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async () => { throw Object.assign(new Error('openrouter HTTP 401 · 공급자 오류'), { status: 401 }); });
    const kept = await turn('s-kept');
    expect(kept.some((f) => f.event === 'error' && f.data.error === 'turn_failed' && f.data.failure === 'sign-in')).toBe(true);
    expect(readSeats(seatsPath).length).toBe(1);

    // the instructor withdraws → thrown refusal → plain Korean notice as the answer · the seat record gone
    store.revokeGrant(running.id);
    const thrown = await turn('s-thrown');
    const end = thrown.find((f) => f.event === 'turn-end');
    expect(thrown.some((f) => f.event === 'error')).toBe(false);
    expect(end?.data.stopReason).toBe('end_turn');
    expect(String(end?.data.text)).toStartWith('강사가 이 수업 세션을 종료했습니다(Class Running).');
    expect(String(end?.data.text)).toContain('정리했습니다');
    expect(String(end?.data.text)).not.toMatch(/openrouter|HTTP|401|https?:/);
    expect(readSeats(seatsPath).length).toBe(0);

    // the error-stopReason path: a turn that returns stopReason error with a 403 key-limit text → same notice
    const second = await take('Class Two');
    store.revokeGrant(second.id);
    mock.restore();
    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async () => ({ stopReason: 'error', finalText: '403 Key limit exceeded (total limit). Manage it using https://openrouter.ai/workspaces/default/keys/x' }) as never);
    const stopped = await turn('s-stop');
    const end2 = stopped.find((f) => f.event === 'turn-end');
    expect(end2?.data.stopReason).toBe('end_turn');
    expect(String(end2?.data.text)).toStartWith('강사가 이 수업 세션을 종료했습니다(Class Two).');
    expect(String(end2?.data.text)).not.toMatch(/openrouter|Key limit|https?:/);
    expect(readSeats(seatsPath).length).toBe(0);

    // a refused sign-in that the turn returns: the class notice for an ended seat, the reason of the page once no seat is left
    const third = await take('Class Three');
    store.revokeGrant(third.id);
    mock.restore();
    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async () => ({ stopReason: 'auth_rejected', finalText: '' }) as never);
    const refused = await turn('s-refused');
    expect(refused.some((f) => f.event === 'error')).toBe(false);
    const end3 = refused.find((f) => f.event === 'turn-end');
    expect(end3?.data.stopReason).toBe('end_turn');
    expect(String(end3?.data.text)).toStartWith('강사가 이 수업 세션을 종료했습니다(Class Three).');
    expect(readSeats(seatsPath).length).toBe(0);
    const seatless = await turn('s-seatless');
    expect(seatless.some((f) => f.event === 'turn-end')).toBe(false);
    expect(seatless.find((f) => f.event === 'error')?.data.failure).toBe('sign-in');
  } finally {
    server.stop(true);
    store.close();
    resetElanousConfigDir();
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    if (oldSession === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldSession;
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
