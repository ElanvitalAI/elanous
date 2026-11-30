// SIM-WORLD supervisors · BLOCK-ANSWER-RUNNER-STATUS (대표 11-30 09:2x «BRD 가 3개가 블록인데 왜 OP 에게 안 갔나» · «원격 손들이
// 아직 해결 안 됨»). 11-30 00:0x BRD parked 4 cells on TC/JUD asking the existing runner's state / coordinates / raw output /
// receipt path; the table answered OP's blocks only, the block clock's climb rode the routine digest, a JUD request was folded
// away. Per seed (ctx.seed … ctx.seed+4) in a fresh universe, with the SHIPPED tables (src/kit/mail-route/steward-mail.yaml ·
// graphs/policies/work-pull.yaml · graphs/policies/cos-door.yaml) and the REAL code paths:
//   T1 runner — 10 blocks on TC with --about runner (no live runner: a landed PR with a GREEN receipt · a 45-hour draft · a
//      finished run · nothing at all) → 10 answers, pattern E, proceed, signed RUN-DOCTOR, each line naming its evidence; the
//      «nothing» ones say «기존 수행선 없음 — 새로 실행 허용(재발사 아님)» · a live writer → E release (the cell goes to the pool)
//      · control: the same block on TC without --about waits (TC's own judgement) · a failed lookup waits too
//      · QA retro 11-30 09 «같은 꼴 질문 20 → 자동 답 20 · 사람 답 0»: 10 more blocks WITHOUT --about whose cell has a stale writer /
//      an old PR naming it → the door infers «runner» → 20 E answers, 0 for a person · a bare cell → «other» (waits) · a receipt
//      kind is never inferred · `eln work who` prints the same verdict ⊕ the successor rule
//   T2 board — a remote hand's block on HAND-STEWARD with --about board → F proceed: «정본 판 = HQ <v>» with the cell's owner /
//      writer and the HQ tool path (#40930)
//   T3 climb — 3 blocks on TC nobody answers: sweep at 46 min (cases open) · sweep at 67 min (climb) → ONE decision card to OP
//      «주인 TC 가 65분+ 무응답 블록 3건» · the router wakes on it (decision) · the COS door sends it to tier ② (important card)
//   T4 fold — a saturated JUD queue folded with keep crown,p0: 2 questions among 5 → the card says «미답 질문 2» and JUD gets ONE
//      re-notice (kind question) · a second fold re-counts the re-notice but never re-sends it
// Expected values are literals or come from how the world was built (not from product code).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { applyBlockAnswer, blockFacts, decideBlockAnswer, type ApplyDeps, type OpenBlock } from '../../../kit/mail-route/block-answer.js';
import { boardCanonLine, inferBlockAbout, runnerStatus, workWhoLines, type RunnerEvidence } from '../../../kit/mail-route/runner-status.js';
import { readStewardMailPolicy, stewardRoute, type StewardMailPolicy } from '../../../kit/mail-route/steward-mail.js';
import { cosDoorVerdict, readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { blockClimbCards, syncBlockClock, type BlockClockPost, type OpenBlockIn } from '../../../fed-state/block-clock.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { runSeatQueueReset, parseKeepClasses } from '../../../msg/seat-queue-reset.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const AT = Date.parse('2026-11-30T00:30:00.000Z');
const V = '9.9.1';
const MIN = 60_000;
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const ago = (min: number, from = AT): string => new Date(from - min * MIN).toISOString();

interface Mail { key: string; to: string; from?: string; kind: string; body: string }

function runnerScene(seed: number, policy: StewardMailPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  const pull = loadPullPolicy();
  const hand = `HAND-${20 + (seed % 5)}`;
  const empty: RunnerEvidence = { prs: [], landed: [], receipts: [], runs: [], writer: null };
  // 10 evidence shapes (literal): landed ⊕ GREEN receipt · stale draft · finished run · nothing.
  const shapes: Array<[string, RunnerEvidence, string]> = [];
  for (let i = 0; i < 10; i += 1) {
    const pr = 40_900 + seed * 10 + i;
    const k = i % 4;
    if (k === 0) shapes.push([`R-LANDED-${i}`, { ...empty, landed: [{ pr, at: ago(300), head: 'a8f9e1fa55c8aaaa' }], receipts: [{ pr, head: '1e7401a57bd9bbbb', host: 'lane-b', dir: `/hq/PREGATE-GREEN/${pr}-1e7401a57bd9-lane-b`, status: 'LIGHT_PASS_NOT_FULL_GATE', atMs: AT - 400 * MIN }] }, `${pr}-1e7401a57bd9-lane-b`]);
    else if (k === 1) shapes.push([`R-DRAFT-${i}`, { ...empty, prs: [{ number: pr, branch: 'tc-cx7/split-to-green', updatedAt: ago(45 * 60), draft: true }] }, 'tc-cx7/split-to-green']);
    else if (k === 2) shapes.push([`R-RUN-${i}`, { ...empty, runs: [{ runId: `run-${seed}-${i}`, lastAt: ago(600), terminal: 'failed', path: `/state/run-ledger/run-${seed}-${i}.jsonl` }] }, `run-${seed}-${i}`]);
    else shapes.push([`R-NONE-${i}`, empty, '기존 수행선 없음 — 새로 실행 허용(재발사 아님)']);
  }
  const cells = [...shapes.map(([id]) => ({ id, status: 'yellow', owner: 'OP' })), { id: 'R-LIVE', status: 'yellow', owner: 'OP', writer: { seat: 'HAND-30', at: ago(5) } }, { id: 'R-PLAIN', status: 'yellow', owner: 'OP' }];
  const mails: Mail[] = [];
  const deps: ApplyDeps = {
    now: new Date(AT), voice: 'COS', answer: () => true, resume: () => true,
    post: (key, m) => { if (mails.some((x) => x.key === key)) return 1; mails.push({ key, to: m.to, ...(m.from ? { from: m.from } : {}), kind: m.kind, body: m.body }); return mails.length; },
  };
  const o = { leaseMin: pull.writerLeaseMin, prHoldMin: pull.doorPrHoldMin };
  const b = (cell: string, extra: Partial<OpenBlock> = {}): OpenBlock => ({ version: V, cell, by: hand, on: 'TC', at: ago(10), reason: 'existing runner?', kind: 'question', about: 'runner', ...extra });
  let answered = 0;
  for (const [cell, ev, want] of shapes) {
    const x = b(cell);
    const d = decideBlockAnswer(x, blockFacts({ block: x, cells, prs: [], nowMs: AT, pull, lookup: runnerStatus(ev, AT, o) }), policy.blockAnswer);
    if (d.verdict !== 'answer' || d.pattern !== 'E' || d.action !== 'proceed' || d.voice !== 'RUN-DOCTOR') return fail('runner-pattern', `seed ${seed} ${cell}: ${JSON.stringify(d)}`);
    if (!d.text.includes(want)) return fail('runner-evidence', `seed ${seed} ${cell}: «${want}» not in ${d.text}`);
    if (applyBlockAnswer(x, d, deps).written) answered += 1;
  }
  // QA retro 11-30 09: the same question WITHOUT --about (77% of blocks) — 10 more blocks whose cell has a stale writer of
  // another seat (5) or an old open PR naming it (5): the door infers the topic from structure → the same E answer.
  const infer = policy.blockAnswer.inferAbout;
  for (let i = 0; i < 10; i += 1) {
    const cell = `Q-BARE-${i}`;
    const writer = i < 5 ? { seat: 'HAND-06', at: ago(14 * 60) } : null;
    const pr = i < 5 ? null : { number: 40_000 + seed * 10 + i, branch: `hand-0${i}/q-bare`, updatedAt: ago(30 * 60), draft: true };
    const about = inferBlockAbout({ kind: 'question', about: '', otherWriter: writer !== null, cellPr: pr !== null }, infer);
    if (about !== 'runner') return fail('infer-about', `seed ${seed} ${cell}: «${about}»`);
    const x = b(cell, { about });
    const ev: RunnerEvidence = { ...empty, writer, prs: pr ? [pr] : [] };
    const d = decideBlockAnswer(x, blockFacts({ block: x, cells: [...cells, { id: cell, status: 'yellow', owner: 'OP', ...(writer ? { writer } : {}) }], prs: [], nowMs: AT, pull, lookup: runnerStatus(ev, AT, o) }), policy.blockAnswer);
    if (d.verdict !== 'answer' || d.pattern !== 'E' || d.action !== 'proceed' || !d.text.includes('단일 승계자 = 너')) return fail('infer-answer', `seed ${seed} ${cell}: ${JSON.stringify(d)}`);
    if (applyBlockAnswer(x, d, deps).written) answered += 1;
  }
  const bare = inferBlockAbout({ kind: 'question', about: '', otherWriter: false, cellPr: false }, infer);
  const receiptKind = inferBlockAbout({ kind: 'receipt', about: '', otherWriter: true, cellPr: true }, infer);
  if (bare !== 'other' || receiptKind !== '') return fail('infer-control', `seed ${seed}: «${bare}» «${receiptKind}»`);
  if (answered !== 20) return fail('runner-answered', `seed ${seed}: ${answered}`);
  const docMails = mails.filter((m) => m.from === 'RUN-DOCTOR' && m.to === hand && m.body.startsWith('[RUN-DOCTOR · 자동 답 E'));
  if (docMails.length !== 20) return fail('runner-mails', `seed ${seed}: ${docMails.length} · ${mails[0]?.body.slice(0, 60)}`);
  // the hand's own door shows the same verdict: `eln work who` lines over the same evidence
  const who = workWhoLines('Q-BARE-0', V, { ...empty, writer: { seat: 'HAND-06', at: ago(14 * 60) } }, runnerStatus({ ...empty, writer: { seat: 'HAND-06', at: ago(14 * 60) } }, AT, o), AT, policy.blockAnswer.successor);
  if (who[0] !== `Q-BARE-0 (${V}) — 수행선 끝남(stale)` || who[1] !== '  writer: HAND-06(14시간 전)' || !who.at(-1)!.startsWith('  → 단일 승계자 = 너')) return fail('work-who', `seed ${seed}: ${JSON.stringify(who)}`);
  const live = b('R-LIVE');
  const dl = decideBlockAnswer(live, blockFacts({ block: live, cells, prs: [], nowMs: AT, pull, lookup: runnerStatus({ ...empty, writer: { seat: 'HAND-30', at: ago(5) } }, AT, o) }), policy.blockAnswer);
  if (dl.verdict !== 'answer' || dl.pattern !== 'E' || dl.action !== 'release' || !dl.text.includes('writer HAND-30')) return fail('runner-live', `seed ${seed}: ${JSON.stringify(dl)}`);
  const plain: OpenBlock = { version: V, cell: 'R-PLAIN', by: hand, on: 'TC', at: ago(10), reason: 'existing runner?', kind: 'question' };
  const dp = decideBlockAnswer(plain, blockFacts({ block: plain, cells, prs: [], nowMs: AT, pull }), policy.blockAnswer);
  if (dp.verdict !== 'wait') return fail('runner-control', `seed ${seed}: ${JSON.stringify(dp)}`);
  // a lookup that failed (ledgers unreadable) never claims «no runner»: the block waits for its seat and the clock
  const lost = b('R-PLAIN');
  const dn = decideBlockAnswer(lost, blockFacts({ block: lost, cells, prs: [], nowMs: AT, pull, lookup: null }), policy.blockAnswer);
  if (dn.verdict !== 'wait') return fail('runner-lookup-failed', `seed ${seed}: ${JSON.stringify(dn)}`);
  return { seed, answered, mails: docMails.length, human: 0 };
}

function boardScene(seed: number, policy: StewardMailPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  const pull = loadPullPolicy();
  const cells = [{ id: 'PIN-LIVENESS-ONE', status: 'yellow', owner: 'OP' }];
  const x: OpenBlock = { version: V, cell: 'PIN-LIVENESS-ONE', by: `HAND-${21 + seed}`, on: 'HAND-STEWARD', at: ago(13), kind: 'question', about: 'board', reason: 'board owner mismatch' };
  const line = boardCanonLine({ active: V, blockVersion: V, cellId: x.cell, cell: cells[0]! });
  const d = decideBlockAnswer(x, blockFacts({ block: x, cells, prs: [], nowMs: AT, pull, lookup: { line } }), policy.blockAnswer);
  if (d.verdict !== 'answer' || d.pattern !== 'F' || d.action !== 'proceed') return fail('board-pattern', `seed ${seed}: ${JSON.stringify(d)}`);
  for (const want of [`정본 판 = HQ ${V} · PIN-LIVENESS-ONE = yellow · owner OP · writer 없음`, '#40930']) if (!d.text.includes(want)) return fail('board-text', `seed ${seed}: «${want}» not in ${d.text}`);
  return { seed, pattern: d.pattern };
}

function climbScene(seed: number, root: string, policy: StewardMailPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  const clock = loadPullPolicy().blockClock;
  if (!clock) return fail('climb-clock', 'work-pull.yaml block.clock unreadable');
  const stateRoot = join(root, `state-${seed}`);
  mkdirSync(stateRoot, { recursive: true });
  const t0 = AT;
  const blocks: OpenBlockIn[] = [0, 1, 2].map((i) => ({ version: V, cell: `CL-${seed}-${i}`, by: 'BRD', on: 'TC', at: new Date(t0 - i * MIN).toISOString(), reason: 'runner coords', answered: false }));
  const posts: BlockClockPost[] = [];
  const sweep = (min: number) => syncBlockClock(blocks, {
    stateRoot, now: new Date(t0 + min * MIN), clock, isCoordinator: (s) => s === 'TC' || s === 'OP', coordinatorOf: () => 'OP',
    post: (key, to, body, meta) => { posts.push({ key, to, body, ...(meta ? { meta } : {}) }); return posts.length; },
    release: () => true, note: () => true,
  });
  const s1 = sweep(46);
  if (s1.opened.length !== 3 || s1.escalated.length !== 0) return fail('climb-open', `seed ${seed}: ${JSON.stringify(s1)}`);
  const s2 = sweep(67);
  if (s2.escalated.length !== 3) return fail('climb-escalate', `seed ${seed}: ${JSON.stringify(s2)}`);
  const cards = blockClimbCards(posts, new Date(t0 + 67 * MIN), { clock, batchMs: policy.caseDigest.noticeBatchMs });
  if (cards.length !== 1 || cards[0]!.to !== 'OP') return fail('climb-card', `seed ${seed}: ${JSON.stringify(cards.map((c) => c.to))}`);
  const head = '[block 무응답 상향 · 65분] 주인 TC 가 65분+ 무응답 블록 3건(최고 69분)';
  if (!cards[0]!.body.startsWith(head)) return fail('climb-head', `seed ${seed}: ${cards[0]!.body.slice(0, 80)}`);
  const r = stewardRoute({ id: 1, from: 'BLOCK-CLOCK', to: 'OP', kind: 'decision', intent: 'decision', refs: ['case:block-unanswered'], body: cards[0]!.body }, policy);
  if (r?.route !== 'turn' || r.reason !== 'decision') return fail('climb-route', `seed ${seed}: ${JSON.stringify(r)}`);
  const door = readCosDoorPolicy();
  if (!door) return fail('climb-door', 'cos-door.yaml unreadable');
  const v = cosDoorVerdict(door, { from: 'BLOCK-CLOCK', to: 'OP', refs: ['case:block-unanswered'] }, { verdict: 'wake-now', reason: r.reason }, MIN);
  if (v.action !== 'steward' || v.tier !== 'important') return fail('climb-tier', `seed ${seed}: ${JSON.stringify(v)}`);
  return { seed, cards: cards.length };
}

function foldScene(seed: number, root: string): SimWorldScenarioOutcome | Record<string, unknown> {
  const store = new MsgStore(join(root, `msg-${seed}.db`));
  try {
    const instanceRoot = join(root, `inst-${seed}`);
    for (let i = 0; i < 3; i += 1) store.post({ from: `HAND-${i}`, to: 'JUD', kind: 'status', intent: 'info', body: `status ${seed}-${i}` });
    const q1 = store.post({ from: 'BRD', to: 'JUD', kind: 'request', intent: 'request', body: `E4 raw output for #40934? (${seed})` }).id;
    const q2 = store.post({ from: 'HAND-8', to: 'JUD', kind: 'question', intent: 'decision', body: `sign? (${seed})` }).id;
    const keep = parseKeepClasses('crown,p0');
    const r1 = runSeatQueueReset(store, { seat: 'JUD', keep, by: 'COS', now: new Date(AT), apply: true, instanceRoot });
    if (r1.folded !== 5 || !r1.receipt) return fail('fold-count', `seed ${seed}: ${r1.folded}`);
    if (JSON.stringify(r1.receipt.openQuestionIds) !== JSON.stringify([q1, q2]) || !r1.receipt.requeueId) return fail('fold-receipt', `seed ${seed}: ${JSON.stringify(r1.receipt)}`);
    const unread = store.list('JUD');
    const card = unread.find((m) => m.id === r1.receipt!.cardId);
    if (!card?.body.includes('미답 질문 2')) return fail('fold-card', `seed ${seed}: ${card?.body.slice(0, 120)}`);
    const re = unread.filter((m) => (m.refs ?? []).includes('msg-clear:requeue'));
    if (re.length !== 1 || re[0]!.kind !== 'question' || !re[0]!.body.startsWith('[미답 질문 2 · 접힘에서 다시]')) return fail('fold-requeue', `seed ${seed}: ${JSON.stringify(re.map((m) => m.body.slice(0, 40)))}`);
    // a second saturated fold: the re-notice is counted on the new card but not re-sent
    const r2 = runSeatQueueReset(store, { seat: 'JUD', keep, by: 'COS', now: new Date(AT + 20 * MIN), apply: true, instanceRoot });
    if (r2.receipt?.requeueId !== undefined) return fail('fold-no-resend', `seed ${seed}: ${JSON.stringify(r2.receipt)}`);
    const card2 = store.list('JUD').find((m) => m.id === r2.receipt?.cardId);
    if (!card2?.body.includes('미답 질문 1')) return fail('fold-card2', `seed ${seed}: ${card2?.body.slice(0, 120)}`);
    return { seed, requeue: re.length };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-BLOCK-RUNNER-STATUS',
  title: 'runner-status (E) and board (F) blocks are answered from the ledgers for any awaited seat (RUN-DOCTOR · live → pool · none/stale → run it · lookup failed → waits) · unanswered blocks climb to OP as ONE decision card (COS tier ②) · a folded question re-notices once',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const policy = readStewardMailPolicy();
    const rows: Array<Record<string, unknown>> = [];
    for (let seed = ctx.seed; seed < ctx.seed + 5; seed += 1) {
      const root = join(ctx.universeRoot, `seed-${seed}`);
      mkdirSync(root, { recursive: true });
      const out: Record<string, unknown> = { seed };
      for (const [name, scene] of [['runner', () => runnerScene(seed, policy)], ['board', () => boardScene(seed, policy)], ['climb', () => climbScene(seed, root, policy)], ['fold', () => foldScene(seed, root)]] as const) {
        const r = scene();
        if ('ok' in r && r.ok === false) return r as SimWorldScenarioOutcome;
        out[name] = r;
      }
      rows.push(out);
    }
    ctx.recorder.event('block-runner-status', { engine: ctx.engine, rows });
    return { ok: true };
  },
}];
