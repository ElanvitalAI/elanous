import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { SettlementEvidence } from '../../../kit/goal-contract/settled.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { BoardJudgmentInput, SplitJudgment } from '../../../kit/requirement-judge/index.js';
import { reviewWordsFor } from '../../../kit/requirement-judge/scene-reading.js';
import { ROW_NOT_SEEN, reviewSceneRows } from '../../../kit/requirement-judge/scene-row-review.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE = 'READER-SEES-THE-WHOLE-SCENE', REF = `judge/${SCENE}`;
const CALLER = "import { run } from './the-called-part.js';\nexport const simWorldScenarios = [{ id: 'X', run: ctx => run(ctx) }];\n";
const CALLED = "export async function run(ctx) {\n  const seen = await product(ctx);\n  if (seen.restarted !== true) return { ok: false };\n  return { ok: true };\n}\n";
const CHECK = 'if (seen.restarted !== true) return { ok: false };';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: SCENE, title: 'The reader gets the scene files a scene calls and what the named review reported',
  async run(ctx) {
    const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
    const claim = 'What the review of #41234 reported no longer happens';
    const contract = { core: [{ id: 'C1', claim, security4: 'none', proof }], edges: [], universe: [] } as unknown as GoalContract;
    const evidence = { passedProofs: new Set([`sim:${REF}`]) } as unknown as SettlementEvidence;
    const reviews = join(ctx.universeRoot, 'review-results'); mkdirSync(reviews, { recursive: true });
    writeFileSync(join(reviews, `pr-41234-${'a'.repeat(12)}.json`), `${JSON.stringify({ findings: [{ text: 'the service is not started again after a crash' }] })}\n`);
    const said = reviewWordsFor(ctx.universeRoot, claim);
    const asked: BoardJudgmentInput[] = [];
    // The reader finds the measurement only when it is shown the called file.
    const reader = async (input: BoardJudgmentInput): Promise<SplitJudgment> => {
      asked.push(input);
      const at = input.evidence.find(one => one.text.includes(CHECK));
      return { trusted: true, policyVersion: 'scene', requirements: [{ id: 'C1', classification: 'must', fulfilled: !!at, evidenceIds: at ? [at.id] : [], reason: at ? `It is measured by ${CHECK}` : 'No check asks whether the service started again.' }] };
    };
    const ask = async (kept: string, called: string | null) => {
      const answers: Record<string, string> = {};
      const passed = await reviewSceneRows(contract, evidence, [{ pr: 7, head: 'b'.repeat(40) }], (_head, path) => path.endsWith('the-called-part.ts') ? called : CALLER,
        reader, {}, 'CELL-1', undefined, join(ctx.universeRoot, kept), null, undefined, answers, undefined, { words: () => said });
      return { passed: passed.has('C1'), answer: answers.C1 };
    };
    // Answers the narrower question left behind: one «not measured», one quote.
    const oldKey = createHash('sha256').update(JSON.stringify(['CELL-1', { id: 'C1', text: claim, proof }, REF, CALLER])).digest('hex');
    const left = (dir: string, answer: string) => { mkdirSync(join(ctx.universeRoot, dir), { recursive: true }); writeFileSync(join(ctx.universeRoot, dir, `${oldKey}.json`), JSON.stringify(answer)); };
    left('refused-before', 'not-measured');
    const again = await ask('refused-before', CALLED), questions = asked.length, words = asked[0]?.evidence.find(one => one.id === 'CELL')?.text ?? '';
    const kept = await ask('refused-before', CALLED);
    left('seen-before', 'return run(ctx)'); left('seen-before', 'run: ctx => run(ctx)');
    const stands = await ask('seen-before', CALLED), afterStands = asked.length;
    const hidden = await ask('hidden', null);
    const why = readdirSync(join(ctx.universeRoot, 'hidden')).filter(name => name.endsWith('.why.txt')).map(name => readFileSync(join(ctx.universeRoot, 'hidden', name), 'utf8')).join('');
    const got = { again, questions, kept, askedAgain: afterStands - questions, stands, words, hidden, why: why.includes('No check asks whether the service started again.'), folder: existsSync(join(ctx.universeRoot, 'hidden')) };
    const want = { again: { passed: true, answer: 'by reader' }, questions: 1, kept: { passed: true, answer: 'by reader' }, askedAgain: 0, stands: { passed: true, answer: 'by reader' },
      words: '#41234: the service is not started again after a crash', hidden: { passed: false, answer: ROW_NOT_SEEN }, why: true, folder: true };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure(JSON.stringify({ got, want }));
  },
}];
