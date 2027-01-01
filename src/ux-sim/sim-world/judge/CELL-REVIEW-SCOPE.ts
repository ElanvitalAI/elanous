import { spawnElanous } from '../../../instance/spawn-elanous.js';
// Shipped command → scripted reviewer → saved record → real judge tick.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario } from '../types.js';
import { tierModel } from '../../../llm/model-defaults.js';
import { CELL_SECURITY_MODEL, cellReviewScope } from '../../../kit/requirement-judge/cell-review-scope.js';
import { cellReviewHistory, judgeCellReview } from '../../../kit/requirement-judge/contract-review.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const ID = 'CELL-REVIEW-SCOPE';
const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
export const simWorldScenarios: SimWorldScenario[] = [{ id: ID, title: 'Unknown promises need quoted terra scope before the judge reads a shipped cell review', async run(ctx) {
  // Mission runners may put both their universe and TMPDIR under the protected operating tree.
  const scratch = isInsideOpsRoot(ctx.universeRoot) ? (isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir()) : ctx.universeRoot;
  const root = mkdtempSync(join(scratch, 'cell-scope-'));
  const repo = join(root, 'repo'); mkdirSync(repo);
  const source = resolve(import.meta.dir, '../../../..');
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: root };
  delete env.ELANOUS_CONFIG_DIR;
  const failures: string[] = [];
  const resultEvents = new Map<number, Record<string, unknown>>();
  const equal = (label: string, expected: unknown, actual: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  };
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 30_000 });
    if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim();
  };
  const commit = (message: string) => { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  try {
    ctx.recorder.event('cell-scope.fixture-root', { root, universeRoot: ctx.universeRoot });
    git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@example.invalid');
    writeFileSync(join(repo, 'base.txt'), 'base'); commit('base');
    mkdirSync(join(repo, 'src/kit/requirement-judge'), { recursive: true }); writeFileSync(join(repo, 'src/kit/requirement-judge/contract-evidence.ts'), 'export const ordinary = true;\n');
    const first = commit('first (#101)');
    writeFileSync(join(repo, 'src/second.ts'), 'export const second = true;\n');
    const main = commit('second (#102)'); git('update-ref', 'refs/remotes/origin/main', main);
    const landings = [{ pr: 101, landing: first }, { pr: 102, landing: main }];
    const contracts: Record<string, GoalContract> = {};
    const cells = ['SCOPE-A', 'SCOPE-B'];
    for (const cell of cells) contracts[cell] = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: `The ${cell} result keeps the ordinary behavior.`, security4: 'unknown', proof }],
      edges: [{ id: 'E1', case: `The ${cell} other input is pinned.`, expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: `Read the ${cell} landed result.`, proof }] };
    let index = 0;
    // Each command has its own state directory. Run a small batch at a time so
    // both engines fit the pack wall cap even when CLI startup is slow.
    async function batch<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
      for (let i = 0; i < items.length; i += 3) {
        const outcomes = await Promise.allSettled(items.slice(i, i + 3).map(run));
        for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
      }
    }
    // Judge ticks share the fixture repository's rollout policy; keep its write
    // and the complete tick together while the independent commands run in parallel.
    let judgeTail: Promise<void> = Promise.resolve();
    async function reviewAndJudge(label: string, options: { prClear?: boolean; cell?: string; listed?: boolean; rolloutOff?: boolean; corrupt?: boolean; mixedKind?: boolean; stop?: string; customer?: boolean; done?: string; refused?: boolean; answer?: string; quote?: string; files?: readonly string[]; change?: boolean; dry?: boolean; edit?: (record: Record<string, unknown>) => void } = {}) {
      const cell = options.cell ?? cells[0]!;
      const original = contracts[cell]!;
      const contract = { ...original, ...(options.stop ? { stop: [options.stop] } : {}), ...(options.customer ? { core: [{ ...original.core[0]!, claim: 'The customer output is readable.' }] } : {}), ...(options.mixedKind ? { core: [...original.core, { ...original.core[0]!, id: 'C2', claim: 'A permission promise is declared.', security4: 'authz' as const }] } : {}) };
      const caseIndex = index++;
      const state = join(root, `${caseIndex}-${label}`); mkdirSync(state);
      const fixture = `import { setElanousConfigDir } from ${JSON.stringify(join(source, 'src/elanous-config-dir.ts'))};
import { add } from ${JSON.stringify(join(source, 'src/release-loop/feature-store.ts'))};
setElanousConfigDir(process.env.ELANOUS_STATE_DIR!);
add('0.4.27', ${JSON.stringify({ id: cell, title: 'Ordinary scope', status: 'yellow', evidence: '#101 #102', contract, ...(options.done ? { doneCriterion: options.done } : {}), updatedAt: '2026-12-24T00:00:00Z', updatedBy: 'scene' })}, '0.4.26', '0.4.27');`;
      const capture = join(state, 'calls.jsonl');
      const answer = { answer: options.answer ?? 'none', quote: options.quote ?? contract.core[0]!.claim, files: options.files ?? ['src/kit/requirement-judge/contract-evidence.ts'] };
      const reviewer = join(state, 'reviewer.ts');
      // Seed the real fixture board in the reviewer preload, avoiding a second process for every case.
      writeFileSync(reviewer, fixture + `\nimport { mock } from 'bun:test';
import { appendFileSync } from 'node:fs';
const path = ${JSON.stringify(join(source, 'src/llm.ts'))};
const real = await import(path);
mock.module(path, () => ({ ...real, streamLLM: async (messages, onChunk, options) => {
  appendFileSync(${JSON.stringify(capture)}, JSON.stringify({ messages, model: options.model }) + '\\n');
  options.onResolvedProvider?.('scene-reviewer', options.model);
  return messages.some(m => m.content.startsWith('Classify the security kind')) ? ${JSON.stringify(JSON.stringify(answer))} : 'VERDICT: PASS\\nMUST-FIX: none\\nSHOULD-FIX: none\\nROW C1: kept src/kit/requirement-judge/contract-evidence.ts:1\\nROW E1: kept src/kit/requirement-judge/contract-evidence.ts:1\\nROW U1: kept src/kit/requirement-judge/contract-evidence.ts:1';
} }));`);
      const child = spawnElanous([reviewer, join(source, 'bin/elanous.mjs'), `--test=${state}`, '--config-dir', state, 'self', 'review', '--cell', cell, '--commit', main, '--model', tierModel('better'), '--save', 'cell', '--json', ...(options.dry ? ['--dry-run'] : [])],
        { cwd: repo, stateDir: state, bin: '--preload', timeout: 45_000, env: { ...env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit',
          ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
          ELANOUS_TEST_FAKE_LLM_CAPTURE: capture, ELANOUS_TEST_FAKE_LLM_SCRIPT: '',
          ELANOUS_TEST_FAKE_LLM_RESPONSE: 'VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none',
          ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: JSON.stringify([{ when: 'Classify the security kind', text: JSON.stringify(answer) }]) } });
      const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveResult, reject) => {
        let stdout = '', stderr = '';
        child.stdout!.setEncoding('utf8').on('data', (data: string) => { stdout += data; });
        child.stderr!.setEncoding('utf8').on('data', (data: string) => { stderr += data; });
        child.once('error', reject);
        child.once('close', status => resolveResult({ status, stdout, stderr }));
      });
      const calls = existsSync(capture) ? readFileSync(capture, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
      const path = join(state, 'review-results', `cell-${cell}-${main.slice(0, 12)}.json`);
      if (options.dry) { equal(`${label}.dry-exit`, 0, result.status); equal(`${label}.dry-spend`, 0, calls.length); equal(`${label}.dry-record`, false, existsSync(path)); return; }
      const classificationDenied = (options.answer !== undefined && options.answer !== 'none') || options.quote !== undefined || options.files !== undefined;
      if (options.refused) {
        equal(`${label}.refused-command`, true, result.status !== 0); equal(`${label}.no-spend`, 0, calls.length); equal(`${label}.no-record`, false, existsSync(path));
      } else {
        equal(`${label}.command`, classificationDenied ? 1 : 0, result.status);
        equal(`${label}.review-turns`, classificationDenied ? 1 : 2, calls.length);
        if (!existsSync(path)) { failures.push(`${label}.missing-record: ${result.stdout} ${result.stderr}`); return; }
      }
      const saved: Record<string, unknown> = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
      if (!options.refused) {
        equal(`${label}.reviewed`, !classificationDenied, saved.reviewed);
        const questions = calls.filter(c => c.messages.some((m: { content: string }) => typeof m.content === 'string' && m.content.startsWith('Classify the security kind')));
        equal(`${label}.one-scope-question`, 1, questions.length);
        equal(`${label}.scope-model`, CELL_SECURITY_MODEL, questions[0]?.model);
      }
      if (options.edit) { options.edit(saved); writeFileSync(path, JSON.stringify(saved)); }
      if (options.corrupt) writeFileSync(path, '{unreadable record');
      const freshContract: GoalContract = options.change ? { ...contract, core: [{ ...contract.core[0]!, claim: 'The changed promise now asks something else.' }] } : contract;
      let row: CellIn = { id: cell, title: 'Ordinary scope', status: 'yellow', contract: freshContract, ...(options.done ? { doneCriterion: options.done } : {}),
        evidence: `#101 #102\nE4 test 층 — runId ${ID} · 칸 ${cell} · 명령: bun test ./src/agent-substrate/cell-review-record.test.ts · rc 0` };
      const facts = new Map<number, PrFacts>(landings.map(l => [l.pr, { pr: l.pr, merged: true, landedHead: l.landing,
        files: [l.pr === 101 ? 'src/kit/requirement-judge/contract-evidence.ts' : 'src/second.ts'], securityFindings: [],
        binding: { declared: [cell], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: options.prClear === true, securityClear: true,
        receipt: { head: l.landing, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: ['src/kit/requirement-judge/contract-evidence.ts'], grade: 'L2' } } as PrFacts]));
      const summaries: SimSummaryIn[] = landings.flatMap(({ pr, landing }) => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${landing.slice(0, 12)}-s${seed}-SETTLED-FORMULA-ONE`,
        summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: 'SETTLED-FORMULA-ONE', engine, seed, expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })));
      const ports: ButlerPorts = { memory: fileMemory(join(state, 'judge')), merged: new Set(facts.keys()), freshFacts: () => facts, readCell: () => row,
        sign: (_id, evidence, _expected, _attribution, apply) => { apply(() => { row = { ...row, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; }); },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, doorHoldMs: 0,
        judgeCriterion: quotingReader, simSourceAt: (_head, file) => { try { return readFileSync(join(source, file), 'utf8'); } catch { return null; } }, simSummaries: () => summaries,
        cellReviewContext: { stateRoot: state, repo, main } };
      const judge = judgeTail.then(async () => {
        mkdirSync(join(repo, 'graphs/policies'), { recursive: true });
        writeFileSync(join(repo, 'graphs/policies/cell-review-scope.yaml'), JSON.stringify({ person_reads_first: !options.rolloutOff, read_by_person: options.listed === false ? [] : cells }));
        const asked = cellReviewScope({ cell, title: row.title, doneCriterion: row.doneCriterion, contract: freshContract, files: [...facts.values()].flatMap(f => f.files ?? []), source: 'judge', stage: 'prepare' }).eligible;
        const review = asked ? judgeCellReview({ stateRoot: state, repo, main, cell, row, history: cellReviewHistory(repo, main) }) : null; // as the tick asks it
        const tick = await runTick({ now: new Date('2026-12-24T05:19:00Z'), version: '9.9.9', cells: [row], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
        return { tick, review };
      });
      judgeTail = judge.then(() => {}, () => {});
      const { tick, review } = await judge;
      const signed = tick.signed.includes(cell), why = (review?.reasons ?? []).join(' '), refused = [...tick.signRefused, ...tick.notSigned].map(r => r.why).join(' ');
      // These cells carry the word «unknown». A quoted answer of the review clears the review, never the signature: that needs a held proof and DIRECTOR's reading.
      equal(`${label}.not-signed-by-a-review-alone (${refused})`, [false, true], [signed, refused.includes('is signed only by a held scene proof')]);
      const reviewClear = !review?.blocking && !review?.deferred && (review?.clear === true || options.prClear === true);
      resultEvents.set(caseIndex, { label, signed, reviewClear, why, refused, saved });
      return { signed, reviewClear, deferred: review?.deferred === true, why, saved, calls };
    }
    await batch(cells, async cell => { const result = await reviewAndJudge(cell, { cell }); equal(`C1.${cell}.review-clear (${result?.why})`, true, result?.reviewClear); });
    if (failures.length) return { ok: false, diff: failures.join('\u2028') };
    await batch(['not-listed', 'rollout-off', 'customer-stop'] as const, async label => {
      if (label === 'not-listed') {
        const result = await reviewAndJudge(label, { listed: false });
        equal('P4.unlisted.pinned', false, result?.reviewClear); equal('P4.unlisted.reason', true, result?.why.includes('a person reads this first'));
      } else if (label === 'rollout-off') {
        const result = await reviewAndJudge(label, { listed: false, rolloutOff: true }); equal('P4.rollout-off.review-clear', true, result?.reviewClear);
      } else {
        const result = await reviewAndJudge(label, { stop: 'Do not touch customer or 고객 records.' }); equal('C2.customer-stop.review-clear', true, result?.reviewClear);
      }
    });
    if (failures.length) return { ok: false, diff: failures.join('\u2028') };
    await batch([['customer-claim', { customer: true }], ['customer-done', { done: 'The 고객 output is readable.' }],
      ['money-stop', { stop: 'Do not move money.' }], ['payment-stop', { stop: 'Do not make payment.' }], ['deletion-stop', { stop: 'Do not perform deletion.' }]] as const, async ([label, options]) => {
      const result = await reviewAndJudge(label, { ...options, refused: true }); equal(`C2.${label}.pinned`, false, result?.reviewClear);
    });
    if (failures.length) return { ok: false, diff: failures.join('\u2028') };
    await batch(['unknown', 'secret', 'authz', 'exec-approval', 'data-loss'], async answer => {
      const result = await reviewAndJudge(answer, { answer }); equal(`E1.${answer}.pinned`, false, result?.reviewClear);
    });
    if (failures.length) return { ok: false, diff: failures.join('\u2028') };
    await batch([
      ['false-quote', { quote: 'This sentence was never promised.' }],
      ['done-only-quote', { done: 'The done-only sentence is not a contract promise.', quote: 'The done-only sentence is not a contract promise.' }],
      ['false-file', { files: ['src/not-changed.ts'] }],
      ['empty-files', { files: [] }],
      ['one-false-file', { files: ['src/kit/requirement-judge/contract-evidence.ts', 'src/not-changed.ts'] }],
      ['changed-promise', { change: true }],
      ['other-model', { edit: (r: Record<string, unknown>) => { (r.securityKind as Record<string, unknown>).model = 'another-model'; } }],
      ['missing-field', { edit: (r: Record<string, unknown>) => { delete (r.securityKind as Record<string, unknown>).askedAt; } }],
      ['missing-answer', { edit: (r: Record<string, unknown>) => { delete r.securityKind; } }],
    ] as const, async ([label, options]) => { const result = await reviewAndJudge(label, options); equal(`E1.${label}.pinned`, false, result?.reviewClear); });
    await batch(['refused-scope-keeps-clear-pr-reviews', 'named-with-unknown', 'unreadable', 'dry'] as const, async label => {
      if (label === 'refused-scope-keeps-clear-pr-reviews') {
        const result = await reviewAndJudge(label, { answer: 'authz', prClear: true });
        equal(`E1.refused-scope-keeps-clear-pr-reviews (${result?.why})`, true, result?.reviewClear);
      } else if (label === 'named-with-unknown') {
        const result = await reviewAndJudge(label, { mixedKind: true, refused: true }); equal('E1.named-with-unknown.pinned', false, result?.reviewClear);
      } else if (label === 'unreadable') {
        const result = await reviewAndJudge(label, { corrupt: true }); equal('E1.unreadable.pinned', false, result?.reviewClear);
        equal('E1.unreadable.retry', true, result?.why.includes('cell review unmeasured') && result.deferred);
      } else await reviewAndJudge(label, { dry: true });
    });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  } finally {
    for (const [, event] of [...resultEvents].sort(([a], [b]) => a - b)) ctx.recorder.event('cell-scope.result', event);
    rmSync(root, { recursive: true, force: true });
  }
} }];
