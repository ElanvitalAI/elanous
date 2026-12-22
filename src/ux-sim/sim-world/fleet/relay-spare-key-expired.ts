// RELAY-SPARE-KEY-EXPIRED. S: on 12-22 four child harnesses whose brain was HQ's relay ended in a minute with no tool call, and were filed as
// «nothing to change» with a warning about the tree's age as the reason. Q: may a key the turn never asked for stop it? A: no. The lease reader,
// the fallback list, the relay client and the report below are the shipped ones; the lease, the relay and the transcript are synthetic (the
// transcript's lines are the recorded ones). Observation: `standby-key-expired`. Decision: the brain in use. Recovery: a named failure.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _resetKeyCacheForTests } from '../../../config.js';
import { _explainAndLogFallbackCandidatesForTest } from '../../../llm.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { getZaiApiKey, makeZaiCodingPlanProvider, zaiStandsBy } from '../../../llm/zai-coding-plan.js';
import { STATIC_LEASE_COPY_FORMAT, staticLeaseCopyPath, staticLeaseMetaPath } from '../../../secret/static-lease-consumer.js';
import { buildImplementReport } from '../../../self-implement/off-diff-evidence.js';
import type { SimWorldScenario } from '../types.js';

const SAID = `⚠️ 이 작업 트리는 origin/main보다 22개 커밋 뒤처져 있습니다 — 이미 병합된 수리를 확인하세요.
[elanous] provider: openrouter / hq:agy · not configured
❌ 자격 없음 · 정적 키 임대 만료 · zai_api_key · lease sl_x · expiresAt 2026-12-22T08:38:00.659Z`;

const COPY = 'synthetic';
/** A scene that can read a key of the machine it runs on must fail before it does anything with it, and must not say what it read. */
export function onlySyntheticKey(): void {
  let read: string | undefined;
  try { read = getZaiApiKey(); } catch { return; }
  if (read !== undefined && read !== COPY) throw new Error('a key that is not the synthetic one is in reach of this scene');
}
/** Run with a Z.ai lease that ends at `endsAt` in an instance of its own. */
export async function withZaiLease<T>(root: string, endsAt: number, run: () => Promise<T> | T): Promise<T> {
  const names = ['ELANOUS_LLM_MODE', 'ELANOUS_STATE_DIR', 'ELANOUS_KEEP_ENV_KEYS', 'ELANOUS_KEY_CACHE_DIR', 'ZAI_API_KEY'] as const, before = names.map(n => process.env[n]);
  mkdirSync(join(root, 'secrets-lease/meta'), { recursive: true, mode: 0o700 }); mkdirSync(join(root, 'secrets-lease/copies'), { recursive: true, mode: 0o700 });
  const home = realpathSync(root), copyPath = staticLeaseCopyPath(home, 'zai_api_key');
  writeFileSync(copyPath, COPY, { mode: 0o600 });
  writeFileSync(staticLeaseMetaPath(home, 'zai_api_key'), JSON.stringify({ format: STATIC_LEASE_COPY_FORMAT, leaseId: 'sl_sim', kind: 'static', id: 'zai', cacheName: 'zai_api_key',
    target: 'sim', issuedAt: new Date(endsAt - 3_600_000).toISOString(), expiresAt: new Date(endsAt).toISOString(), copyPath }), { mode: 0o600 });
  for (const n of names) delete process.env[n]; // no real key of this machine may be read here
  process.env.ELANOUS_LLM_MODE = 'real'; /* the real list of brains is read; no brain is called */ process.env.ELANOUS_STATE_DIR = home; process.env.ELANOUS_KEY_CACHE_DIR = join(home, 'no-cache'); _resetKeyCacheForTests();
  try { onlySyntheticKey(); return await run(); } finally {
    names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; });
    _resetKeyCacheForTests();
  }
}
const said = (run: () => unknown): string => { try { return `went on: ${JSON.stringify(run())}`; } catch (e) { return `stopped: ${String((e as Error).message).slice(0, 60)}`; } };
const report = (transcript: string, toolCalls: number, reached = false, bootReason?: string) => { const r = buildImplementReport(transcript, { changed: false, toolCalls, reached, timedOut: false, ...(bootReason ? { bootReason } : {}) }); return { reason: r.abortReason, first: r.summary.split('\n')[0] }; };

