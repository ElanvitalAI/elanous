// Drive the union command through the real grid and captain, simulating only servers and their brains.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { memberPorts, membersOnGrid, type MemberGrid, type Turn } from '../../../kit/grid/member.js';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { captainBodies } from '../../../kit/grid/job-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './captain-spreads-grids.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSING-QUESTION-FACT-IS-AN-ANSWER', title: 'A missing question fact produces an answer',
  async run(ctx) {
    const run = async (name: string, answer: string) => {
      const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true });
      const rules = { place_min: 3, minutes: 30, round_sec: 15, here: 2, captains: 4, places: 4 };
      let calls = 0, local = 0, book: Parameters<MemberGrid['carry']>[0] = () => {}, signal: AbortSignal | undefined, turn: Turn | undefined;
      const w = world(dir, { spot: 'spot', other: 'spot' }, { proof: 'NO FACTS USED', says: async (e) => { if (!e.do.includes('Synthesize member findings') && !e.do.includes("Use only the members' findings below")) calls++; return answer; },
        ports: (live, peek) => { book(peek); return memberPorts(live, peek, rules, signal, turn); } });
      const grid: MemberGrid = { now: w.p.now, rules, base: () => w.w.base, bodies: captainBodies(), never: [], here: async () => { local++; return { ok: false, output: 'unexpected local call' }; },
        carry: (see, s, t) => (chunk, c) => { book = see; signal = s; turn = t; return w.p.carry(chunk, c); } };
      const doc = { apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'missing-fact' }, spec: { goal: 'Should the office move?', bodies: { reader: { needs: { verbs: ['research'] }, only: captainBodies() } }, topology: { pattern: 'sequential', stages: [{ name: 'one', body: 'reader' }, { name: 'two', body: 'reader' }] }, output: { kind: 'report', ground: 'given' } } };
      const file = join(dir, 'union.json'); writeFileSync(file, JSON.stringify(doc));
      let output: { ok?: boolean; notConfirmed?: string[]; record?: { output?: Record<string, string> } } | undefined;
      const cmd = new Command(); const fleet = cmd.command('fleet');
      registerFleetUnion(fleet, { root: () => dir, execute: async () => { throw new Error('legacy path used'); }, print: value => { output = value as typeof output; }, memberGrid: () => grid });
      const prior = process.exitCode;
      try { await cmd.parseAsync(['node', 'eln', 'fleet', 'union', 'run', '--file', file]); }
      finally { process.exitCode = prior; await w.over(); }
      return { output, calls, local };
    };
    const missing = await run('include', 'The question does not include the new rent.');
    if (!missing.output?.ok || missing.output.notConfirmed?.length || missing.output.record?.output?.one !== 'The question does not include the new rent.' || missing.output.record?.output?.two !== 'The question does not include the new rent.' || missing.calls !== 2 || missing.local !== 0) return simWorldFailure('missing fact answer', `expected two server answers and no local calls; observed ${JSON.stringify(missing)}`);
    const existing = await run('say', 'The question does not say what the new rent would be.');
    if (!existing.output?.ok || existing.output.notConfirmed?.length || existing.output.record?.output?.one !== 'The question does not say what the new rent would be.' || existing.output.record?.output?.two !== 'The question does not say what the new rent would be.' || existing.calls !== 2 || existing.local !== 0) return simWorldFailure('existing missing fact answer', `expected two server answers and no local calls; observed ${JSON.stringify(existing)}`);
    const parsed = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'local-missing' }, spec: { goal: 'Should the office move?', bodies: { reader: { needs: { verbs: ['research'] }, only: ['subagent'] } }, topology: { pattern: 'sequential', stages: [{ name: 'one', body: 'reader' }] }, output: { kind: 'report', ground: 'given' } } }));
    if (Array.isArray(parsed)) return simWorldFailure('local document', `expected a valid union document; observed ${JSON.stringify(parsed)}`);
    let localCalls = 0;
    const local = membersOnGrid(parsed, { now: () => 0, base: () => ({ no: 'server unavailable' }), rules: { place_min: 3, minutes: 30, round_sec: 15, here: 2, captains: 4, places: 4 }, bodies: ['subagent'], never: [], carry: () => async () => { throw new Error('unexpected server'); }, here: async () => { localCalls++; return { ok: true, output: 'The question does not include the new rent.' }; } }, 'local-missing');
    const result = await local({ needs: { verbs: ['research'] }, task: { taskId: 'one', description: 'decide', prompt: 'Advise', subagentType: 'general-purpose', depth: 0 } });
    if (!result.ok || result.output !== 'The question does not include the new rent.' || localCalls !== 1 || result.ran?.unconfirmed) return simWorldFailure('local missing fact answer', `expected one confirmed local answer; observed ${JSON.stringify({ result, localCalls })}`);
    ctx.recorder.event('missing-question-fact', { calls: missing.calls, existing: existing.calls, localCalls });
    return { ok: true };
  },
}];
