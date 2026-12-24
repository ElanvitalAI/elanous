// GRID-AUTHORING: the existing captain reader must compare written goals with their source cells.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { plainWork } from './grid-work-envelope.js';
import { readerText, readVerdict } from '../../../kit/grid/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-AUTHORING',
  title: 'A captain asks an independent reader to compare conditions to their source',
  async run(ctx) {
    try {
      const open = [{ id: 'C1', by: 'not mechanically checked' }];
      const question = readerText('read-1', 'piece-1', { do: 'Write a goal from CELL-A', done: [{ id: 'C1', text: 'The goal preserves CELL-A' }] }, open, 'base', '012345678901', 'CELL-A: all seven verbs');
      assert.ok(question.includes('compare every written condition with its source cell'));
      assert.ok(question.includes('say no if any condition is easier or missing'));
      assert.ok(question.includes('unsure if the source cannot be found'));
      const company = (b: { provider: string; model: string }) => b.provider;
      const answer = { state: 'done', summary: '', reply: 'GRID_READ piece-1\nC1 yes source matches\nGRID_END', answeredBy: [{ provider: 'maker-b', model: 'reader' }] };
      assert.equal(readVerdict(answer, 'piece-1', open, ['maker-a'], company).verdict, 'agreed');
      assert.equal(readVerdict(answer, 'piece-1', open, ['maker-b'], company).verdict, 'unread');
      assert.equal(readVerdict({ ...answer, reply: 'GRID_READ piece-1\nC1 no a condition is easier\nGRID_END' }, 'piece-1', open, ['maker-a'], company).verdict, 'objected');
      assert.equal(readVerdict({ ...answer, reply: '' }, 'piece-1', open, ['maker-a'], company).verdict, 'unread');
      // Real captain, git and goal lint; only the outside body and measurement are fake.
      const repo = join(ctx.universeRoot, 'author-repo'), dir = join(ctx.universeRoot, 'author-chunk');
      mkdirSync(join(repo, 'docs/goals'), { recursive: true }); mkdirSync(dir, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git('init', '-q'); writeFileSync(join(repo, 'start'), 'start'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      const item = plainWork({ do: 'Write a goal', inputs: [], write: ['draft.md'], done: [{ id: 'D1', text: 'The goal is ready' }] });
      writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'author', captain: 'c', base, places: 1, tries: 1, envelopes: [item] }));
      writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'author', captain: 'c', until: 100 }));
      const proof = { kind: 'sim', ref: 'fleet/SCENE', status: 'new' };
      const contract = { contract: 'goal-contract@1', goal: 'CELL', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: 'First condition', security4: 'none', proof }], edges: [{ id: 'E1', case: 'An empty input', expect: 'fixed', proof }], universe: [{ id: 'U1', universe: 'test', event: 'work', proof }] };
      const document = ['Goal title', '- GoalId: 0123456789abcdef', '- RootIntent: test', '- GoalType: research', '', ...['PROBLEM', 'WHAT TO BUILD', 'ACCEPTANCE CRITERIA', 'REQUIRED EVIDENCE', 'SCOPE BOUNDARY', '답하지 못하는 것', '불변식', '판정 신호'].flatMap(x => [`## ${x}`, ...(x === 'ACCEPTANCE CRITERIA' ? ['- First condition', 'Second condition'] : ['- [proof] content']), '']), '## CONTRACT', '```yaml', JSON.stringify(contract), '```'].join('\n');
      let calls = 0;
      const end = await captainHere(dir, repo, { now: () => 0, see: async () => new Map([['D1', { state: 'green', by: 'fake check' }]]), batch: async g => {
        calls++; writeFileSync(join(repo, 'draft.md'), document); git('add', '.'); git('commit', '-qm', 'draft');
        const head = git('rev-parse', 'HEAD');
        return [{ id: g.id, state: 'done', summary: `CODE draft ${base}..${head}\nGRID_RECEIPT ${envelopeId(item)}\nD1 proven yes\nGRID_END` }];
      } });
      assert.equal(calls, 1);
      assert.equal(end.done, 0);
      assert.equal(end.head, null);
      assert.match(end.left[0]!.why, /every acceptance condition must be a single list item/u);
      ctx.recorder.event('grid-authoring-reader', { asked: true, invalidGoalTaken: false });
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure('authoring reader check failed', String(error));
    }
  },
}];
