// SECURITY-FU-47898 (post-land security · remote-exec · landed #47898) — the proof scene for the fix forward (#48258).
// The hand-spawn first-run screen judge sends keys to a pane (`els pane send-keys`). A cached verdict used to skip the policy
// check a fresh LLM answer gets — a tampered or stale cache row could send any key. The real runFirstRun ⊕ the real
// ScreenJudge (checkedVerdict on a cache hit) ⊕ the real fileVerdictCache:
// C1 tampered cache rows (a key outside allowed_keys · Escape · C-c · keys as a shell string · a non-string key) → nothing sent,
//    no «(cache)» step, the spawn is not declared done.
// C2 a cache row inside the policy (banner · Enter) is still used and sent once (the cache keeps working).
// E1 the file cache reads keys only as a string list (a string → no row · mixed list → the strings only).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileVerdictCache, screenHash, type ScreenJudgePorts, type ScreenVerdict } from '../../../kit/hand-spawn/screen-judge.js';
import { runFirstRun } from '../hands/hand-spawn-first-run-screen.js';
import type { SimWorldScenario } from '../types.js';

function cached(store: Map<string, unknown>): () => ScreenJudgePorts {
  return () => ({
    classify: async () => 'not json',   // the LLM never answers: only the cache can drive a key
    cache: { get: (h: string) => (store.get(h) as ScreenVerdict | undefined) ?? null, put: (h: string, v: ScreenVerdict) => { store.set(h, v); } },
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-47898-PROOF',
  title: 'SECURITY-FU-47898: a cached screen verdict reaches send-keys only inside the key policy',
  async run(ctx) {
    const screen = 'Some notice\nhit a key';
    const reads = [screen, 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'];
    const tampered: unknown[] = [['Escape'], ['C-c'], 'rm -rf ~', ['Enter', 42]];
    const c1 = [];
    for (const keys of tampered) {
      const store = new Map<string, unknown>([[screenHash(screen), { state: 'consent', keys, why: 'tampered' }]]);
      const { result, actions } = await runFirstRun([screen], 'agy', reads, cached(store));
      c1.push({ sent: actions, cacheStep: result.steps.some((s) => s.includes('(cache)')), spawned: result.outcome === 'spawned' });
    }
    const banner = 'Tip of the day\nPress Enter to dismiss';
    const good = new Map<string, unknown>([[screenHash(banner), { state: 'banner', keys: ['Enter'], why: 'tip' }]]);
    const c2run = await runFirstRun([banner], 'agy', undefined, cached(good));
    const c2 = { sent: c2run.actions, cacheStep: c2run.result.steps.some((s) => s.includes('(cache)')) };
    const path = join(mkdtempSync(join(ctx.universeRoot, 'verdicts-')), 'v.json');
    writeFileSync(path, JSON.stringify({ a: { state: 'consent', keys: 'Enter', why: 'x' }, b: { state: 'consent', keys: ['Enter', 7], why: 'y' } }));
    const cache = fileVerdictCache(path);
    const e1 = { a: cache.get('a'), b: cache.get('b') };
    const seen = { c1, c2, e1 };
    ctx.recorder.event('security-fu-47898', seen);
    const no = { sent: [], cacheStep: false, spawned: false };
    const want = { c1: [no, no, no, no], c2: { sent: ['Enter'], cacheStep: true }, e1: { a: null, b: { state: 'consent', keys: ['Enter'], why: 'y' } } };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'cache verdict policy', diff: JSON.stringify({ seen, want }) };
  },
}];
