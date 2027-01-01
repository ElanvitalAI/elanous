// Drive the shipped union command through real grid/captain code; only bodies and servers are simulated.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { memberPorts, type MemberGrid, type Turn } from '../../../kit/grid/member.js';
import { captainBodies } from '../../../kit/grid/job-live.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './captain-spreads-grids.js';

const question = 'Should the office move? Rent is 100. A move costs 200. The lease ends in June. Staff commute is 30 minutes. The new office has 20 desks. The current office has 15 desks.';
const bodies = captainBodies();
const doc = (ground: 'given' | 'repository', goal = question) => ({
  apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'ground-scene' },
  spec: { goal, bodies: { reader: { needs: { verbs: ['research'] }, only: bodies } },
    topology: { pattern: 'sequential', stages: [{ name: 'one', body: 'reader' }, { name: 'two', body: 'reader' }] },
    output: { kind: 'report', ground } },
});
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-QUESTIONS-WITHOUT-CODE-GO-OUT', title: 'Question ground reaches the document door',
  async run(ctx) {
    let calls = 0;
    const ports = { now: () => 0, record() {}, async launch() { calls++; return { ok: true, output: 'Rent is 100.' }; } };
    try {
      const one = doc('repository'); one.spec.topology.stages.pop(); Reflect.deleteProperty(one.spec.output, 'ground');
      const result = await runUnionDocument(JSON.stringify(one), ports);
      if (result.record.endReason !== 'done' || calls !== 1) return simWorldFailure('repository ground did not run', `expected done and 1 launch; observed ${result.record.endReason} and ${calls} launches`);
    } catch (error) { return simWorldFailure('repository ground did not run', `expected repository document accepted; observed ${String(error)}`); }
    ctx.recorder.event('repository-document', { launches: calls });
    const invalid = doc('repository'); (invalid.spec.output as { ground: string }).ground = 'unknown';
    const callsBeforeInvalid = calls;
    try { await runUnionDocument(JSON.stringify(invalid), ports); return simWorldFailure('invalid ground accepted', 'expected schema rejection; observed successful run'); }
    catch { if (calls !== callsBeforeInvalid) return simWorldFailure('invalid ground launched', `expected zero launches; observed ${calls - callsBeforeInvalid}`); }
    try { await runUnionDocument(JSON.stringify(doc('given')), ports); }
    catch (error) { return simWorldFailure(`expected given document accepted; observed ${String(error)}`, 'given ground is not supported'); }
    const run = async (name: string, ground: 'given' | 'repository', answer: string, proof: string) => {
      const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true });
      const rules = { place_min: 3, minutes: 30, round_sec: 15, here: 2, captains: 4, places: 4 };
      const observed: string[] = []; let local = 0, book: Parameters<MemberGrid['carry']>[0] = () => {}, signal: AbortSignal | undefined, turn: Turn | undefined;
      // Synthesis is a separate shipped launch, not a member attempt; it still runs through the same simulated captain.
      const w = world(dir, { spot: 'spot', other: 'spot' }, { proof, says: async (e, b) => { if (!e.do.includes('Synthesize member findings') && !e.do.includes("Use only the members' findings below")) observed.push(`${b.host}/${b.batch} ${e.given === undefined ? 'repository' : 'given'}`); return answer; },
        ports: (live, peek) => { book(peek); return memberPorts(live, peek, rules, signal, turn); } });
      const grid: MemberGrid = { now: w.p.now, rules, base: () => w.w.base, bodies, never: [], here: async () => { local++; return { ok: false, output: 'unexpected local call' }; },
        carry: (see, s, t) => (chunk, c) => { book = see; signal = s; turn = t; return w.p.carry(chunk, c); } };
      const file = join(dir, 'union.json'); writeFileSync(file, JSON.stringify(doc(ground, ground === 'given' ? question : 'Read the start file.')));
      let output: { ok?: boolean; notConfirmed?: string[]; record?: { output?: Record<string, string> } } | undefined;
      const cmd = new Command(); const fleet = cmd.command('fleet');
      registerFleetUnion(fleet, { root: () => dir, execute: async () => { throw new Error('legacy path used'); }, print: value => { output = value as typeof output; }, memberGrid: () => grid });
      const prior = process.exitCode;
      try { await cmd.parseAsync(['node', 'eln', 'fleet', 'union', 'run', '--file', file]); }
      finally { process.exitCode = prior; await w.over(); }
      return { output, observed, local };
    };
    const given = await run('given', 'given', '"Rent is 100." "A move costs 200." "The lease ends in June." "Staff commute is 30 minutes." "The new office has 20 desks." "The current office has 15 desks."', '"Rent is 100." "A move costs 200." "The lease ends in June." "Staff commute is 30 minutes." "The new office has 20 desks." "The current office has 15 desks."');
    const expectedFacts = ['"Rent is 100."', '"A move costs 200."', '"The lease ends in June."', '"Staff commute is 30 minutes."', '"The new office has 20 desks."', '"The current office has 15 desks."'];
    if (!given.output?.ok || given.output?.notConfirmed?.length || ['one', 'two'].some(member => expectedFacts.some(fact => !given.output?.record?.output?.[member]?.includes(fact))) || given.observed.length !== 2 || given.local !== 0 || given.observed.some(s => !s.endsWith(' given'))) return simWorldFailure('given union on servers', `expected two server answers quoting all six given facts, two given server attempts, zero local; observed ${JSON.stringify(given)}`);
    const badGiven = await run('bad-given', 'given', '"Rent is 999."', '"Rent is 999."');
    if (!badGiven.output?.notConfirmed?.some(s => s.includes('quote does not match the question')) || badGiven.observed.length !== 4) return simWorldFailure('invented given quote', `expected an unconfirmed quote mismatch and four server attempts; observed ${JSON.stringify(badGiven)}`);
    const mixed = await run('mixed-given', 'given', '"Rent is 100." Moving costs 999.', '"Rent is 100."');
    if (!mixed.output?.notConfirmed?.length) return simWorldFailure('unquoted invented fact', `expected an unconfirmed answer; observed ${JSON.stringify(mixed)}`);
    const missing = await run('missing', 'given', 'The question does not say what the new rent would be.', 'NO FACTS USED');
    if (!missing.output?.ok || missing.output?.notConfirmed?.length || missing.output?.record?.output?.one !== 'The question does not say what the new rent would be.' || missing.output?.record?.output?.two !== 'The question does not say what the new rent would be.' || missing.observed.length !== 2 || missing.local !== 0) return simWorldFailure('missing fact answer', `expected done, two server attempts, zero local; observed ${JSON.stringify(missing)}`);
    const code = await run('code', 'repository', 'src/start.txt:1 start', 'src/start.txt:1 start');
    if (!code.output?.ok || code.output?.notConfirmed?.length || code.output?.record?.output?.one !== 'src/start.txt:1 start' || code.output?.record?.output?.two !== 'src/start.txt:1 start' || code.observed.length !== 2 || code.local !== 0) return simWorldFailure('code union needs repository evidence', `expected done, two server attempts, zero local; observed ${JSON.stringify(code)}`);
    const noQuote = await run('no-quote', 'repository', 'The file begins with start.', 'The file begins with start.');
    if (!noQuote.output?.notConfirmed?.some(s => s.includes('names no line of the code')) || noQuote.observed.length !== 2) return simWorldFailure('missing repository quote', `expected unconfirmed with two server attempts; observed ${JSON.stringify(noQuote)}`);
    const invented = await run('invented', 'repository', 'src/start.txt:1 invented', 'src/start.txt:1 invented');
    if (!invented.output?.notConfirmed?.some((s: string) => s.includes('quote does not match src/start.txt:1')) || invented.observed.length !== 4) return simWorldFailure('invented repository quote', `expected an unconfirmed quote mismatch and four server attempts; observed ${JSON.stringify(invented)}`);
    ctx.recorder.event('question-ground', { given: given.observed.length, missing: missing.observed.length, code: code.observed.length, invented: invented.observed.length });
    return { ok: true };
  },
}];
