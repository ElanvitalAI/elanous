import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { parseCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-RUNTIME-FEC1A7',
  title: 'Runtime split preserves subject loss and recovery',
  run: async ({ universeRoot, recorder }) => {
    const prior = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(join(universeRoot, 'config'));
    try {
    const goal = readFileSync('graphs/loop-agents/run-doctor/goal.yaml', 'utf8');
    const policy = parse(readFileSync('graphs/loop-agents/run-doctor/policies.yaml', 'utf8'));
    const threshold: number = policy.subject_lost_ticks;
    const card = parseCard(goal);
    const memory = fileAgentMemory(join(universeRoot, 'config'), card.id, card.supervisor);
    const posts = new Set<string>();
    const ports: AgentPorts = { memory, beat: () => {}, post: key => { if (posts.has(key)) return null; posts.add(key); return key; } };
    let readable = false;
    const body: AgentBody = { observe: () => ({ kpi: readable ? card.kpi.target : null, subjects: [], facts: [] }), plan: () => [], actions: {} };
    const flags: boolean[] = [];
    for (let i = 0; i < threshold + 1; i++) {
      flags.push((await tickAgent(card, body, ports, new Date(), { policies: { subject_lost_ticks: threshold } })).subjectLost === true);
    }
    readable = true;
    await tickAgent(card, body, ports, new Date());
    const ok = flags.filter(Boolean).length === 1 && flags[threshold - 1] === true && memory.readState().unknownTicks === 0 && memory.readState().lostIncident === null;
    recorder.event('runtime-split', { flags, recovered: memory.readState().unknownTicks === 0 });
    return ok ? { ok: true } : { ok: false, reason: 'subject loss or recovery changed', diff: JSON.stringify(flags) };
    } finally {
      if (prior) setElanousConfigDir(prior, source);
      else resetElanousConfigDir();
    }
  },
}];
