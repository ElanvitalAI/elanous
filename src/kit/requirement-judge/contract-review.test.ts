import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerTaskReadCommands } from '../../cli/tasks-read-cli.js';
import type { TasksCliDeps } from '../../cli/tasks-cli.js';
import { runTick } from '../../judge-butler/body.js';
import { collectPrFacts } from '../../judge-butler/collector.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { writeTaskCards } from '../../task-agent/task-hand.js';
import { contractDocumentBlock, type GoalContract } from '../goal-contract/index.js';
import { gitAt, SMART_MERGE_IDENTITY } from '../../git-fs/smart-run.js';
import { createHash } from 'node:crypto';
import { gitSceneSourceAt, simSummariesInText } from './sim-evidence.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { stageLedgerPath } from '../stage-ledger/index.js';
import { recordReviewResult, REVIEW_STAGE, type ReviewStageEntry } from '../stage-ledger/review.js';
import { liveReviewIo } from '../stage-ledger/review-live.js';
import { contractReviewEvidence, generalReviewCoreClear } from './contract-review.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, setItem } from '../../release-loop/checklist.js';
import { quotingReader } from '../../ux-sim/sim-world/judge/SCENE-READ-WHERE-IT-STANDS.js';

const roots: string[] = [];
const cleanups: Array<() => void> = [];
const savedState = process.env.ELANOUS_STATE_DIR, savedSource = process.env.ELANOUS_STATE_DIR_SOURCE;
function useRoot(root: string) {
  const previous = { config: getElanousConfigDirOverride(), source: getElanousConfigDirOverrideSource() };
  cleanups.push(() => {
    if (previous.config) setElanousConfigDir(previous.config, previous.source); else resetElanousConfigDir();
  });
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; setElanousConfigDir(root);
}
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  if (savedState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedState;
  if (savedSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = savedSource;
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

test('judge signing and PR card both require a security result for that PR and head', async () => {
  const root = mkdtempSync(join(tmpdir(), 'contract-review-'));
  roots.push(root);
  useRoot(root);
  const io = liveReviewIo(root)!;
  const pr = 62793;
  const head = gitAt(import.meta.dir)(['rev-parse', 'HEAD']).stdout.trim();
  const cellId = 'SEC-RESULT';
  const scenario = 'SETTLED-FORMULA-ONE';
  const proof = { kind: 'sim', ref: `supervisors/${scenario}`, status: 'exists' } as const;
  const contract: GoalContract = {
    contract: 'goal-contract@1',
    sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'The result is bound to the head', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'A different head', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'Load the review ledger', proof }],
  };
  const model = resourceFacts().review.primary;
  const now = new Date('2026-12-07T00:00:00Z');
  const record = (number: number, sha: string, securityFindings?: string[]) => {
    expect(recordReviewResult(io, {
      pr: number, head: sha, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model,
      reviewed: true, verdict: 'pass', securityFindings, findings: [{ class: 'core', fixed: true, text: 'reject stale head' }],
    }, now).ok).toBe(true);
  };
  record(pr, head);
  record(pr + 1, head, []);
  record(pr, 'b'.repeat(40), []);

  const summary = {
    schema: 'sim-world.summary/1', runId: `${pr}-${head.slice(0, 12)}-fixture`,
    scenarios: [1, 2, 3, 4, 5].flatMap(seed => ['legacy', 'graph'].map(engine =>
      ({ scenario, world: 'supervisors', engine, seed, verdict: 'pass' }))),
  };
  const body = `칸: ${cellId}\n\n${contractDocumentBlock(contract)}\n\n\`\`\`json\n${JSON.stringify(summary)}\n\`\`\`\n`;
  const files = ['src/kit/requirement-judge/contract-review.test.ts'];
  const raw = `${files[0]}:\n(pass) reject stale head\n 1 pass\n 0 fail\n`;
  writeFileSync(join(root, 'focused.raw'), raw);
  const receipt = { pr, head, dir: root, host: 'fixture', rawDir: root, focused: files, focusedExit: 0,
    focusedSha: createHash('sha256').update(raw).digest('hex') };
  const status = { number: pr, head, base: 'main', draft: false, state: 'MERGED' as const, title: cellId, author: 'fixture', body, files };
  let cell: import('../../judge-butler/done-when.js').CellIn = { id: cellId, status: 'yellow', title: cellId, contract, evidence: `#${pr}` };
  const facts = () => collectPrFacts([pr], {
    merged: new Map([[pr, head]]), landedHead: () => head, prMeta: () => status,
    receipt: () => ({ ...receipt, focusedFiles: 1, focused: { pass: 1, fail: 0 } }),
    cells: [cell], security: () => [],
    contractReview: (number, sha) => contractReviewEvidence(root, number, sha, receipt),
  });
  const tick = (read = facts) => runTick({ now, version: '9.9.9', cells: [cell], prFacts: read(), holds: [], blocks: [], hands: [] }, {
    memory: fileMemory(root), merged: new Set(read().keys()), freshFacts: read, readCell: () => cell,
    sign: (_id, evidence) => { cell = { ...cell, status: 'green', updatedBy: 'JUDGE-BUTLER', evidence }; },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    simSourceAt: gitSceneSourceAt(process.cwd()), simSummaries: () => simSummariesInText(body), judgeCriterion: quotingReader, doorHoldMs: 0,
  });

  const taskStatePath = join(root, 'tasks.json');
  const id = 'ta-security-result';
  writeTaskCards(taskStatePath, [{ id, status: 'landed', createdAt: now.toISOString(), text: cellId, history: [], pr }]);
  const reads: NonNullable<TasksCliDeps['cardSettlementReads']> = {
    stateRoot: root, repo: process.cwd(), prNow: async () => status, receipt: () => receipt, security: () => [], summaries: () => [],
  };
  const show = async (json = false) => {
    const lines: string[] = [];
    const cli = new Command().exitOverride();
    registerTaskReadCommands(cli, { taskStatePath, cardSettlementReads: reads, output: line => lines.push(line), registerSink: async () => undefined });
    await cli.parseAsync(['tasks', 'show', id, ...(json ? ['--json'] : [])], { from: 'user' });
    return lines;
  };
  // A later PR needs scene supply even when the first three exhaust the diagnostic preview.
  const group = facts();
  const source = group.get(pr)!;
  for (const n of [pr, pr + 1, pr + 2, pr + 3]) {
    group.set(n, { ...source, pr: n, reviewCoreClear: false, reviewCarriedFrom: 'b'.repeat(40),
      ...(n === pr + 3 ? { reviewSceneAbsent: ['GHOST-SCENE'] } : {}) });
  }
  cell = { ...cell, evidence: [...group.keys()].map(n => `#${n}`).join('\n') };
  const missing = await tick(() => group);
  expect(missing.signRefused[0]?.why).toContain(`#${pr + 3} 장면 부재 GHOST-SCENE`);
  expect(missing.signRefused[0]?.wait).toBeUndefined();
  cell = { ...cell, evidence: `#${pr}` };
  const refused = await tick();
  expect(refused.signed).toEqual([]);
  expect(refused.signRefused).toContainEqual({ cell: cellId, wait: 'review', why: `Complete security review — missing security review clear on #${pr}@${head.slice(0, 12)}` });
  expect(await show()).toContain('Next: Complete core — scene row answers not read: C1, E1, U1');
  const before = JSON.parse((await show(true))[0]!).settlement;
  expect(before.settled).toBe(false);
  expect(before.missing).toContain('security');
  expect(before.missing).toContain('core');

  record(pr, head, []);
  expect(contractReviewEvidence(root, pr, head, receipt)).toEqual({ reviewCoreClear: true, securityClear: true });
  // A review that is clear for landing (its only finding does not block) still holds the cell while the new work is not done.
  const unfinished = (number: number, text: string, disposition?: 'clear') => {
    expect(recordReviewResult(io, { pr: number, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict: 'warn',
      securityFindings: [], findings: [{ class: 'edge', text }], ...(disposition ? { disposition } : {}) }, now).ok).toBe(true);
    return contractReviewEvidence(root, number, head, receipt).reviewCoreClear;
  };
  expect(unfinished(pr + 2, '새 기능 미완: the new switch is not wired')).toBe(false);
  expect(unfinished(pr + 3, '새 기능 미완: the new switch is not wired', 'clear')).toBe(false);
  expect(unfinished(pr + 5, '증명 부족: the scene writes the receipt it reads', 'clear')).toBe(false);
  expect(unfinished(pr + 4, 'two processes at the same instant')).toBe(true);
  const approved = await tick();
  expect({ signed: approved.signed, refused: approved.signRefused }).toEqual({ signed: [cellId], refused: [] });
  // The task card has no scene-row reader or saved answers, so it must not claim settlement.
  expect(await show()).toContain('Next: Complete core — scene row answers not read: C1, E1, U1');

  writeFileSync(stageLedgerPath(root, REVIEW_STAGE), '{broken');
  const unavailable = 'settlement evidence unavailable: review ledger corrupt JSON at line 1';
  const nextLine = (await show()).find(line => line.startsWith('Next: '));
  expect(nextLine).toStartWith(`Next: ${unavailable}`);
  expect(JSON.parse((await show(true))[0]!).settlement).toEqual({ settled: 'unknown', next: nextLine?.slice('Next: '.length) });
}, 300_000); // 출처: SC-1532 requires timeout 300 for named tests; this case performs repeated real Git-backed card reads.

