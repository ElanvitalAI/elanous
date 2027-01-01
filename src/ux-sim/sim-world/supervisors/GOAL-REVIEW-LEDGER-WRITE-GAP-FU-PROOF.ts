// SIM-WORLD supervisors · REVIEW-LEDGER-WRITE-GAP-FU (0.4.18 P1 · OP 12-17 · #47483 head review edges):
// The real self-review save (persistReviewedResult) against a real file ledger and a real review.lock held by a live pid —
//   S1 (C1 · C2 · E1) lock busy for the whole save, the caller passes an OLDER ledgerId → one gap row (new id · refused
//      stage-ledger-gap · not a reviewer failure) · the verdict file names stageLedgerGap and carries no ledgerId · every reader
//      reads the head as not reviewed: ledger (readLandReviewLive) · legacy file fallback (readTerraReview) · land review index
//      (createReviewIndex) · identity carry to a new head (identityCarriedReview).
//   S2 (heal) the lock frees → a fresh save of the same head writes its result row and replaces the gap.
//   S3 (C3 · E1) the lock frees only after the request step's retries ran out → request · assign · start · result all land.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { persistReviewedResult, identityCarriedReview } from '../../../agent-substrate/self-review-cli.js';
import { readTerraReview } from '../../../cli/land-graph-cli.js';
import { createReviewIndex } from '../../../land-graph/review-hold.js';
import { readLandReviewLive } from '../../../kit/stage-ledger/review-live.js';
import { appendReviewGapRow, fileReviewLedgerStore, loadReviewStagePolicy, projectReviewLedger, readJudgeReview, recordReviewResult, requestReview, reviewGapLedgerPath, reviewSubject, startReviewRun,
  REVIEW_GAP_LINE_MAX_BYTES, REVIEW_STAGE_GAP_REFUSAL } from '../../../kit/stage-ledger/review.js';
import { appendStage, stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

const HEAD = '0123456789abcdef0123456789abcdef01234567';
const OTHER_HEAD = 'fedcba9876543210fedcba9876543210fedcba98';
// the review policy's primary reviewer (resource facts · never a literal) — the land readers accept only a routed reviewer
const REVIEW_MODEL = resourceFacts().review.primary;
const OLD_LEDGER_ID = 'review-OLDER-REVIEW-OF-ANOTHER-RUN';

function holdLock(root: string, releaseAfterMs: number | null): { stop: () => void } {
  const lock = join(root, 'stage-ledger', 'review.lock');
  mkdirSync(join(root, 'stage-ledger'), { recursive: true });
  const secs = releaseAfterMs === null ? 600 : releaseAfterMs / 1000;
  const child = spawn('sh', ['-c', `sleep ${secs}; rm -f '${lock}'`], { stdio: 'ignore' });
  writeFileSync(lock, String(child.pid));
  // stop = the holder lets go (an unreaped killed child still answers kill(pid, 0), so the lock is removed with it)
  return { stop: () => { try { child.kill('SIGKILL'); } catch { /* gone */ } try { rmSync(lock, { force: true }); } catch { /* gone */ } } };
}

async function save(root: string, pr: string, verdict: string, ledgerId?: string): Promise<Record<string, unknown>> {
  const result = { pr, headCommit: HEAD, currentHeadCommit: HEAD, stale: false, reviewed: true, reviewer: 'sim-reviewer',
    model: REVIEW_MODEL, respondedModel: REVIEW_MODEL, verdict, mustFix: verdict === 'fail' ? ['sim real defect'] : [], shouldFix: [], securityFindings: [],
    reviewInputChars: 100, reviewDurationMs: 1000 };
  const path = join(root, 'review-results', `pr-${pr}-${HEAD.slice(0, 12)}.json`);
  await persistReviewedResult({ enriched: result, pinnedHead: HEAD, pr, canonicalResultPath: path, normalized: { result, count: 0 },
    lessonSignal: false, ...(ledgerId ? { ledgerId } : {}), stageReview: { reviewer: 'sim-reviewer', resultsDir: join(root, 'review-results') } });
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

function rowsOf(root: string, pr: number): Array<{ id: string; phase: string; meta: Record<string, unknown> }> {
  const read = fileReviewLedgerStore(root).read();
  if (!read.ok) throw new Error(read.error ?? 'review ledger unreadable');
  return read.rows.filter(r => r.subject === reviewSubject(pr, HEAD)) as unknown as Array<{ id: string; phase: string; meta: Record<string, unknown> }>;
}

async function withState<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; }
}

