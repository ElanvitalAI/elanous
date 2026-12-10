// VOICE-TURN-BUDGET (MEMORY-STEWARD-NEVER-RAN · 대표 12-01): opts.timeoutMs is the WHOLE voice turn's budget —
// a stalled endpoint chain must never burn candidates × 120s past a one-shot tick's trigger recipe budget
// (the 180s memory-steward recipe killed every hourly tick while the voice ladder idled on unanswering
// endpoints, and recipes.yaml's >/dev/null hid it; the steward's chain alone is grok → glm-openrouter →
// role → journal fallbacks). Expectations are literals, independent of the product code.
// NOTE: role-llm's `exhausted` set is module-level BY DESIGN (one failed attempt per provider/model per process) —
// every test here uses its OWN model ids so tests never poison each other.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { agentVoiceLlm, type LoopVoicePolicy, type RoleLlmDeps } from './role-llm.js';
import { lintAgentYaml } from './v3/agent-yaml.js';

const REPO = resolve(import.meta.dir, '../..');
const CARD = { id: 'memory-steward', voice: { role: 'coordinator' } };

// Each test gets a FRESH two-route chain with its own model ids (module-level `exhausted` never crosses tests).
const pol = (n: number): LoopVoicePolicy => ({ steps: [`route:g${n}`, `route:o${n}`], grades: {}, agents: {}, condition: { fullAt: null, maxAgeMin: null } });
const routes = (n: number) => ({ [`g${n}`]: { provider: 'grok', model: `m-g${n}` }, [`o${n}`]: { provider: 'openrouter', model: `m-o${n}` } });
const depsWith = (n: number, stream: RoleLlmDeps['stream']): RoleLlmDeps => ({
  resolve: () => ({ provider: 'openrouter', model: `m-role-${n}` }),
  provider: (name, model) => ({ name, model }),
  stream,
});

describe('voice turn budget (VOICE-TURN-BUDGET)', () => {
  test('timeoutMs caps the WHOLE ladder: one stalled candidate spends it, no serial second burn', async () => {
    const asked: string[] = [];
    const deps = depsWith(1, (_m, o) => new Promise<string>((_, rej) => { (o.signal as AbortSignal | undefined)?.addEventListener('abort', () => rej(new Error('aborted'))); }));
    const { llm } = agentVoiceLlm(CARD, { site: 'loop-agent:memory-steward', timeoutMs: 2000 }, deps, pol(1), routes(1));
    const t0 = Date.now();
    let threw = false;
    await llm!.complete('s', 'u').catch(() => { threw = true; });
    const elapsed = Date.now() - t0;
    expect(threw).toBe(true);            // the ladder surfaces its last error (fail-soft up the runtime's catch)
    expect(asked.length).toBe(0);        // nothing answers in this stalled universe…
    expect(elapsed).toBeGreaterThanOrEqual(1900);
    expect(elapsed).toBeLessThan(3000);   // ≈ the 2s budget, NOT candidates × budget
  });

  test('BD-BRAIN-BUDGET: a stream that IGNORES its abort signal (agy ACP 12-10) still loses at the budget', async () => {
    const deps = depsWith(4, () => new Promise<string>(() => { /* never settles, never listens to the signal */ }));
    const { llm } = agentVoiceLlm(CARD, { site: 'loop-agent:memory-steward', timeoutMs: 1500 }, deps, pol(4), routes(4));
    const t0 = Date.now();
    const error = await llm!.complete('s', 'u').then(() => null, (e: unknown) => String(e));
    expect(error).toContain('budget');
    expect(Date.now() - t0).toBeLessThan(2500); // 출처: #45024 ≈ 1.5 s budget, not forever
  });

  test('fast failures still try every candidate — the budget only stops a STALLED chain', async () => {
    const asked: string[] = [];
    const deps = depsWith(2, async (_m, o) => { asked.push(String(o.model)); throw new Error('boom'); });
    const { llm } = agentVoiceLlm(CARD, { site: 'loop-agent:memory-steward', timeoutMs: 5000 }, deps, pol(2), routes(2));
    await llm!.complete('s', 'u').catch(() => {});
    expect(asked.length).toBe(3); // m-g2 · m-o2 · m-role-2 — everyone got its chance (grok → glm → role)
    expect(asked).toContain('m-role-2');
  });

  test('no timeoutMs → the per-candidate 120s default is unchanged (interactive voices)', async () => {
    const seen: number[] = [];
    const deps = depsWith(3, async (_m, o) => { seen.push(Number(o.timeoutMs)); throw new Error('boom'); });
    const { llm } = agentVoiceLlm(CARD, { site: 'loop-agent:memory-steward' }, deps, pol(3), routes(3));
    await llm!.complete('s', 'u').catch(() => {});
    expect(seen.length).toBeGreaterThan(0);
    for (const t of seen) expect(t).toBe(120_000);
  });

  test('memory-steward agent.yaml: voice.timeout_s 40 → compiled voice.timeoutS + the generated goal.yaml carries it', () => {
    const dir = join(REPO, 'graphs', 'loop-agents', 'memory-steward');
    const plain = lintAgentYaml(readFileSync(join(dir, 'agent.yaml'), 'utf8'), dir);
    expect(plain.compiled?.voice.timeoutS).toBe(40);               // 40s ≪ the 180s trigger recipe budget
    expect(readFileSync(join(dir, 'goal.yaml'), 'utf8')).toContain('timeout_s: 40'); // card-gen passthrough → the v2 tick reads it
  });
});
