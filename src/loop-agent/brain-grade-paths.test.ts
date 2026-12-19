import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentVoiceLlm, loopVoicePolicy, resetExhaustedVoiceProviders, type RoleLlmDeps } from './role-llm.js';
import { DEFAULT_LLM } from '../kit/resource-facts/defaults.js';

// Separate purpose from declaredModelOnly: the latter only disables the world overlay.
// BRAIN-APEX-DROP-SOL (대표 12-19): the expected chain is the shipped grade row (uses.yaml loop-voice.grades) — no route literals here.
const gradeIds = (grade: string): string[] => (loopVoicePolicy().grades[grade] ?? []).map(s => s.replace(/^route:/, '').split('@')[0]!);
// every codex account of the shipped routes open (default · team · third) — a missing account reads as a full window
const openLevels = { default: 'L0', team: 'L0', third: 'L0' };
for (const purpose of ['brain', 'voice'] as const) {
  for (const failCount of [0, 3]) test(`apex ${purpose}: ${failCount} failures`, async () => {
    const prefix = `${purpose}-${failCount}`;
    const policy = loopVoicePolicy();
    const names = gradeIds(purpose === 'brain' ? 'apex-judge' : 'apex');
    expect(names.length).toBeGreaterThan(3);
    // Unique providers isolate cooldown state and make actual attempts observable even if routes share a model.
    const routes = Object.fromEntries(Object.entries(DEFAULT_LLM.routes).map(([id, route]) => [id, {
      ...route, provider: `${prefix}-${id}`, model: `${prefix}-${id}`,
    }]));
    const attempts: string[] = [];
    const deps: RoleLlmDeps = {
      resolve: () => null,
      fallbacks: () => [],
      provider: (name, model) => ({ name, model }),
      stream: async (providerMessages, options) => {
        void providerMessages;
        const name = String(options.model).slice(prefix.length + 1);
        attempts.push(name);
        if (attempts.length <= failCount) throw new Error('test failure');
        return 'ok';
      },
    };
    const sample = () => ({ levels: openLevels, at: new Date().toISOString() });
    const result = agentVoiceLlm(
      { id: `test-${purpose}`, voice: { role: 'coordinator', model: 'apex' } },
      { site: `test:${purpose}`, declaredModelOnly: true, ...(purpose === 'brain' ? { purpose: 'brain' as const } : {}) },
      deps, policy, routes, { sample },
    );
    expect(result.chain.map(c => c.id)).toEqual(names);
    expect(result.llm).not.toBeNull();
    const answer = await result.llm!.complete('system', 'question');
    expect(attempts).toEqual(names.slice(0, failCount + 1));
    expect(answer.model).toContain(`${prefix}-${names[failCount]}`);
  });
}

test('brain never falls through to the voice role on exhaustion or an empty route table', async () => {
  const policy = loopVoicePolicy();
  const attempts: string[] = [];
  const deps: RoleLlmDeps = {
    resolve: () => ({ provider: 'voice-only', model: 'voice-only' }),
    fallbacks: () => [{ provider: 'voice-fallback', model: 'voice-fallback' }],
    provider: (name, model) => ({ name, model }),
    stream: async (_messages, opts) => { attempts.push(String(opts.model)); throw new Error('unavailable'); },
  };
  const card = { id: 'brain-isolation-test', voice: { role: 'coordinator', model: 'apex' } };
  const opts = { site: 'test:brain-isolation', purpose: 'brain' as const, declaredModelOnly: true };
  const sample = () => ({ levels: openLevels, at: new Date().toISOString() });
  const brain = agentVoiceLlm(card, opts, deps, policy, DEFAULT_LLM.routes, { sample, mix: () => ({ grok: 100 }) });
  await expect(brain.llm!.complete('system', 'question')).rejects.toThrow();
  expect(attempts).toEqual(brain.chain.map(c => c.model));
  expect(attempts).not.toContain('voice-only');
  expect(attempts).not.toContain('voice-fallback');
  expect(agentVoiceLlm(card, opts, deps, policy, {}).llm).toBeNull();
  resetExhaustedVoiceProviders();   // the failures above park real route keys for the process — do not leak them into later files
});

// The new purpose selector must not weaken the existing overlay boundary.
test('brain purpose retains declared-only overlay isolation', () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-purpose-'));
  const old = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const dir = join(root, 'loop-agents', 'guardian');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'voice-model.json'), JSON.stringify({ model: 'base' }));
    const card = { id: 'guardian', voice: { role: 'coordinator', model: 'apex' } };
    const brain = agentVoiceLlm(card, { site: 'test:brain-overlay', purpose: 'brain', declaredModelOnly: true });
    const voice = agentVoiceLlm(card, { site: 'test:voice-overlay' });
    expect(brain.grade).toBe('apex-judge');
    expect(brain.chain.map(c => c.id)).toEqual(gradeIds('apex-judge'));
    expect(voice.grade).toBe('base');
  } finally {
    if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    rmSync(root, { recursive: true, force: true });
  }
});