test('the PR card judges every PR the cell cites and says unknown when a PR state is unreadable (#43819 review must-fix)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'contract-review-multi-'));
  roots.push(root);
  useRoot(root);
  const io = liveReviewIo(root)!;
  const [a, b] = [62801, 62802];
  const head = gitAt(import.meta.dir)(['rev-parse', 'HEAD']).stdout.trim();
  const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
  const contract: GoalContract = {
    contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'Both PRs are reviewed at their heads', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'Second PR unreviewed', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'Show the card', proof }],
  };
  const model = resourceFacts().review.primary;
  // PR A is fully reviewed; PR B (cited on the same cell) has no review at all
  expect(recordReviewResult(io, { pr: a, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict: 'pass', securityFindings: [] }, new Date()).ok).toBe(true);
  addItem('9.9.9', { id: 'MULTI', title: 'multi', dispatchKind: 'code', contract });
  setItem('9.9.9', 'MULTI', { evidence: `#${a}\n#${b}` }, 'OP');
  const taskStatePath = join(root, 'tasks.json');
  writeTaskCards(taskStatePath, [{ id: 'ta-multi', status: 'landed', createdAt: new Date().toISOString(), text: 'MULTI', history: [], pr: a, checklistVersion: '9.9.9', checklistId: 'MULTI' }]);
  const status = (n: number) => ({ number: n, head, base: 'main', draft: false, state: 'MERGED' as const, title: 'MULTI', author: 'fixture', body: '', files: ['src/cli/tasks-card-show.ts'] });
  const show = async (prNow: (n: number) => Promise<ReturnType<typeof status> | null>) => {
    const lines: string[] = [];
    const cli = new Command().exitOverride();
    registerTaskReadCommands(cli, { taskStatePath, output: line => lines.push(line), registerSink: async () => undefined,
      cardSettlementReads: { stateRoot: root, repo: process.cwd(), prNow, receipt: () => null, security: () => [], summaries: () => [] } });
    await cli.parseAsync(['tasks', 'show', 'ta-multi', '--json'], { from: 'user' });
    return JSON.parse(lines[0]!).settlement as { settled: boolean | 'unknown'; missing?: string[]; next: string };
  };
  const both = await show(async n => status(n));
  expect(both.settled).toBe(false);
  expect(both.missing).toContain('review_core');
  // a card PR the cell does not cite is not judged — only the bound set (A·B) counts, as in the judge
  writeTaskCards(taskStatePath, [{ id: 'ta-multi', status: 'landed', createdAt: new Date().toISOString(), text: 'MULTI', history: [], pr: 62899, checklistVersion: '9.9.9', checklistId: 'MULTI' }]);
  const unbound = await show(async n => status(n));
  expect(unbound.missing).toEqual(both.missing);
  writeTaskCards(taskStatePath, [{ id: 'ta-multi', status: 'landed', createdAt: new Date().toISOString(), text: 'MULTI', history: [], pr: a, checklistVersion: '9.9.9', checklistId: 'MULTI' }]);
  const unread = await show(async n => (n === b ? null : status(n)));
  expect(unread).toEqual({ settled: 'unknown', next: `PR state unreadable: #${b} — evidence not judged` });
}, 20_000);

