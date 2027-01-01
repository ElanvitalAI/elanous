// GRID-AUTHORING: the existing captain reader must compare written goals with their source cells.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
      const answer = { state: 'done', summary: '', sessionId: 'reader', reply: 'GRID_READ piece-1\nC1 yes source matches\nGRID_END', answeredBy: [{ provider: 'maker-b', model: 'reader' }] };
      assert.equal(readVerdict(answer, 'piece-1', open, ['maker-a'], company, false, ['maker']).verdict, 'agreed');
      assert.equal(readVerdict(answer, 'piece-1', open, ['maker-b'], company, false, ['reader']).verdict, 'unread');
      assert.equal(readVerdict({ ...answer, reply: 'GRID_READ piece-1\nC1 no a condition is easier\nGRID_END' }, 'piece-1', open, ['maker-a'], company, false, ['maker']).verdict, 'objected');
      assert.equal(readVerdict({ ...answer, reply: '' }, 'piece-1', open, ['maker-a'], company, false, ['maker']).verdict, 'unread');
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
      // Green path: a valid goal whose conditions are mechanically green still requires another brain's review before gathering.
      const validDocument = ['Goal title', '- GoalId: 0123456789abcdef', '- RootIntent: test', '- GoalType: research', '', ...['PROBLEM', 'WHAT TO BUILD', 'ACCEPTANCE CRITERIA', 'REQUIRED EVIDENCE', 'SCOPE BOUNDARY', '답하지 못하는 것', '불변식', '판정 신호'].flatMap(x => [`## ${x}`, x === 'ACCEPTANCE CRITERIA' ? '- First condition' : '- [proof] content', '']), '## CONTRACT', '```yaml', JSON.stringify(contract), '```'].join('\n');
      const greenRepo = join(ctx.universeRoot, 'author-green-repo'), greenChunk = join(ctx.universeRoot, 'author-green-chunk');
      mkdirSync(join(greenRepo, 'docs/goals'), { recursive: true }); mkdirSync(greenChunk, { recursive: true });
      const greenGit = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: greenRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      greenGit('init', '-q'); writeFileSync(join(greenRepo, 'start'), 'start'); greenGit('add', '.'); greenGit('commit', '-qm', 'base'); const greenBase = greenGit('rev-parse', 'HEAD');
      const greenItem = plainWork({ do: 'Write a valid goal', inputs: [], write: ['docs/goals/GOAL-CELL.md'], done: [{ id: 'D1', text: 'The goal is ready' }] });
      writeFileSync(join(greenChunk, 'chunk.json'), JSON.stringify({ batch: 'author-green', captain: 'c', base: greenBase, places: 1, tries: 1, envelopes: [greenItem] }));
      writeFileSync(join(greenChunk, 'lease.json'), JSON.stringify({ batch: 'author-green', captain: 'c', until: 100 }));
      const endNoReader = await captainHere(greenChunk, greenRepo, { now: () => 0, see: async () => new Map([['D1', { state: 'green', by: 'fake check' }]]), batch: async g => {
        writeFileSync(join(greenRepo, 'docs/goals/GOAL-CELL.md'), validDocument); greenGit('add', '.'); greenGit('commit', '-qm', 'valid goal');
        const head = greenGit('rev-parse', 'HEAD');
        return [{ id: g.id, state: 'done', summary: `CODE draft ${greenBase}..${head}\nGRID_RECEIPT ${envelopeId(greenItem)}\nD1 proven yes\nGRID_END` }];
      } });
      assert.equal(endNoReader.done, 0);
      assert.equal(endNoReader.said, 1);
      assert.equal(endNoReader.agreed, 0);
      assert.equal(endNoReader.head, null);

      // Shipped wave: keep the commits, let the question be written by the captain, and let
      // the outside reader answer only after it has seen that question.  This is deliberately
      // derived from the question files rather than a pre-written verdict.
      const waveRepo = join(ctx.universeRoot, 'author-wave-repo'), waveChunk = join(ctx.universeRoot, 'author-wave-chunk');
      mkdirSync(join(waveRepo, 'docs/goals'), { recursive: true }); mkdirSync(join(waveRepo, 'docs/cells'), { recursive: true });
      mkdirSync(join(waveRepo, 'docs/documents'), { recursive: true }); mkdirSync(waveChunk, { recursive: true });
      const waveGit = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: waveRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      waveGit('init', '-q'); writeFileSync(join(waveRepo, 'start'), 'start'); waveGit('add', '.'); waveGit('commit', '-qm', 'base'); const waveBase = waveGit('rev-parse', 'HEAD');
      const waveDone = (id: string, text: string, scene?: string) => [{ id, text, ...(scene ? { scene } : {}) }];
      const waveSource = plainWork({ do: 'Write the source cell docs/cells/CELL-A.md: CELL-A has all seven verbs.', write: ['docs/cells/CELL-A.md'], done: waveDone('CELL', 'CELL-A records all seven verbs', 'fleet/GRID-AUTHORING') });
      const waveScene = plainWork({ do: 'Write the GRID-AUTHORING scene implementation.', write: ['src/ux-sim/sim-world/fleet/grid-authoring-wave.ts'], done: waveDone('SCENE', 'The GRID-AUTHORING scene runs the captain wave', 'fleet/GRID-AUTHORING') });
      const waveDocument = plainWork({ do: 'Write the document for CELL-A.', write: ['docs/documents/CELL-A.md'], done: waveDone('DOC', 'The CELL-A document is present', 'fleet/GRID-AUTHORING') });
      const weakGoal = plainWork({ do: 'Write a goal from docs/cells/CELL-A.md. The source says all seven verbs; the draft says only the first verb.', write: ['docs/goals/GOAL-WEAK.md'], done: waveDone('WEAK', 'The goal preserves CELL-A: only the first verb') });
      const sameGoalA = plainWork({ do: 'Write a goal from docs/cells/CELL-A.md preserving all seven verbs (piece A).', write: ['docs/goals/GOAL-CELL.md'], done: waveDone('SAME-A', 'The goal preserves CELL-A: all seven verbs') });
      const sameGoalB = plainWork({ do: 'Write a goal from docs/cells/CELL-A.md preserving all seven verbs (piece B).', write: ['docs/goals/GOAL-CELL.md'], done: waveDone('SAME-B', 'The goal preserves CELL-A: all seven verbs') });
      const waveEnvelopes = [waveSource, waveScene, waveDocument, weakGoal, sameGoalA, sameGoalB];
      writeFileSync(join(waveChunk, 'chunk.json'), JSON.stringify({ batch: 'author-wave', captain: 'c', base: waveBase, places: 1, tries: 2, envelopes: waveEnvelopes }));
      writeFileSync(join(waveChunk, 'lease.json'), JSON.stringify({ batch: 'author-wave', captain: 'c', until: 100 }));
      const goalDocument = (claim: string, _file: string) => ['Goal title', '- GoalId: 0123456789abcdef', '- RootIntent: test', '- GoalType: research', '', ...['PROBLEM', 'WHAT TO BUILD', 'ACCEPTANCE CRITERIA', 'REQUIRED EVIDENCE', 'SCOPE BOUNDARY', '답하지 못하는 것', '불변식', '판정 신호'].flatMap(x => [`## ${x}`, x === 'ACCEPTANCE CRITERIA' ? `- ${claim}` : '- [proof] content', '']), '## CONTRACT', '```yaml', JSON.stringify({ contract: 'goal-contract@1', goal: 'CELL-A', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim, security4: 'none', proof: { kind: 'sim', ref: 'fleet/GRID-AUTHORING', status: 'new' } }], edges: [{ id: 'E1', case: 'An empty input', expect: 'fixed', proof: { kind: 'sim', ref: 'fleet/GRID-AUTHORING', status: 'new' } }], universe: [{ id: 'U1', universe: 'test', event: 'work', proof: { kind: 'sim', ref: 'fleet/GRID-AUTHORING', status: 'new' } }] }), '```'].join('\n');
      let waveCalls = 0, sameGroups = 0, weakAttempts = 0, readerQuestionCount = 0, readerVerdicts: string[] = [];
      const waveWait = async (_ms: number) => {
        const ask = join(waveChunk, 'ask'), keep = join(waveChunk, 'keep'), kept = join(waveChunk, 'kept');
        if (existsSync(keep)) for (const name of readdirSync(keep)) {
          const offer = JSON.parse(readFileSync(join(keep, name), 'utf8')) as { envelope: string; head: string };
          writeFileSync(join(kept, `${offer.envelope}.json`), JSON.stringify(offer));
        }
        if (!existsSync(ask)) return;
        for (const name of readdirSync(ask).filter(x => x.endsWith('.json') && !x.endsWith('.answer.json') && !x.endsWith('.status.json'))) {
          const question = JSON.parse(readFileSync(join(ask, name), 'utf8')) as { envelope: string; text: string; open: readonly { id: string }[] };
          const weak = question.text.includes('only the first verb');
          readerQuestionCount++;
          const piece = /GRID_READ ([0-9a-f]{64})/u.exec(question.text)?.[1] ?? question.envelope;
          const reply = [`GRID_READ ${piece}`, ...question.open.map(line => `${line.id} ${weak ? 'no' : 'yes'} ${weak ? 'the written condition is easier than CELL-A' : 'the written condition matches CELL-A'}`), 'GRID_END'].join('\n');
          readerVerdicts.push(weak ? 'no' : 'yes');
          writeFileSync(join(ask, `${name.slice(0, -5)}.answer.json`), JSON.stringify({ envelope: question.envelope, head: name.slice(name.indexOf('-') + 1, -5), end: { state: 'done', summary: '', sessionId: 'reader-session', reply, answeredBy: [{ provider: 'maker-b', model: 'reader' }] } }));
        }
      };
      const waveEnd = await captainHere(waveChunk, waveRepo, { keep: true, now: () => 0, wait: waveWait, see: async (_c, e) => new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'fake check' }])), batch: async goal => {
        waveCalls++;
        const same = goal.goal.includes('2 pieces of work on the same files'); if (same) sameGroups++;
        const weak = goal.goal.includes('docs/goals/GOAL-WEAK.md'); if (weak) weakAttempts++;
        if (goal.goal.includes('docs/cells/CELL-A.md')) writeFileSync(join(waveRepo, 'docs/cells/CELL-A.md'), 'CELL-A: all seven verbs\n');
        if (goal.goal.includes('grid-authoring-wave.ts')) { mkdirSync(join(waveRepo, 'src/ux-sim/sim-world/fleet'), { recursive: true }); writeFileSync(join(waveRepo, 'src/ux-sim/sim-world/fleet/grid-authoring-wave.ts'), 'export const scene = \'GRID-AUTHORING\';\n'); }
        if (goal.goal.includes('docs/documents/CELL-A.md')) writeFileSync(join(waveRepo, 'docs/documents/CELL-A.md'), 'CELL-A document: all seven verbs\n');
        if (weak) writeFileSync(join(waveRepo, 'docs/goals/GOAL-WEAK.md'), goalDocument(weakAttempts === 1 ? 'The goal preserves CELL-A: only the first verb' : 'The goal preserves CELL-A: all seven verbs', 'GOAL-WEAK'));
        if (same) writeFileSync(join(waveRepo, 'docs/goals/GOAL-CELL.md'), goalDocument('The goal preserves CELL-A: all seven verbs', 'GOAL-CELL'));
        waveGit('add', '.'); if (waveGit('status', '--porcelain')) waveGit('commit', '-qm', `wave ${waveCalls}`); const head = waveGit('rev-parse', 'HEAD');
        const receipts = waveEnvelopes.map(e => `GRID_RECEIPT ${envelopeId(e)}\n${e.done.map(d => `${d.id} proven yes`).join('\n')}\nGRID_END`).join('\n');
        return [{ id: goal.id, state: 'done', reply: `CODE draft ${waveBase}..${head}\n${receipts}`, summary: '', sessionId: 'maker-session', answeredBy: [{ provider: 'maker-a', model: 'writer' }] }];
      } });
      assert.equal(waveCalls, 7, `the captain ran the source, scene, document, weak retry and merged same-cell body (calls=${waveCalls}, groups=${sameGroups}, weak=${weakAttempts}, verdicts=${readerVerdicts.join(',')})`);
      assert.ok(readerQuestionCount >= 3, 'the captain wrote reader questions from the committed wave');
      assert.ok(sameGroups >= 1, 'two pieces targeting the same cell became one body group');
      assert.equal(weakAttempts, 2, 'the weakened clause was rejected and corrected on the next body');
      assert.ok(readerVerdicts.includes('no'), 'another brain rejected the weakened clause');
      assert.ok(readerVerdicts.includes('yes'), 'another brain approved the repaired goals');
      assert.equal(waveEnd.said, 0, 'no goal was used before another brain read it');
      assert.equal(waveEnd.left.length, 1, `the only left piece is the weakened goal rejected by the reader: ${JSON.stringify(waveEnd.left)}`);
      assert.equal(waveEnd.stuck, 1, `the weakened goal was refused by another brain: ${JSON.stringify(waveEnd)}`);
      assert.match(waveEnd.left[0]?.why ?? '', /read it and says no/u);
      assert.ok(waveEnd.head, 'the captain gathered the approved wave');
      assert.equal(existsSync(join(waveRepo, 'docs/cells/CELL-A.md')), true, 'the source cell was written');
      assert.equal(existsSync(join(waveRepo, 'docs/documents/CELL-A.md')), true, 'the document was written');
      // Exercise both gates through the captain using separate committed drafts.
      const rejected = async (name: string, draft: string) => {
        const r = join(ctx.universeRoot, `author-${name}-repo`), d = join(ctx.universeRoot, `author-${name}-chunk`);
        mkdirSync(join(r, 'docs/goals'), { recursive: true }); mkdirSync(d, { recursive: true });
        const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: r, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        g('init', '-q'); writeFileSync(join(r, 'start'), 'start'); g('add', '.'); g('commit', '-qm', 'base'); const b = g('rev-parse', 'HEAD');
        const work = plainWork({ do: 'Write a goal', inputs: [], write: ['docs/goals/GOAL-CELL.md'], done: [{ id: 'D1', text: 'The goal is ready' }] });
        writeFileSync(join(d, 'chunk.json'), JSON.stringify({ batch: name, captain: 'c', base: b, places: 1, tries: 1, envelopes: [work] }));
        writeFileSync(join(d, 'lease.json'), JSON.stringify({ batch: name, captain: 'c', until: 100 }));
        return captainHere(d, r, { now: () => 0, see: async () => new Map([['D1', { state: 'green', by: 'fake check' }]]), batch: async group => {
          writeFileSync(join(r, 'docs/goals/GOAL-CELL.md'), draft); g('add', '.'); g('commit', '-qm', 'draft');
          return [{ id: group.id, state: 'done', summary: `CODE draft ${b}..${g('rev-parse', 'HEAD')}\nGRID_RECEIPT ${envelopeId(work)}\nD1 proven yes\nGRID_END` }];
        } });
      };
      const lintRejected = await rejected('lint', validDocument.replace('- GoalType: research', '- GoalType: invalid'));
      assert.equal(lintRejected.done, 0, 'goal check failure must not be gathered');
      assert.match(lintRejected.left[0]?.why ?? '', /goal check:.*GoalType/u);
      const noSceneContract = { ...contract, core: [{ ...contract.core[0]!, proof: { ...proof, ref: 'SCENE' } }] };
      const sceneRejected = await rejected('no-scene', validDocument.replace(JSON.stringify(contract), JSON.stringify(noSceneContract)));
      assert.equal(sceneRejected.done, 0, 'condition without a scene must not be gathered');
      assert.match(sceneRejected.left[0]?.why ?? '', /every condition must name a scene/u);
      ctx.recorder.event('grid-authoring-reader', { asked: true, invalidGoalTaken: false, greenGoalWithoutReaderTaken: false });
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure('authoring reader check failed', String(error));
    }
  },
}];