const CASES: Record<string, { title: string; run(root: string): Promise<unknown> | unknown; ok(r: never): boolean }> = {
  'RELAY-SPARE-KEY-EXPIRED': { title: 'A relayed turn goes on although the lease of a spare brain has ended',
    run: root => withZaiLease(root, Date.now() - 60_000, () => said(() => _explainAndLogFallbackCandidatesForTest(['hq-relay'], ['zai', 'openrouter']))),
    ok: (r: string) => r.startsWith('went on') && !r.includes('glm') && !r.includes('openrouter') },
  'RELAY-SPARE-KEY-ALIVE': { title: 'A lease that is alive still leaves the spare brain on the list',
    run: root => withZaiLease(root, Date.now() + 3_600_000, () => said(() => zaiStandsBy())), ok: (r: string) => r === 'went on: true' },
  'RELAY-SPARE-KEY-IN-USE': { title: 'The same ended lease still stops the turn that runs on it',
    run: root => withZaiLease(root, Date.now() - 60_000, async () => {
      let asked = 0;
      const glm = makeZaiCodingPlanProvider({ provider: 'glm', model: 'synthetic' } as never, { makeCompat: () => { asked++; return {} as never; }, openRouterKey: () => undefined, quotaSnapshot: () => null } as never);
      try { for await (const _ of glm.streamChat!([{ role: 'user', content: 'go' }], {} as never)) { /* nothing is expected */ } return { asked, end: 'answered' }; } catch (e) { return { asked, end: String((e as Error).message).slice(0, 60) }; }
    }), ok: (r: { asked: number; end: string }) => r.asked === 0 && r.end.startsWith('자격 없음 · 정적 키 임대 만료') },
  'SCENE-REAL-KEY-IN-REACH': { title: 'A scene that can read a key of its machine fails, without saying the key',
    run: root => withZaiLease(root, Date.now() + 3_600_000, () => {
      process.env.ELANOUS_KEEP_ENV_KEYS = '1'; process.env.ZAI_API_KEY = 'planted-by-this-scene'; _resetKeyCacheForTests();
      return said(onlySyntheticKey);
    }), ok: (r: string) => r.startsWith('stopped: a key that is not the synthetic one') && !r.includes('planted') },
  'RELAY-SPARE-NEEDED': { title: 'When the relay fails and the spare cannot start, the failure names both',
    async run() {
      const relay = makeHqRelayProvider('agy', { url: () => 'http://127.0.0.1:9', token: () => 'synthetic', capsuleBase: () => 'sim', fetch: (async () => { throw new Error('connection refused'); }) as unknown as typeof fetch,
        fallback: async () => { throw new Error('정적 키 임대 만료 · zai_api_key'); }, log: () => {} } as never);
      try { for await (const _ of relay.streamChat!([{ role: 'user', content: 'go' }], {} as never)) { /* nothing is expected */ } return 'answered'; } catch (e) { return (e as Error).message; }
    }, ok: (r: string) => r.includes('unreachable') && r.includes('zai_api_key') },
  'CHILD-BRAIN-NEVER-STARTED': { title: 'No tool call and no end of its own is a brain that never started, and its own words come first',
    run: () => ({ dead: report(SAID, 0), silent: report('nothing at all', 0), worked: report('I read the code. Nothing to change.', 12), already: report('Already on main.', 0, true),
      boot: report(SAID, 0, false, 'the prompt was not taken'), oldError: report('I read the code.\n❌ an old failure a tool printed\nNothing to change.', 5, true) }),
    ok: (r: Record<string, { reason?: string; first?: string }>) => r.dead!.reason === 'brain-call-failed' && !!r.dead!.first?.startsWith('❌ 자격 없음') && r.silent!.reason === 'brain-call-failed'
      && r.worked!.reason === 'no-diff' && r.already!.reason === 'no-diff'
      && !!r.boot!.first?.startsWith('❌ 자격 없음') && r.oldError!.reason === 'no-diff' && r.oldError!.first === 'I read the code.' },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([id, c]) => ({ id, title: c.title,
  async run(ctx) {
    const r = await c.run(join(ctx.universeRoot, id)); ctx.recorder.event('spare-key', { r } as never);
    return c.ok(r as never) ? { ok: true as const } : { ok: false as const, reason: 'a spare key stopped the turn, or its end was filed under another cause', diff: JSON.stringify(r) };
  },
}));