// C1 E1 U1 (the proof scene run) lives in src/ux-sim/sim-world/supervisors/GOAL-JUDGE-REVIEW-CORE-FOCUSED-PIN-PROOF.sim.test.ts —
// a static import there (TEST-INTERFERENCE-RATCHET: a body dynamic import here ran past 5 s on a cold pod)

test('a PR fix commit must introduce the passing regression for the named finding', () => {
  const root = mkdtempSync(join(tmpdir(), 'pin-git-'));
  roots.push(root);
  const git = (...args: string[]) => {
    const result = gitAt(root)([...SMART_MERGE_IDENTITY, ...args]);
    expect(result.status).toBe(0);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('commit', '--allow-empty', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const file = 'repair.test.ts';
  writeFileSync(join(root, file), "test('keeps work local', () => {});\n");
  git('add', file);
  git('commit', '-qm', 'fix dirty checkout');
  const head = git('rev-parse', 'HEAD');
  const pr = 46595;
  const model = resourceFacts().review.primary;
  expect(recordReviewResult(liveReviewIo(root)!, {
    pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict: 'warn',
    findings: [{ class: 'core', fixed: true, text: 'dirty checkout' }],
  }).ok).toBe(true);
  const judge = (title: string, from = base) => {
    const raw = `${file}:\n(pass) ${title}\n 1 pass\n 0 fail\n`;
    writeFileSync(join(root, 'focused.raw'), raw);
    return contractReviewEvidence(root, pr, head, { pr, head, base: from, dir: root, rawDir: root, host: 'fixture',
      focused: [file], focusedExit: 0, focusedSha: createHash('sha256').update(raw).digest('hex') }, root);
  };
  // r1b should-1: a receipt that names no PR never pins a finding (it could be any PR's run of the same head)
  const rawNoPr = `${file}:\n(pass) keeps work local\n 1 pass\n 0 fail\n`;
  writeFileSync(join(root, 'focused.raw'), rawNoPr);
  expect(contractReviewEvidence(root, pr, head, { head, base, dir: root, rawDir: root, host: 'fixture',
    focused: [file], focusedExit: 0, focusedSha: createHash('sha256').update(rawNoPr).digest('hex') }, root).reviewCoreClear).toBe(false);
  // A failed git read must not poison the next round.
  renameSync(join(root, '.git'), join(root, '.git-away'));
  expect(judge('keeps work local').reviewCoreClear).toBe(false);
  renameSync(join(root, '.git-away'), join(root, '.git'));
  expect(judge('keeps work local')).toEqual({ reviewCoreClear: true, securityClear: false });
  expect(readdirSync(join(root, 'judge-history'))).toHaveLength(1);
  // A second review still works without git; it re-evaluates the current finding against saved history.
  renameSync(join(root, '.git'), join(root, '.git-away'));
  expect(judge('keeps work local').reviewCoreClear).toBe(true);
  expect(judge('unrelated').reviewCoreClear).toBe(false);
  renameSync(join(root, '.git-away'), join(root, '.git'));
  expect(judge('unrelated').reviewCoreClear).toBe(false);
  expect(judge('keeps work local', head).reviewCoreClear).toBe(false);
});

test('covers binds the fixed reviewer sentence and scene, and requires delta evidence for an unnamed finding', () => {
  const finding = { class: 'core', fixed: true, text: 'r1 core ①: reject stale head', scene: 'HEAD-CHECK' } as const;
  const entry = { pr: 7, head: 'a'.repeat(40), verdict: 'warn', must: [], securityFindings: [], findings: [finding] } as unknown as ReviewStageEntry;
  const cover = { pr: 8, head: 'b'.repeat(40), marker: 'r1 core ①', scene: finding.scene, target: entry.pr };
  const check = (patch = {}, scene: string | undefined = finding.scene, pass = true, delta = false) =>
    generalReviewCoreClear({ ...entry, findings: [{ ...finding, scene }] }, undefined, undefined,
      { supplies: [{ ...cover, ...patch }], passes: () => pass, deltaClear: () => delta });
  expect(check()).toBe(true);
  for (const patch of [{ target: 9 }, { marker: 'r2 core ①' }, { scene: 'HEAD-CHECK-OTHER' }, { pr: 7 }, { head: entry.head }])
    expect(check(patch)).toBe(false);
  expect(check({}, finding.scene, false)).toBe(false);
  expect(check({}, '')).toBe(false);
  expect(check({}, '', true, true)).toBe(true);
  expect(check({}, '', false, true)).toBe(false);
  const evidence = { supplies: [cover], passes: () => true, deltaClear: () => true };
  // REVIEW-BLOCKS-ONLY-REAL-HARM: a non-blocking finding does not hold the cell; one that says the new work is not done does.
  const beside = (text: string, fixed?: true) => generalReviewCoreClear({ ...entry, findings: [finding, { class: 'edge', text, ...(fixed ? { fixed } : {}) }] }, undefined, undefined, evidence);
  expect(beside('two processes at the same instant')).toBe(true);
  expect(beside('새 기능 미완: the new switch is not wired')).toBe(false);
  expect(beside('새 기능 미완: the new switch is not wired', true)).toBe(true);
  expect(beside('증명 부족: the scene writes the receipt it reads')).toBe(false);
  for (const patch of [{ must: ['open'] }, { securityFindings: ['secret'] }, { findings: [finding, finding] },
    { findings: [{ ...finding, fixed: undefined }] }, { findings: [{ ...finding, text: 'unrelated' }] }])
    expect(generalReviewCoreClear({ ...entry, ...patch }, undefined, undefined, evidence)).toBe(false);
  expect(generalReviewCoreClear(entry, undefined, undefined, { ...evidence, passes: () => { throw Error('missing'); } })).toBe(false);
});