async function runProof(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // ── S1 · S2 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const root = join(ctx.universeRoot, 'gap');
  mkdirSync(root, { recursive: true });
  const PR = 5601;
  const s1 = await withState(root, async () => {
    const holder = holdLock(root, null);
    try { return await save(root, String(PR), 'pass', OLD_LEDGER_ID); } finally { holder.stop(); }
  });
  ctx.recorder.event('S1.saved', { ledgerId: s1.ledgerId, gap: s1.stageLedgerGap, gapRow: s1.stageLedgerGapRow });
  if (!String(s1.stageLedgerGap ?? '').includes('review ledger busy')) return fail('S1-gap-not-named', s1);
  if (s1.ledgerId !== undefined || s1.reviewId !== undefined) return fail('S1-old-ledgerId-fallback', { ledgerId: s1.ledgerId, reviewId: s1.reviewId });
  const gapRows = rowsOf(root, PR);
  if (gapRows.length !== 1 || gapRows[0]!.phase !== 'result') return fail('S1-gap-row-missing', gapRows);
  const g = gapRows[0]!;
  if (g.id === OLD_LEDGER_ID || g.id !== s1.stageLedgerGapRow) return fail('S1-gap-row-id', { row: g.id, saved: s1.stageLedgerGapRow });
  if (g.meta.reviewed !== false || g.meta.refused !== REVIEW_STAGE_GAP_REFUSAL || g.meta.failed !== false || !String(g.meta.gap ?? '').includes('busy')) {
    return fail('S1-gap-row-shape', g.meta);
  }
  const entry = projectReviewLedger(fileReviewLedgerStore(root).read().rows).entries.get(reviewSubject(PR, HEAD));
  if (!entry || entry.reviewed || !entry.gap) return fail('S1-projection-not-fail-closed', entry ?? null);
  if (readLandReviewLive(root, PR, HEAD) !== null) return fail('S1-ledger-reader-clear', readLandReviewLive(root, PR, HEAD));
  const terra = readTerraReview(join(root, 'review-results'), PR, HEAD);
  if (terra !== null) return fail('S1-legacy-file-fallback-clear', terra);
  const index = createReviewIndex(root, () => true, () => null, () => ['fail'])(PR);
  if (index.some(r => r.head === HEAD && r.verdict.toLowerCase() !== 'fail')) return fail('S1-land-index-clear', index);
  let gitCalls = 0;
  const carried = identityCarriedReview(String(PR), OTHER_HEAD, { reviewGitRun: (() => { gitCalls++; return { status: 1, stdout: '', stderr: 'sim' }; }) as never }, root);
  if (carried !== null || gitCalls !== 0) return fail('S1-gap-verdict-carried', { carried, gitCalls });

  const s2 = await withState(root, () => save(root, String(PR), 'pass'));
  ctx.recorder.event('S2.saved', { ledgerId: s2.ledgerId, gap: s2.stageLedgerGap });
  if (typeof s2.ledgerId !== 'string' || s2.stageLedgerGap !== undefined) return fail('S2-heal-not-written', s2);
  if (s2.ledgerId === s1.stageLedgerGapRow) return fail('S2-heal-reused-gap-id', { ledgerId: s2.ledgerId });
  const healed = projectReviewLedger(fileReviewLedgerStore(root).read().rows).entries.get(reviewSubject(PR, HEAD));
  if (!healed?.reviewed || healed.gap) return fail('S2-heal-projection', healed ?? null);
  if (readLandReviewLive(root, PR, HEAD)?.verdict !== 'pass') return fail('S2-heal-land-read', readLandReviewLive(root, PR, HEAD));

  // ── S3 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  // request: 4 lock waits (1.5 s each) + 0.2 + 0.4 + 0.6 s backoff ≈ 7.2 s busy → the lock frees at 8.5 s, inside assign's call.
  const root3 = join(ctx.universeRoot, 'late-free');
  mkdirSync(root3, { recursive: true });
  const PR3 = 5602;
  const s3 = await withState(root3, async () => {
    const holder = holdLock(root3, 8500);
    try { return await save(root3, String(PR3), 'pass'); } finally { holder.stop(); }
  });
  const states = rowsOf(root3, PR3).map(r => String(r.meta.state));
  ctx.recorder.event('S3.rows', { states, gap: s3.stageLedgerGap });
  if (states.join(',') !== 'requested,assigned,running,result') return fail('S3-rows-lost-after-request-retries', states);
  if (s3.stageLedgerGap !== undefined || typeof s3.ledgerId !== 'string') return fail('S3-saved-gap', s3);

  // ── S4 (#47530 r1 must 1) a committed FAIL, then a FAIL save whose rows gap → the head still reads FAIL ─────────────────
  const root4 = join(ctx.universeRoot, 'fail-then-gap');
  mkdirSync(root4, { recursive: true });
  const PR4 = 5604;
  const policy4 = loadReviewStagePolicy().policy!;
  const io4 = { store: fileReviewLedgerStore(root4), policy: policy4 };
  requestReview(io4, { pr: PR4, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' });
  const committed = recordReviewResult(io4, { pr: PR4, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: REVIEW_MODEL, model: REVIEW_MODEL,
    reviewed: true, verdict: 'fail', must: ['sim real defect'], securityFindings: [] });
  if (!committed.ok) return fail('S4-setup', committed);
  const s4 = await withState(root4, async () => {
    const holder = holdLock(root4, null);
    try { return await save(root4, String(PR4), 'fail'); } finally { holder.stop(); }
  });
  if (!s4.stageLedgerGap) return fail('S4-no-gap', s4);
  const proj4 = projectReviewLedger(fileReviewLedgerStore(root4).read().rows);
  const judge4 = readJudgeReview(proj4, PR4, HEAD);
  ctx.recorder.event('S4.judge', { judge: judge4 });
  if (judge4?.verdict !== 'fail' || judge4.must.length !== 1 || !proj4.entries.get(reviewSubject(PR4, HEAD))?.reviewed) return fail('S4-gap-hid-committed-fail', judge4);
  if (readLandReviewLive(root4, PR4, HEAD) === null) return fail('S4-land-lost-fail', null);
  // the gap-marked FAIL file is still a carry candidate (a FAIL holds its head) — the identity door is asked about it
  let gitCalls4 = 0;
  identityCarriedReview(String(PR4), OTHER_HEAD, { reviewGitRun: (() => { gitCalls4++; return { status: 1, stdout: '', stderr: 'sim' }; }) as never }, root4);
  if (gitCalls4 === 0) return fail('S4-gap-fail-skipped-by-carry', { gitCalls4 });

  // ── S5 (#47530 r1 must 2) the lock-free gap line: one line ≤ cap · rotation off · over the cap = cut or refused ──────────
  const policy = loadReviewStagePolicy().policy!;
  const root5 = join(ctx.universeRoot, 'gap-line');
  const io5 = { store: fileReviewLedgerStore(root5), policy };
  const cut = appendReviewGapRow(io5, { pr: 5605, head: HEAD, actor: 'SIM', reviewer: 'sim-reviewer', gap: 'busy '.repeat(2000) });
  const lines5 = readFileSync(reviewGapLedgerPath(root5), 'utf8').split('\n').filter(Boolean);
  if (!cut.ok || lines5.length !== 1 || Buffer.byteLength(lines5[0]!) + 1 > REVIEW_GAP_LINE_MAX_BYTES) return fail('S5-long-gap-not-cut', { cut, bytes: lines5.map(l => l.length) });
  const refused = appendReviewGapRow(io5, { pr: 5605, head: HEAD, actor: 'SIM', reviewer: 'r'.repeat(REVIEW_GAP_LINE_MAX_BYTES), gap: 'busy' });
  if (refused.ok || readFileSync(reviewGapLedgerPath(root5), 'utf8').split('\n').filter(Boolean).length !== 1) return fail('S5-over-cap-not-refused', refused);
  // the rotation boundary (#47530 r1b must 2): the live ledger is past its size cap — the gap row lands in the gap file, the next
  // locked append rotates review.jsonl, and the gap row is still read (never in a rotated inode · never lost from the live read)
  const root5b = join(ctx.universeRoot, 'gap-rotation');
  mkdirSync(join(root5b, 'stage-ledger'), { recursive: true });
  const big = stageLedgerPath(root5b, 'review');
  // One real row past the size cap: the rotated file is read too (#51306), and one line it cannot read stops the whole read.
  const before5b = { stage: 'review', id: 'review-sim-before', phase: 'request', at: new Date().toISOString(), actor: 'SIM', reason: 'x'.repeat(10 * 1024 * 1024 + 1024),
    path: 'review-loop', subject: reviewSubject(5698, HEAD), meta: { state: 'requested', via: 'review-loop', pr: 5698, head: HEAD } };
  writeFileSync(big, `${JSON.stringify(before5b)}\n`);
  const store5b = fileReviewLedgerStore(root5b);
  const gap5b = appendReviewGapRow({ store: store5b, policy }, { pr: 5605, head: HEAD, actor: 'SIM', reviewer: 'sim-reviewer', gap: 'busy' });
  if (!gap5b.ok) return fail('S5-gap-at-boundary-not-written', gap5b);
  const rotatedOk = appendStage(root5b, { stage: 'review', id: 'review-sim-after', phase: 'request', at: new Date().toISOString(), actor: 'SIM', reason: 'sim',
    path: 'review-loop', subject: reviewSubject(5699, HEAD), meta: { state: 'requested', via: 'review-loop', pr: 5699, head: HEAD } });
  const read5b = store5b.read();
  ctx.recorder.event('S5.rotation', { rotatedOk, rotated: existsSync(`${big}.1`), rows: read5b.rows.map(r => r.id) });
  if (!rotatedOk || !existsSync(`${big}.1`)) return fail('S5-setup-no-rotation', { rotatedOk });
  if (!read5b.ok || !read5b.rows.some(r => r.id === gap5b.id)) return fail('S5-gap-row-lost-at-rotation', read5b);
  if (!read5b.rows.some(r => r.id === before5b.id)) return fail('S5-rotated-row-lost', read5b.rows.map(r => r.id));
  const entry5b = projectReviewLedger(read5b.rows).entries.get(reviewSubject(5605, HEAD));
  if (!entry5b?.gap || entry5b.reviewed) return fail('S5-gap-not-read-after-rotation', entry5b ?? null);

  // ── S4b (#47530 r1b must 1) a committed clear, then a save whose rows gap → the committed clear is not erased ────────────
  const root4b = join(ctx.universeRoot, 'clear-then-gap');
  mkdirSync(root4b, { recursive: true });
  const PR4b = 5607;
  const io4b = { store: fileReviewLedgerStore(root4b), policy };
  requestReview(io4b, { pr: PR4b, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' });
  const clear4b = recordReviewResult(io4b, { pr: PR4b, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: REVIEW_MODEL, model: REVIEW_MODEL,
    reviewed: true, verdict: 'pass', must: [], securityFindings: [] });
  if (!clear4b.ok) return fail('S4b-setup', clear4b);
  const g4b = appendReviewGapRow(io4b, { pr: PR4b, head: HEAD, actor: 'SIM', reviewer: 'sim-reviewer', gap: 'review ledger busy' });
  const e4b = projectReviewLedger(fileReviewLedgerStore(root4b).read().rows).entries.get(reviewSubject(PR4b, HEAD));
  if (!g4b.ok || !e4b?.reviewed || e4b.verdict !== 'pass' || e4b.ledgerId !== clear4b.id) return fail('S4b-gap-erased-committed-clear', e4b ?? null);
  if (readLandReviewLive(root4b, PR4b, HEAD)?.verdict !== 'pass') return fail('S4b-land-lost-clear', readLandReviewLive(root4b, PR4b, HEAD));

  // ── S6 (#47530 r1 edge) a non-busy pre-result failure (another live run · already-reviewing) drops start · result still lands ─
  const root6 = join(ctx.universeRoot, 'non-busy');
  const PR6 = 5606;
  const io6 = { store: fileReviewLedgerStore(root6), policy, pidAlive: () => true };
  requestReview(io6, { pr: PR6, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' });
  startReviewRun(io6, { pr: PR6, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'other', slotToken: null, pid: process.pid });
  const s6 = await withState(root6, () => save(root6, String(PR6), 'pass'));
  const states6 = rowsOf(root6, PR6).map(r => String(r.meta.state));
  ctx.recorder.event('S6.rows', { states6, gap: s6.stageLedgerGap });
  if (states6.filter(x => x === 'running').length !== 1 || states6[states6.length - 1] !== 'result') return fail('S6-start-after-non-busy-failure', states6);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-LEDGER-WRITE-GAP-FU-PROOF',
  title: 'review lock busy through every retry → gap row · readers fail closed · no older ledgerId · late free keeps every row',
  run: runProof,
}];
