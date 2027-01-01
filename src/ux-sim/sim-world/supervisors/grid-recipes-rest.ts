// GRID-RECIPES-REST: six single-page grid recipes (review, green, triage, authoring, implementation, research)
// run through the same door without work-type-specific code, each defining its pass criteria.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import { envelopeId, parseEnvelope } from '../../../kit/grid/envelope.js';
import { envelopeFromRecipe, listGridRecipes, makeRecipeChunk, readGridRecipe } from '../../../kit/grid/recipes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_RECIPES = ['authoring', 'facts', 'green', 'implementation', 'research', 'review', 'triage'] as const;
const TRIAGE_ORDER = ['leave out', 'measure', 'land', 'close', 'repair', 'left'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-RECIPES-REST',
  title: 'Six grid recipes run through one door with pass criteria and PR triage order',
  async run(ctx) {
    try {
      // 1. All six single-page recipes exist, validate, and define pass criteria.
      assert.deepEqual(listGridRecipes(), [...EXPECTED_RECIPES]);
      for (const name of EXPECTED_RECIPES) {
        const recipe = readGridRecipe(name);
        assert.equal(recipe.kind, name);
        assert.equal(parseEnvelope(recipe).ok, true);
        assert.ok(recipe.done.length >= 1, `${name} defines pass criteria`);
        for (const d of recipe.done) assert.ok(d.text.trim().length > 0, `${name}.${d.id} has text`);
      }

      // 2. Triage recipe documents the exact PR sorting order from 12-23.
      const triageRecipe = readGridRecipe('triage');
      let cursor = -1;
      for (const step of TRIAGE_ORDER) {
        const next = triageRecipe.do.indexOf(step, cursor + 1);
        assert.ok(next > cursor, `triage recipe missing or out-of-order step: ${step}`);
        cursor = next;
      }

      // 3. Real git repo + real captainHere: run all six kinds through the same door.
      const repo = join(ctx.universeRoot, 'repo');
      mkdirSync(join(repo, 'src'), { recursive: true });
      mkdirSync(join(repo, 'docs/goals'), { recursive: true });
      const git = (...args: string[]) => execFileSync(
        'git',
        ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args],
        { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ).trim();
      git('init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'src/app.ts'), 'export const value = 1;\nexport const flag = true;\n');
      writeFileSync(join(repo, 'src/app.test.ts'), 'import { value } from "./app";\nif (value !== 1) throw new Error("bad");\n');
      git('add', '.');
      git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD');

      // 3a. Words/data recipes: review, research, and triage (including all 6 PR triage routes in order) + 1 negative unsubstantiated case.
      const wordsDir = join(ctx.universeRoot, 'words-chunk');
      mkdirSync(wordsDir, { recursive: true });
      const triageItems = [
        { target: 'PR #101 parked security PR', route: 'leave out', evidence: 'src/app.ts:1 "export const value = 1;"' },
        { target: 'PR #102 unmeasured PR', route: 'measure', evidence: 'src/app.test.ts:1 `import { value } from "./app";`' },
        { target: 'PR #103 clean PR red on main', route: 'land', evidence: 'src/app.test.ts:2 `if (value !== 1) throw new Error("bad");`' },
        { target: 'PR #104 fixed on main', route: 'close', evidence: 'src/app.ts:2 "export const flag = true;"' },
        { target: 'PR #105 conflict or red merged', route: 'repair', evidence: 'src/app.ts:1 "export const value = 1;"' },
        { target: 'PR #106 no tests or env suspect', route: 'left', evidence: 'src/app.ts:2 "export const flag = true;"' },
      ] as const;

      const reviewPiece = envelopeFromRecipe('review', { target: 'src/app.ts change', about: base });
      const researchPiece = envelopeFromRecipe('research', { target: 'value export', about: base });
      const badResearchPiece = envelopeFromRecipe('research', { target: 'missing proof', about: base });
      const triageChunk = makeRecipeChunk({
        batch: 'triage-batch',
        captain: 'captain-1',
        base,
        places: 1,
        tries: 1,
        recipe: 'triage',
        items: triageItems.map(t => ({ target: t.target, about: base })),
      });
      const wordsEnvelopes = [reviewPiece, researchPiece, badResearchPiece, ...triageChunk.envelopes];
      writeFileSync(join(wordsDir, 'chunk.json'), JSON.stringify({
        batch: 'words-batch',
        captain: 'captain-1',
        base,
        places: 1,
        tries: 1,
        envelopes: wordsEnvelopes,
      }));
      writeFileSync(join(wordsDir, 'lease.json'), JSON.stringify({ batch: 'words-batch', captain: 'captain-1', until: 1_900_000_000_000 }));

      const wordsEnd = await captainHere(wordsDir, repo, {
        now: () => 1_800_000_000_000,
        see: async () => new Map(),
        batch: async goal => {
          const piece = wordsEnvelopes.find(e => goal.goal.includes(envelopeId(e)))!;
          const id = envelopeId(piece);
          if (piece === badResearchPiece) {
            return [{ id: goal.id, state: 'done', summary: '', reply: `GRID_RECEIPT ${id}\nD1 proven unsubstantiated\nD2 proven unsubstantiated\nanswer unknown\nGRID_END` }];
          }
          const triageIndex = triageChunk.envelopes.findIndex(e => envelopeId(e) === id);
          if (triageIndex >= 0) {
            const t = triageItems[triageIndex]!;
            return [{
              id: goal.id,
              state: 'done',
              summary: '',
              reply: `GRID_RECEIPT ${id}\nD1 proven ${t.evidence}\nD2 proven ${t.evidence}\nanswer ${t.route}: ${t.target}\nGRID_END`,
            }];
          }
          return [{
            id: goal.id,
            state: 'done',
            summary: '',
            reply: `GRID_RECEIPT ${id}\nD1 proven src/app.ts:1 "export const value = 1;"\nD2 proven src/app.ts:2 "export const flag = true;"\nanswer pass: verified ${piece.kind}\nGRID_END`,
          }];
        },
      });
      assert.equal(wordsEnd.answered, 8);
      assert.equal(wordsEnd.said, 1);

      const wordsRows = readFileSync(join(wordsDir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      const observedRoutes = triageChunk.envelopes.map(e => {
        const row = wordsRows.find(r => r.envelope === envelopeId(e) && r.settled === 'answered');
        assert.ok(row, `triage piece ${envelopeId(e)} answered`);
        return String(row.words).split(':')[0];
      });
      assert.deepEqual(observedRoutes, [...TRIAGE_ORDER]);

      // 3b. Code recipes: green, implementation, authoring through the same captainHere door.
      const codeDir = join(ctx.universeRoot, 'code-chunk');
      mkdirSync(codeDir, { recursive: true });
      const greenPiece = envelopeFromRecipe('green', { target: 'src/app.test.ts', write: ['src/app.test.ts'] });
      const implPiece = envelopeFromRecipe('implementation', { target: 'src/app.ts', write: ['src/app.ts'] });
      const authorPiece = envelopeFromRecipe('authoring', { target: 'docs/goals/GOAL-sim.md', write: ['docs/goals/GOAL-sim.md'] });
      const codeEnvelopes = [greenPiece, implPiece, authorPiece];
      writeFileSync(join(codeDir, 'chunk.json'), JSON.stringify({
        batch: 'code-batch',
        captain: 'captain-1',
        base,
        places: 1,
        tries: 1,
        envelopes: codeEnvelopes,
      }));
      writeFileSync(join(codeDir, 'lease.json'), JSON.stringify({ batch: 'code-batch', captain: 'captain-1', until: 1_900_000_000_000 }));

      const proof = { kind: 'sim', ref: 'supervisors/GRID-RECIPES-REST', status: 'exists' };
      const goalContract = {
        contract: 'goal-contract@1',
        goal: 'CELL-SIM',
        sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: 'First condition', security4: 'none', proof }],
        edges: [{ id: 'E1', case: 'Empty case', expect: 'fixed', proof }],
        universe: [{ id: 'U1', universe: 'test', event: 'run', proof }],
      };
      const validGoalDoc = [
        'Goal title',
        '- GoalId: 0123456789abcdef',
        '- RootIntent: test',
        '- GoalType: research',
        '',
        ...['PROBLEM', 'WHAT TO BUILD', 'ACCEPTANCE CRITERIA', 'REQUIRED EVIDENCE', 'SCOPE BOUNDARY', '답하지 못하는 것', '불변식', '판정 신호']
          .flatMap(h => [`## ${h}`, ...(h === 'ACCEPTANCE CRITERIA' ? ['- First condition'] : ['- [proof] content']), '']),
        '## CONTRACT',
        '```yaml',
        JSON.stringify(goalContract),
        '```',
      ].join('\n');

      let workIndex = 0;
      const codeEnd = await captainHere(codeDir, repo, {
        now: () => 1_800_000_000_000,
        see: async (_c, e) => new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'seen green' }])),
        batch: async goal => {
          const piece = codeEnvelopes.find(e => goal.goal.includes(envelopeId(e)))!;
          const id = envelopeId(piece);
          const wt = join(ctx.universeRoot, `wt-${workIndex++}`);
          git('worktree', 'add', '-q', '-b', `branch-${workIndex}`, wt, goal.base);
          if (piece === greenPiece) writeFileSync(join(wt, 'src/app.test.ts'), 'import { value } from "./app";\nif (value !== 1) throw new Error("green");\n');
          else if (piece === implPiece) writeFileSync(join(wt, 'src/app.ts'), 'export const value = 1;\nexport const flag = false;\n');
          else { mkdirSync(join(wt, 'docs/goals'), { recursive: true }); writeFileSync(join(wt, 'docs/goals/GOAL-sim.md'), validGoalDoc); }
          const wtGit = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd: wt, encoding: 'utf8' }).trim();
          wtGit('add', '.');
          const receipt = [`GRID_RECEIPT ${id}`, ...piece.done.map(d => `${d.id} proven checked`), 'GRID_END'].join('\n');
          wtGit('commit', '-qm', `${piece.kind} done\n\n${receipt}`);
          const head = wtGit('rev-parse', 'HEAD');
          return [{ id: goal.id, state: 'done', summary: `CODE branch-${workIndex} ${goal.base}..${head}` }];
        },
      });
      assert.equal(codeEnd.done, 3, JSON.stringify(codeEnd.left));
      assert.equal(codeEnd.left.length, 0);

      ctx.recorder.event('grid.recipes', {
        recipes: listGridRecipes(),
        wordsAnswered: wordsEnd.answered,
        codeDone: codeEnd.done,
        triageRoutes: observedRoutes,
      });
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure(String(error instanceof Error ? error.stack : error));
    }
  },
}];
