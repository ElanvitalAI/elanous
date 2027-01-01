// PROMISE-KEPT-GRID-AUTHORING — Mechanically green goal authoring still requires another brain's review before gathering
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeValidGoalDocument(claim: string): string {
  const proof = { kind: 'sim', ref: 'fleet/SCENE', status: 'new' };
  const contract = {
    contract: 'goal-contract@1',
    goal: 'CELL',
    sim: { device: 'fleet', status: 'exists' },
    core: [{ id: 'C1', claim, security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'An empty input', expect: 'fixed', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'work', proof }],
  };
  return [
    'Goal title',
    '- GoalId: 0123456789abcdef',
    '- RootIntent: test',
    '- GoalType: research',
    '',
    ...['PROBLEM', 'WHAT TO BUILD', 'ACCEPTANCE CRITERIA', 'REQUIRED EVIDENCE', 'SCOPE BOUNDARY', '답하지 못하는 것', '불변식', '판정 신호']
      .flatMap(x => [`## ${x}`, x === 'ACCEPTANCE CRITERIA' ? `- ${claim}` : '- [proof] content', '']),
    '## CONTRACT',
    '```yaml',
    JSON.stringify(contract),
    '```',
  ].join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-GRID-AUTHORING',
    title: "Mechanically green goal authoring still requires another brain's review before gathering",
    async run(ctx) {
      try {
        const companyOf = (b: { provider: string; model: string }) => b.provider;
        const initRepo = (name: string) => {
          const repo = join(ctx.universeRoot, name);
          mkdirSync(join(repo, 'docs/goals'), { recursive: true });
          const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], {
            cwd: repo,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          }).trim();
          git('init', '-q');
          writeFileSync(join(repo, 'start'), 'start');
          git('add', '.');
          git('commit', '-qm', 'base');
          return { repo, git, base: git('rev-parse', 'HEAD') };
        };

        const doc = makeValidGoalDocument('First condition');
        const seeGreen = async () => new Map([['D1', { state: 'green' as const, by: 'fake check' }]]);

        // 1. Mechanically green authored goal with no reader must NOT become taken or eligible for gathering.
        const r1 = initRepo('repo-no-reader');
        const d1 = join(ctx.universeRoot, 'chunk-no-reader');
        mkdirSync(d1, { recursive: true });
        const item1 = plainWork({ do: 'Write goal from CELL-A', inputs: [], write: ['docs/goals/GOAL-CELL.md'], done: [{ id: 'D1', text: 'The goal preserves CELL-A' }] });
        writeFileSync(join(d1, 'chunk.json'), JSON.stringify({ batch: 'pk-1', captain: 'c', base: r1.base, places: 1, tries: 1, envelopes: [item1] }));
        writeFileSync(join(d1, 'lease.json'), JSON.stringify({ batch: 'pk-1', captain: 'c', until: 100 }));
        const end1 = await captainHere(d1, r1.repo, {
          now: () => 0,
          see: seeGreen,
          batch: async g => {
            writeFileSync(join(r1.repo, 'docs/goals/GOAL-CELL.md'), doc);
            r1.git('add', '.');
            r1.git('commit', '-qm', 'valid goal');
            const head = r1.git('rev-parse', 'HEAD');
            return [{ id: g.id, state: 'done', summary: `CODE goal ${r1.base}..${head}\nGRID_RECEIPT ${envelopeId(item1)}\nD1 proven yes\nGRID_END` }];
          },
        });
        assert.equal(end1.done, 0, 'mechanically green authored goal must not be taken without reader');
        assert.equal(end1.said, 1, 'mechanically green authored goal must await reader review');
        assert.equal(end1.agreed, 0);
        assert.equal(end1.head, null, 'unreviewed authored goal must not be gathered');

        // 2. Same-maker reader cannot approve its own authored goal.
        const r2 = initRepo('repo-same-maker');
        const d2 = join(ctx.universeRoot, 'chunk-same-maker');
        mkdirSync(d2, { recursive: true });
        const item2 = plainWork({ do: 'Write goal from CELL-A', inputs: [], write: ['docs/goals/GOAL-CELL.md'], done: [{ id: 'D1', text: 'The goal preserves CELL-A' }] });
        writeFileSync(join(d2, 'chunk.json'), JSON.stringify({ batch: 'pk-2', captain: 'c', base: r2.base, places: 1, tries: 1, envelopes: [item2] }));
        writeFileSync(join(d2, 'lease.json'), JSON.stringify({ batch: 'pk-2', captain: 'c', until: 100 }));
        const end2 = await captainHere(d2, r2.repo, {
          now: () => 0,
          see: seeGreen,
          batch: async g => {
            writeFileSync(join(r2.repo, 'docs/goals/GOAL-CELL.md'), doc);
            r2.git('add', '.');
            r2.git('commit', '-qm', 'valid goal');
            const head = r2.git('rev-parse', 'HEAD');
            return [{
              id: g.id,
              state: 'done',
              summary: `CODE goal ${r2.base}..${head}\nGRID_RECEIPT ${envelopeId(item2)}\nD1 proven yes\nGRID_END`,
              sessionId: 'maker',
              answeredBy: [{ provider: 'maker-a', model: 'author' }],
            }];
          },
          read: {
            companyOf,
            batch: async g => [{
              id: g.id,
              state: 'done',
              summary: '',
              reply: `GRID_READ ${envelopeId(item2)}\nD1 yes source matches\nGRID_END`,
              answeredBy: [{ provider: 'maker-a', model: 'reader' }],
            }],
          },
        });
        assert.equal(end2.done, 0);
        assert.equal(end2.agreed, 0, 'same-maker reader cannot agree');
        assert.equal(end2.said, 1);
        assert.equal(end2.head, null);

        // 3. Another-maker reader objecting (condition became easier) blocks gathering.
        const r3 = initRepo('repo-objected');
        const d3 = join(ctx.universeRoot, 'chunk-objected');
        mkdirSync(d3, { recursive: true });
        const item3 = plainWork({ do: 'Write goal from CELL-A', inputs: [], write: ['docs/goals/GOAL-CELL.md'], done: [{ id: 'D1', text: 'The goal preserves CELL-A' }] });
        writeFileSync(join(d3, 'chunk.json'), JSON.stringify({ batch: 'pk-3', captain: 'c', base: r3.base, places: 1, tries: 1, envelopes: [item3] }));
        writeFileSync(join(d3, 'lease.json'), JSON.stringify({ batch: 'pk-3', captain: 'c', until: 100 }));
        const end3 = await captainHere(d3, r3.repo, {
          now: () => 0,
          see: seeGreen,
          batch: async g => {
            writeFileSync(join(r3.repo, 'docs/goals/GOAL-CELL.md'), doc);
            r3.git('add', '.');
            r3.git('commit', '-qm', 'valid goal');
            const head = r3.git('rev-parse', 'HEAD');
            return [{
              id: g.id,
              state: 'done',
              summary: `CODE goal ${r3.base}..${head}\nGRID_RECEIPT ${envelopeId(item3)}\nD1 proven yes\nGRID_END`,
              sessionId: 'maker',
              answeredBy: [{ provider: 'maker-a', model: 'author' }],
            }];
          },
          read: {
            companyOf,
            batch: async g => [{
              id: g.id,
              state: 'done',
              summary: '',
              reply: `GRID_READ ${envelopeId(item3)}\nD1 no a condition became easier than the source cell\nGRID_END`,
              sessionId: 'reader',
              answeredBy: [{ provider: 'maker-b', model: 'reader' }],
            }],
          },
        });
        assert.equal(end3.done, 0);
        assert.equal(end3.agreed, 0);
        assert.equal(end3.stuck, 1, 'reader objection must block the piece');
        assert.equal(end3.head, null);

        // 4. Another-maker reader agreeing allows gathering, and same-cell writing is merged in one wave.
        const r4 = initRepo('repo-agreed');
        const d4 = join(ctx.universeRoot, 'chunk-agreed');
        mkdirSync(d4, { recursive: true });
        const item4a = plainWork({ do: 'Write goal from CELL-A', inputs: [], write: ['docs/goals/GOAL-CELL.md'], done: [{ id: 'D1', text: 'The goal preserves CELL-A' }] });
        const item4b = plainWork({ do: 'Write scene doc for CELL-A', inputs: [], write: ['docs/goals/GOAL-CELL.md'], done: [{ id: 'D1', text: 'The scene doc preserves CELL-A' }] });
        writeFileSync(join(d4, 'chunk.json'), JSON.stringify({ batch: 'pk-4', captain: 'c', base: r4.base, places: 2, tries: 1, envelopes: [item4a, item4b] }));
        writeFileSync(join(d4, 'lease.json'), JSON.stringify({ batch: 'pk-4', captain: 'c', until: 100 }));
        let batchCalls = 0;
        let readerSawPrompt = '';
        const end4 = await captainHere(d4, r4.repo, {
          now: () => 0,
          see: seeGreen,
          batch: async g => {
            batchCalls++;
            writeFileSync(join(r4.repo, 'docs/goals/GOAL-CELL.md'), doc);
            r4.git('add', '.');
            r4.git('commit', '-qm', 'valid goal');
            const head = r4.git('rev-parse', 'HEAD');
            const receipts = [item4a, item4b].map(item => `GRID_RECEIPT ${envelopeId(item)}\nD1 proven yes\nGRID_END`).join('\n');
            return [{
              id: g.id,
              state: 'done',
              summary: `CODE goal ${r4.base}..${head}\n${receipts}`,
              sessionId: 'maker',
              answeredBy: [{ provider: 'maker-a', model: 'author' }],
            }];
          },
          read: {
            companyOf,
            batch: async g => {
              readerSawPrompt = g.goal;
              const id = g.id.endsWith(envelopeId(item4a).slice(0, 10)) ? envelopeId(item4a) : envelopeId(item4b);
              return [{
                id: g.id,
                state: 'done',
                summary: '',
                reply: `GRID_READ ${id}\nD1 yes no condition became easier than the source cell\nGRID_END`,
                sessionId: 'reader',
                answeredBy: [{ provider: 'maker-b', model: 'reader' }],
              }];
            },
          },
        });
        assert.equal(batchCalls, 1, 'same-cell writing must remain merged in one wave');
        assert.ok(readerSawPrompt.includes('compare every written condition with its source cell'));
        assert.equal(end4.done, 0);
        assert.equal(end4.said, 0);
        assert.equal(end4.agreed, 2, 'another maker reader agreed to both merged pieces');
        assert.ok(end4.head !== null, 'reviewed authored goal is gathered');

        // Compare the actual source and written condition presented to the reader.
        for (const [name, claim, expected] of [
          ['preserved', 'Deliver all seven reports', 'agreed'],
          ['weakened', 'Deliver one report', 'stuck'],
        ] as const) {
          const r = initRepo(`repo-${name}`);
          const sourcePath = 'docs/goals/CELL-A.md';
          const source = '# CELL-A\nC1: Deliver all seven reports\n';
          writeFileSync(join(r.repo, sourcePath), source);
          r.git('add', '.'); r.git('commit', '-qm', 'source cell');
          const base = r.git('rev-parse', 'HEAD');
          const dir = join(ctx.universeRoot, `chunk-${name}`);
          mkdirSync(dir, { recursive: true });
          const work = plainWork({ do: `Write goal from ${sourcePath}`, inputs: [{ at: sourcePath, sha256: createHash('sha256').update(source).digest('hex') }], write: ['docs/goals/GOAL-CELL.md'], done: [{ id: 'D1', text: 'The goal preserves CELL-A' }] });
          writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: `pk-${name}`, captain: 'c', base, places: 1, tries: 1, envelopes: [work] }));
          writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: `pk-${name}`, captain: 'c', until: 100 }));
          let readings = 0;
          const end = await captainHere(dir, r.repo, {
            now: () => 0,
            see: seeGreen,
            batch: async g => {
              writeFileSync(join(r.repo, 'docs/goals/GOAL-CELL.md'), makeValidGoalDocument(claim));
              r.git('add', '.'); r.git('commit', '-qm', 'write goal');
              return [{ id: g.id, state: 'done', sessionId: 'author', answeredBy: [{ provider: 'maker-a', model: 'author' }], summary: `CODE goal ${base}..${r.git('rev-parse', 'HEAD')}\nGRID_RECEIPT ${envelopeId(work)}\nD1 proven yes\nGRID_END` }];
            },
            read: { companyOf, batch: async g => {
              readings++;
              const cell = /docs\/goals\/CELL-A\.md, all of it:\n\d+: # CELL-A\n\d+: C1: ([^\n]+)/u.exec(g.goal)?.[1];
              const written = /^\+- (Deliver [^\n]+)$/mu.exec(g.goal)?.[1];
              assert.ok(cell, 'reader must receive the source condition');
              assert.ok(written, 'reader must receive the written goal condition');
              const verdict = cell === written ? 'yes' : 'no';
              return [{ id: g.id, state: 'done', sessionId: 'independent-reader', summary: '', answeredBy: [{ provider: 'maker-b', model: 'reader' }], reply: `GRID_READ ${envelopeId(work)}\nD1 ${verdict} source and goal compared\nGRID_END` }];
            } },
          });
          assert.equal(readings, 1, `${name}: another maker must read the source and goal`);
          assert.equal(end[expected], 1, `${name}: expected ${expected} after comparing conditions`);
          if (expected === 'agreed') assert.ok(end.head, 'preserved goal is gathered');
          else assert.equal(end.head, null, 'weakened goal is not gathered');
        }

        ctx.recorder.event('promise-kept-grid-authoring', {
          noReaderSaid: end1.said,
          sameMakerAgreed: end2.agreed,
          objectedStuck: end3.stuck,
          agreedCount: end4.agreed,
          mergedCalls: batchCalls,
        });
        return { ok: true as const };
      } catch (error) {
        return simWorldFailure('promise-kept-grid-authoring failed', String(error));
      }
    },
  },
];
