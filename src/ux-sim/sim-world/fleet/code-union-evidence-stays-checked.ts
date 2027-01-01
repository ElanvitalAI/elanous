// Exercise repository evidence through the fleet union command and a simulated captain.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { memberPorts, type MemberGrid, type Turn } from '../../../kit/grid/member.js';
import { captainBodies } from '../../../kit/grid/job-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './captain-spreads-grids.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODE-UNION-EVIDENCE-STAYS-CHECKED', title: 'Code unions reject fabricated repository evidence',
  async run(ctx) {
    const run = async (name: string, answer: string, proof: string) => {
      const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true });
      const rules = { place_min: 3, minutes: 30, round_sec: 15, here: 2, captains: 4, places: 4 };
      let attempts = 0, local = 0, book: Parameters<MemberGrid['carry']>[0] = () => {}, signal: AbortSignal | undefined, turn: Turn | undefined;
      const w = world(dir, { spot: 'spot', other: 'spot' }, { proof, says: async (e) => { if (!e.do.includes('Synthesize member findings') && !e.do.includes("Use only the members' findings below")) attempts++; return answer; },
        ports: (live, peek) => { book(peek); return memberPorts(live, peek, rules, signal, turn); } });
      const grid: MemberGrid = { now: w.p.now, rules, base: () => w.w.base, bodies: captainBodies(), never: [], here: async () => { local++; return { ok: false, output: 'unexpected local call' }; },
        carry: (see, s, t) => (chunk, c) => { book = see; signal = s; turn = t; return w.p.carry(chunk, c); } };
      const doc = { apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'code-proof' }, spec: { goal: 'Read the start file.', bodies: { reader: { needs: { verbs: ['research'] }, only: captainBodies() } }, topology: { pattern: 'sequential', stages: [{ name: 'one', body: 'reader' }, { name: 'two', body: 'reader' }] }, output: { kind: 'report', ground: 'repository' } } };
      const file = join(dir, 'union.json'); writeFileSync(file, JSON.stringify(doc));
      let output: { ok?: boolean; notConfirmed?: string[]; record?: { output?: Record<string, string> } } | undefined;
      const cmd = new Command(), fleet = cmd.command('fleet');
      registerFleetUnion(fleet, { root: () => dir, execute: async () => { throw new Error('legacy path used'); }, print: value => { output = value as typeof output; }, memberGrid: () => grid });
      const prior = process.exitCode;
      try { await cmd.parseAsync(['node', 'eln', 'fleet', 'union', 'run', '--file', file]); }
      finally { process.exitCode = prior; await w.over(); }
      return { output, attempts, local };
    };
    const good = await run('good', 'src/start.txt:1 start', 'src/start.txt:1 start');
    if (!good.output?.ok || good.output.notConfirmed?.length || good.output.record?.output?.one !== 'src/start.txt:1 start' || good.output.record?.output?.two !== 'src/start.txt:1 start' || good.attempts !== 2 || good.local !== 0) return simWorldFailure('valid repository evidence', `expected both server answers confirmed; observed ${JSON.stringify(good)}`);
    const missing = await run('missing', 'The file begins with start.', 'The file begins with start.');
    if (!missing.output?.notConfirmed?.some(s => s.includes('names no line of the code')) || missing.attempts !== 2 || missing.local !== 0) return simWorldFailure('missing repository evidence', `expected unconfirmed answer; observed ${JSON.stringify(missing)}`);
    const mixed = await run('mixed', 'src/start.txt:1 start\nsrc/start.txt:1 invented', 'src/start.txt:1 start\nsrc/start.txt:1 invented');
    if (!mixed.output?.notConfirmed?.some(s => s.includes('quote does not match src/start.txt:1')) || mixed.attempts !== 4 || mixed.local !== 0) return simWorldFailure('fabricated repository evidence alongside valid quotation', `expected quote mismatch after retry; observed ${JSON.stringify(mixed)}`);
    ctx.recorder.event('repository-evidence', { valid: good.attempts, missing: missing.attempts, mixed: mixed.attempts });
    return { ok: true };
  },
}];
