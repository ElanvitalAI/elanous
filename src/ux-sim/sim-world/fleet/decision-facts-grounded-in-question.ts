// SIX-WAYS-QUESTIONS-WITHOUT-CODE-GO-OUT-REST-OPEN-1 — DECISION-FACTS-GROUNDED-IN-QUESTION
// Proves a decision member uses only facts supported by question quotations and makes no repository-line lookup attempts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { captainBodies } from '../../../kit/grid/job-live.js';
import { memberPorts, type MemberGrid, type Turn } from '../../../kit/grid/member.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './captain-spreads-grids.js';

const question = 'Should the office move? Rent is 100. A move costs 200. The lease ends in June.';
const bodies = captainBodies();

const doc = (ground: 'given' | 'repository', goal: string) => ({
  apiVersion: 'elanous/v1',
  kind: 'Union',
  metadata: { name: 'decision-facts-grounded' },
  spec: {
    goal,
    bodies: { reader: { needs: { verbs: ['research'] }, only: bodies } },
    topology: { pattern: 'sequential', stages: [{ name: 'one', body: 'reader' }, { name: 'two', body: 'reader' }] },
    output: { kind: 'report', ground },
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DECISION-FACTS-GROUNDED-IN-QUESTION',
    title: 'Decision facts are grounded without repository lookups',
    async run(ctx) {
      const run = async (
        name: string,
        ground: 'given' | 'repository',
        answer: string,
        proof: string,
        options?: { forceLocal?: boolean },
      ) => {
        const dir = join(ctx.universeRoot, name);
        mkdirSync(dir, { recursive: true });
        const rules = { place_min: 3, minutes: 30, round_sec: 15, here: 2, captains: 4, places: 4 };
        const observed: string[] = [];
        let local = 0;
        let quoteLookups = 0;
        let book: Parameters<MemberGrid['carry']>[0] = () => {};
        let signal: AbortSignal | undefined;
        let turn: Turn | undefined;
        const w = world(dir, { spot: 'spot', other: 'spot' }, {
          proof,
          says: async (e, b) => {
            if (!e.do.includes('Synthesize member findings') && !e.do.includes("Use only the members' findings below")) {
              observed.push(`${b.host}/${b.batch} ${e.given === undefined ? 'repository' : 'given'}`);
            }
            return answer;
          },
          ports: (live, peek) => {
            book(peek);
            return memberPorts(live, peek, rules, signal, turn);
          },
        });
        const grid: MemberGrid = {
          now: w.p.now,
          rules,
          base: () => (options?.forceLocal ? { no: 'forced local fallback' } : w.w.base),
          bodies,
          never: [],
          quotes: value => {
            quoteLookups++;
            return { answer: value, wrong: value.includes('src/start.txt:1 start') ? null : 'names no line of the code' };
          },
          here: async task => {
            if (!task.prompt.includes('Synthesize member findings') && !task.prompt.includes("Use only the members' findings below")) {
              local++;
            }
            return { ok: true, output: answer };
          },
          carry: (see, s, t) => (chunk, c) => {
            book = see;
            signal = s;
            turn = t;
            return w.p.carry(chunk, c);
          },
        };
        const file = join(dir, 'union.json');
        writeFileSync(file, JSON.stringify(doc(ground, ground === 'given' ? question : 'Read the start file.')));
        let output: { ok?: boolean; notConfirmed?: string[]; record?: { output?: Record<string, string> } } | undefined;
        const cmd = new Command();
        const fleet = cmd.command('fleet');
        registerFleetUnion(fleet, {
          root: () => dir,
          execute: async () => { throw new Error('legacy path used'); },
          print: value => { output = value as typeof output; },
          memberGrid: () => grid,
        });
        const prior = process.exitCode;
        try {
          await cmd.parseAsync(['node', 'eln', 'fleet', 'union', 'run', '--file', file]);
        } finally {
          process.exitCode = prior;
          await w.over();
        }
        return { output, observed, local, quoteLookups };
      };

      // 1. Valid quoted given facts succeed on servers with 0 repository-line lookups.
      const quoted = await run('quoted', 'given', '"Rent is 100." "A move costs 200."', '"Rent is 100." "A move costs 200."');
      if (
        !quoted.output?.ok
        || quoted.output?.notConfirmed?.length
        || quoted.output?.record?.output?.one !== '"Rent is 100." "A move costs 200."'
        || quoted.output?.record?.output?.two !== '"Rent is 100." "A move costs 200."'
        || quoted.observed.length !== 2
        || quoted.local !== 0
        || quoted.quoteLookups !== 0
        || quoted.observed.some(s => !s.endsWith(' given'))
      ) {
        return simWorldFailure('quoted given facts failed', `expected ok, 2 server given attempts, 0 local, 0 quoteLookups; observed ${JSON.stringify(quoted)}`);
      }

      // 2. Unquoted invented number alongside a valid quote is rejected and STILL makes 0 repository-line lookups.
      const mixed = await run('mixed', 'given', '"Rent is 100." Moving costs 999.', '"Rent is 100."');
      if (
        !mixed.output?.notConfirmed?.length
        || mixed.observed.length !== 4
        || mixed.local !== 0
        || mixed.quoteLookups !== 0
      ) {
        return simWorldFailure('mixed given fact leaked lookup', `expected unconfirmed, 4 server attempts, 0 local, 0 quoteLookups; observed ${JSON.stringify(mixed)}`);
      }

      // 3. Missing-fact statement with NO FACTS USED succeeds with 0 repository-line lookups.
      const missing = await run('missing', 'given', 'The question does not say what the new rent would be.', 'NO FACTS USED');
      if (
        !missing.output?.ok
        || missing.output?.notConfirmed?.length
        || missing.output?.record?.output?.one !== 'The question does not say what the new rent would be.'
        || missing.observed.length !== 2
        || missing.local !== 0
        || missing.quoteLookups !== 0
      ) {
        return simWorldFailure('missing given fact failed', `expected ok, 2 server attempts, 0 local, 0 quoteLookups; observed ${JSON.stringify(missing)}`);
      }

      // 4. Local fallback for given ground checks question quotations and makes 0 repository-line lookups.
      const localBad = await run('local-bad', 'given', '"Rent is 999."', '"Rent is 999."', { forceLocal: true });
      if (
        !localBad.output?.notConfirmed?.some(s => s.includes('quote does not match the question'))
        || localBad.local !== 4
        || localBad.quoteLookups !== 0
      ) {
        return simWorldFailure('local given fallback leaked lookup', `expected unconfirmed quote mismatch, 4 local attempts, 0 quoteLookups; observed ${JSON.stringify(localBad)}`);
      }

      // 5. Control: repository ground still runs repository-line lookups.
      const repo = await run('repo', 'repository', 'src/start.txt:1 start', 'src/start.txt:1 start');
      if (
        !repo.output?.ok
        || repo.output?.notConfirmed?.length
        || repo.observed.length !== 2
        || repo.local !== 0
        || repo.quoteLookups < 2
      ) {
        return simWorldFailure('repository control failed', `expected ok, 2 server attempts, >=2 quoteLookups; observed ${JSON.stringify(repo)}`);
      }

      ctx.recorder.event('decision-facts-grounded', {
        quotedLookups: quoted.quoteLookups,
        mixedLookups: mixed.quoteLookups,
        missingLookups: missing.quoteLookups,
        localLookups: localBad.quoteLookups,
        repoLookups: repo.quoteLookups,
      });
      return { ok: true };
    },
  },
];
