import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentVoiceLlm, loopVoicePolicy, type RoleLlmDeps } from './role-llm.js';
import { DEFAULT_LLM } from '../kit/resource-facts/defaults.js';

// Separate purpose from declaredModelOnly: the latter only disables the world overlay.
for (const purpose of ['brain', 'voice'] as const) {
  for (const failCount of [0, 3]) test(`apex ${purpose}: ${failCount} failures`, async () => {
    const prefix = `${purpose}-${failCount}`;
    const policy = loopVoicePolicy();
    const names = purpose === 'brain'
      ? ['sol-default', 'terra-default', 'claude-acp', 'grok']
      : ['sol-default', 'terra-default', 'claude-acp', 'gemini-acp', 'grok'];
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
    const sample = () => ({ levels: { sol: 'L0', terra: 'L0', default: 'L0' }, at: new Date().toISOString() });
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
    expect(brain.chain.map(c => c.id)).toEqual(['sol-default', 'terra-default', 'claude-acp', 'grok']);
    expect(voice.grade).toBe('base');
  } finally {
    if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    rmSync(root, { recursive: true, force: true });
  }
});
