// Done when: the raw CLI ratchet detects prompt calls and finds zero in Elan code and demo scripts.
// Done when: Elan brain selection routes codex and grok natively and claude and agy through ACP.
// Done when: an Elan brain turn records its actual runtime and model, and elan status shows both.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { countSource, loadPolicy, scanRepo } from '../../../../scripts/ratchets/llm-cli-direct.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { withElanOrgans, fileReceipt } from '../../../kit/elan-resident/index.js';
import { elanStatusLines, residentElanRows } from '../../../kit/elan-resident/status.js';
import { loopVoicePolicy } from '../../../loop-agent/role-llm.js';
import { writeWorkerScript } from '../../../orchestrate/worker.js';
import { loadCard } from '../../../loop-agent/card.js';
import type { AgentBody, BodyCtx } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-BRAIN-VIA-ACP-ONLY',
  title: 'Brain execution uses the Elanous layer and exposes runtime and model',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, ok: boolean, observed: unknown) => {
      ctx.recorder.event('brain.check', { name, ok, observed });
      if (!ok) failures.push(name);
    };
    const policy = loadPolicy();
    const fixture = join(ctx.universeRoot, 'ratchet');
    mkdirSync(join(fixture, 'demo'), { recursive: true });
    writeFileSync(join(fixture, 'demo', 'bad.sh'), 'claude -p hello\ncodex exec hello\nagy -p hello\n');
    const detected = scanRepo(fixture, { ...policy, scopes: ['demo'] });
    const counts = scanRepo(root, { ...policy, scopes: ['src/kit/elan-organ', 'src/kit/elan-resident', 'src/loop-agent/v5', 'scripts/demo-invest-orch'] });
    const generated = (['claude', 'codex'] as const).map(runtime => {
      const files = writeWorkerScript({ id: runtime, label: 'demo', binding: { runtime }, prompt: 'test', dir: join(ctx.universeRoot, 'workers') });
      return { runtime, rawCalls: countSource(readFileSync(files.script, 'utf8'), policy) };
    });
    check('Elan and demo raw CLI calls must be zero', detected['demo/bad.sh'] === 3 && countSource('# claude -p hello\n', policy) === 0 && Object.keys(counts).length === 0 && generated.every(x => x.rawCalls === 0), { detected, counts, generated });

    const voice = loopVoicePolicy(); const routes = liveRouteLookup(); const families = loadBrainFamilies();
    const selected = ['sol', 'claude-acp', 'gemini-acp', 'grok'].map(member => elanBrain({ member, agent: 'sim' }, voice, routes, families));
    const channels = selected.map(b => 'refused' in b ? 'refused' : `${b.family}/${b.channel}`);
    check('Elan brain routes must use native codex and grok and ACP claude and agy', JSON.stringify(channels) === JSON.stringify(['codex/native', 'acp:claude/acp', 'acp:agy/acp', 'grok/native']), channels);

    const agents = join(ctx.universeRoot, 'agents'); const stateRoot = join(ctx.universeRoot, 'state');
    mkdirSync(join(agents, 'dsp'), { recursive: true });
    writeFileSync(join(agents, 'dsp', 'agent.yaml'), 'elan: {brain: {model: brain-high}}\n');
    const inner: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [], elan: { demand: 2, demandLine: 'demand 2', choices: [{ action: 'fix', target: 'A', why: 'test' }] } }), plan: () => [], actions: {} };
    const body = withElanOrgans(inner, { selfCheck: { afterMin: 10 }, brain: { model: 'brain-high', perHourMax: 1, timeoutSec: 30, picksMax: 2 } }, {
      agentId: 'dsp', existence: 'test', receipt: fileReceipt(stateRoot, 'dsp'),
      brain: () => ({ complete: async () => ({ text: '{"picks":[]}', model: 'claude/opus', runtime: 'acp:claude' }) }),
    });
    const state = { acted: {} };
    const bodyCtx = (at: string) => ({ now: new Date(at), card: loadCard('dsp'), state, recall: null, level: 'live' }) as unknown as BodyCtx;
    await body.observe(bodyCtx('2026-12-03T11:00:00.000Z'));
    await body.observe(bodyCtx('2026-12-03T11:11:00.000Z'));
    const receipt = JSON.parse(readFileSync(join(stateRoot, 'loop-agents/dsp/elan-brain.jsonl'), 'utf8').trim().split('\n').at(-1)!);
    const rows = residentElanRows(stateRoot, agents, parse);
    const line = elanStatusLines(rows, Date.parse('2026-12-03T11:30:00.000Z'))[0];
    check('brain event and status must show actual runtime and model', receipt.runtime === 'acp:claude' && receipt.model === 'claude/opus' && line === 'dsp         brain brain-high → claude/opus [acp:claude] (19m)  tick —  KPI —', { receipt, line });
    return failures.length ? { ok: false, diff: failures[0]!, reason: failures[0]! } : { ok: true };
  },
}];
