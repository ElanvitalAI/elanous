import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentVoiceLlm, loopVoicePolicy, type RoleLlmDeps } from './role-llm.js';
import { DEFAULT_LLM } from '../kit/resource-facts/defaults.js';

test('judge grade ignores world voice overlay; ordinary voice still obeys it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-grade-'));
  const old = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const dir = join(root, 'loop-agents', 'guardian');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'voice-model.json'), JSON.stringify({ model: 'base' }));
    const asked: string[] = [];
    const deps: RoleLlmDeps = {
      resolve: () => null,
      fallbacks: () => [],
      provider: (name, model) => ({ name, model }),
      stream: async (_p, options) => { asked.push(String(options.model)); return 'ok'; },
    };
    const card = { id: 'guardian', voice: { role: 'coordinator', model: 'apex' } };
    const policy = loopVoicePolicy();
    const sample = () => ({ levels: { default: 'L0', team: 'L0', third: 'L0' }, at: new Date().toISOString() });
    const voice = agentVoiceLlm(card, { site: 'test:voice' }, deps, policy, DEFAULT_LLM.routes, { sample });
    const brain = agentVoiceLlm(card, { site: 'test:brain', declaredModelOnly: true }, deps, policy, DEFAULT_LLM.routes, { sample });
    expect(voice.grade).toBe('base');
    expect(brain.grade).toBe('apex');
    expect(brain.chain.map(c => c.id)).toEqual((policy.grades.apex ?? []).map(s => s.replace(/^route:/, '').split('@')[0]!));   // BRAIN-APEX-DROP-SOL: the shipped grade row
    await brain.llm!.complete('system', 'question');
    expect(asked[0]).toBe(brain.chain[0]!.model);
  } finally {
    if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    rmSync(root, { recursive: true, force: true });
  }
});
