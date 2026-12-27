// SIM-WORLD supervisors · BLOCK-AUTO-ANSWER (대표 11-29 20:3x «그것을 왜 eln OP 스스로 못 하나» · 20:5x «우편 집사 위에 얹어라»).
// 11-29 19:4x: 54 blocks waited on OP; Claude OP answered 65 by script in four patterns; 225 BLOCK-CLOCK notices in 2 h each
// framed «unknown-sender»; OP's mail 209/h → 144 turns/h. Per seed (ctx.seed … ctx.seed+4) in a fresh universe, with the
// SHIPPED tables (src/kit/mail-route/steward-mail.yaml · graphs/policies/work-pull.yaml) and the REAL code paths:
//   T1 table — blocks on OP: A (the hand holds another yellow cell) → release · the cell's block closes (resume row), no
//      re-offer · A (the cell is the hand's own open PR) → proceed · B (kind receipt) → proceed: the door re-offers the cell to
//      the hand first · C live writer → release · C stale writer → proceed · D (--about launch-path) → proceed · crown
//      (--about money) → no answer row, ONE decision mail to OP that the steward wakes on · no rule → waits (no row, no mail)
//      · a receipt block on TC is answered too · the hand's answer mail per answered block, once (idempotent key)
//   T2 answer row — OP answers by changing the cell (cell-touch) → the block view persists a row · the hand changes the
//      cell again → the block is STILL answered (the 11-29 20:2x loss) · control: a block nobody answered stays blocked
//   T3 trust — every shipped system sender (BLOCK-CLOCK · JUDGE-BUTLER · DSP ⊕ its old address · LAND-GRAPH · ORCHESTRATOR · GUARDIAN ·
//      FED-SNAPSHOT · STEWARD-MAIL) derived from the declarations → trusted «system-sender» · an undeclared address →
//      «unknown-sender» · a person posting as BLOCK-CLOCK (origin human) → «external-origin» · not via the ledger → untrusted
//   T4 digest — 12 clock notices + 2 climbs to OP in one sweep → ONE mail (literal head) · the same window again → the same
//      key (idempotent) · the next window → a new key · the steward routes the digest as digest · URGENT FIRST: a P0 alert on
//      the case, a decision / P0-priority mail / ✋ / crown about an answered cell wake · that cell's plain news is a record
//   T5 flood — 209 mails to OP in one hour in the 11-29 mix → the live steward opens ≤ 20 turns (wake-now ⊕ one per 10-min
//      digest window) while crown / question / ✋ still wake · the old router would have opened > 100
// Expected values are literals or come from how the world was built (not from product code).
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPullPolicy, type PullPolicy } from '../../../kit/work-pull/index.js';
import { liveBlockView } from '../../../kit/work-pull/block-view.js';
import { appendBlockAnswer, blockAnswersPath, readBlockAnswers } from '../../../kit/work-pull/block-answers.js';
import { applyBlockAnswer, blockFacts, decideBlockAnswer, type ApplyDeps, type OpenBlock } from '../../../kit/mail-route/block-answer.js';
import { readStewardMailPolicy, stewardRoute, type StewardMailPolicy } from '../../../kit/mail-route/steward-mail.js';
import { deriveSystemSenders } from '../../../kit/mail-route/system-senders.js';
import { decideSeatMailTrust } from '../../../msg/seat-mail-trust.js';
import { seatMailRoute } from '../../../tui/seat-mail-turn-policy.js';
import { blockClockDigests, type BlockClockPost } from '../../../fed-state/block-clock.js';
import { cellBlocksPath, type CellBlockRow } from '../../../steward/space/cell-block.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const AT = Date.parse('2026-11-29T20:40:00.000Z');
const V = '9.9.9';
const MIN = 60_000;
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const ago = (min: number, from = AT): string => new Date(from - min * MIN).toISOString();

interface Mail { key: string; to: string; kind: string; body: string; refs: string[] }

function tableScene(seed: number, root: string, policy: StewardMailPolicy, pull: PullPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  const hand = (n: number) => `HAND-${(seed % 7) + n}`;
  mkdirSync(join(root, 'steward'), { recursive: true });
  const cells = [
    { id: 'A-OTHER', status: 'yellow', owner: 'OP' }, { id: 'A-WIP', status: 'yellow', owner: hand(1) },
    { id: 'A-OWN', status: 'yellow', owner: 'OP' }, { id: 'B-REC', status: 'yellow', owner: 'OP' },
    { id: 'C-LIVE', status: 'yellow', owner: 'OP', writer: { seat: 'HAND-W', at: ago(10) } },
    { id: 'C-STALE', status: 'yellow', owner: 'OP', writer: { seat: 'HAND-W', at: ago(300) } },
    { id: 'D-LAUNCH', status: 'yellow', owner: 'OP' }, { id: 'K-MONEY', status: 'yellow', owner: 'OP' },
    { id: 'Q-NONE', status: 'yellow', owner: 'OP' }, { id: 'T-TC', status: 'yellow', owner: 'TC' },
    { id: 'J-JUD', status: 'yellow', owner: 'JUD' },
  ];
  const prs = [{ number: 91, title: 'feat: own pr', branch: `${hand(2)}/a-own`, body: '칸: A-OWN', updatedAt: ago(5), author: hand(2) }];
  const b = (cell: string, by: string, extra: Partial<OpenBlock> = {}): OpenBlock => ({ version: V, cell, by, on: 'OP', at: ago(3), reason: 'waits', ...extra });
  const blocks: Array<[OpenBlock, string]> = [
    [b('A-OTHER', hand(1)), 'A:release'], [b('A-OWN', hand(2)), 'A:proceed'], [b('B-REC', hand(3), { kind: 'receipt' }), 'B:proceed'],
    [b('C-LIVE', hand(4)), 'C:release'], [b('C-STALE', hand(4)), 'C:proceed'], [b('D-LAUNCH', hand(5), { about: 'launch-path' }), 'D:proceed'],
    [b('K-MONEY', hand(6), { about: 'money' }), 'crown'], [b('Q-NONE', hand(6)), 'wait'],
    [b('T-TC', hand(6), { on: 'TC', kind: 'receipt' }), 'B:proceed'], [b('J-JUD', hand(6), { on: 'JUD', kind: 'receipt' }), 'wait'],
  ];
  writeFileSync(cellBlocksPath(root), blocks.map(([x]) => JSON.stringify({ op: 'block', ...x } satisfies CellBlockRow)).join('\n') + '\n');
  const mails: Mail[] = [];
  const deps: ApplyDeps = {
    now: new Date(AT), voice: 'COS',
    answer: (x, r) => appendBlockAnswer(blockAnswersPath(root), { op: 'answer', at: new Date(AT).toISOString(), version: x.version, cell: x.cell, blockAt: x.at, on: x.on, by: 'COS', pattern: r.pattern, action: r.action, auto: true, source: 'steward:mail', text: r.text }).written || true,
    resume: (x, reason) => { appendFileSync(cellBlocksPath(root), `${JSON.stringify({ op: 'resume', at: new Date(AT).toISOString(), version: x.version, cell: x.cell, by: 'COS', on: x.on, reason })}\n`); return true; },
    post: (key, m) => { if (mails.some((y) => y.key === key)) return 1; mails.push({ key, to: m.to, kind: m.kind, body: m.body, refs: m.refs }); return mails.length; },
  };
  for (const [x, want] of blocks) {
    const facts = blockFacts({ block: x, cells, prs, nowMs: AT, pull });
    const d = decideBlockAnswer(x, facts, policy.blockAnswer);
    const got = d.verdict === 'answer' ? `${d.pattern}:${d.action}` : d.verdict;
    if (got !== want) return fail('table-pattern', `seed ${seed} ${x.cell}: ${got} ≠ ${want} · facts ${JSON.stringify(facts)}`);
    applyBlockAnswer(x, d, deps);
    applyBlockAnswer(x, d, deps); // a second tick: idempotent
  }
  const rows = readBlockAnswers(blockAnswersPath(root));
  const rowCells = rows.map((r) => r.cell).sort().join(',');
  if (rowCells !== 'A-OTHER,A-OWN,B-REC,C-LIVE,C-STALE,D-LAUNCH,T-TC') return fail('table-rows', `seed ${seed}: ${rowCells}`);
  const handMails = mails.filter((m) => m.key.endsWith(':answer'));
  if (handMails.length !== 7 || handMails.some((m) => !m.body.startsWith('[COS · 자동 답 '))) return fail('table-hand-mail', `seed ${seed}: ${handMails.length}`);
  const crown = mails.filter((m) => m.key.endsWith(':crown'));
  if (crown.length !== 1 || crown[0]!.to !== 'OP' || crown[0]!.kind !== 'decision') return fail('table-crown-mail', `seed ${seed}: ${JSON.stringify(crown)}`);
  const crownRoute = stewardRoute({ id: 1, from: 'COS', to: 'OP', kind: crown[0]!.kind, intent: 'decision', refs: crown[0]!.refs, body: crown[0]!.body }, policy);
  if (crownRoute?.route !== 'turn') return fail('table-crown-wake', `seed ${seed}: ${JSON.stringify(crownRoute)}`);
  // The door after the answers: proceed → the hand gets it back first · release → no block (pool) · no rule → still blocked.
  const view = liveBlockView(V, { parentOf: () => 'OP' }, pull.blockResolve, root, pull.blockClock);
  const st = (cell: string, seat: string) => view.stateOf({ id: cell, updatedAt: ago(400) }, seat, AT);
  if (st('B-REC', hand(3)) !== 'reoffer' || st('D-LAUNCH', hand(5)) !== 'reoffer' || st('C-STALE', hand(4)) !== 'reoffer') return fail('table-door-proceed', `seed ${seed}: ${st('B-REC', hand(3))} ${st('D-LAUNCH', hand(5))} ${st('C-STALE', hand(4))}`);
  if (st('A-OTHER', hand(1)) !== undefined || st('C-LIVE', hand(4)) !== undefined) return fail('table-door-release', `seed ${seed}: ${st('A-OTHER', hand(1))} ${st('C-LIVE', hand(4))}`);
  if (st('Q-NONE', 'HAND-X') !== 'blocked' || st('K-MONEY', 'HAND-X') !== 'blocked') return fail('table-door-wait', `seed ${seed}: ${st('Q-NONE', 'HAND-X')} ${st('K-MONEY', 'HAND-X')}`);
  return { seed, rows: rows.length, mails: mails.length };
}

function persistScene(seed: number, root: string, pull: PullPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  mkdirSync(join(root, 'steward'), { recursive: true });
  const blockAt = ago(20 + (seed % 5));
  writeFileSync(cellBlocksPath(root), [
    JSON.stringify({ op: 'block', at: blockAt, version: V, cell: 'TOUCH', by: 'HAND-1', on: 'OP', reason: 'waits for OP', kind: 'decision' }),
    JSON.stringify({ op: 'block', at: blockAt, version: V, cell: 'NOBODY', by: 'HAND-2', on: 'OP', reason: 'waits for OP', kind: 'decision' }),
  ].join('\n') + '\n');
  const view = () => liveBlockView(V, { parentOf: () => 'OP' }, pull.blockResolve, root, pull.blockClock);
  // OP answers by changing the cell.
  const touched = view().answeredAt({ id: 'TOUCH', updatedAt: ago(10), updatedBy: 'OP' });
  if (touched === undefined) return fail('persist-touch', `seed ${seed}: OP's cell-touch not read as an answer`);
  if (readBlockAnswers(blockAnswersPath(root)).filter((r) => r.cell === 'TOUCH' && r.source === 'cell-touch').length !== 1) return fail('persist-row', `seed ${seed}: no cell-touch row`);
  // The hand changes the cell after OP — the old rule lost the answer here.
  const after = view().answeredAt({ id: 'TOUCH', updatedAt: ago(2), updatedBy: 'HAND-1' });
  if (after === undefined) return fail('persist-lost', `seed ${seed}: the answer vanished after the hand changed the cell`);
  if (view().stateOf({ id: 'TOUCH', updatedAt: ago(2), updatedBy: 'HAND-1' }, 'HAND-1', AT) !== 'reoffer') return fail('persist-door', `seed ${seed}`);
  const none = view().stateOf({ id: 'NOBODY', updatedAt: ago(2), updatedBy: 'HAND-2' }, 'HAND-9', AT);
  if (none !== 'blocked') return fail('persist-control', `seed ${seed}: unanswered block reads ${none}`);
  return { seed, touched: true };
}

function trustScene(seed: number, policy: StewardMailPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  const sys = deriveSystemSenders(policy.systemSenders);
  const seats = new Set(['OP', 'TC', 'JUD']);
  // COS = the chief of staff · STEWARD-MAIL = its old address (identity.voices) · HAND-STEWARD = DSP's old address — no agent.yaml
  // names it any more: its old rows stay system mail through the mail-door alias table (kit/mail-door addresses.yaml · DSP-RENAME)
  for (const s of ['BLOCK-CLOCK', 'JUDGE-BUTLER', 'DSP', 'HAND-STEWARD', 'LAND-GRAPH', 'ORCHESTRATOR', 'GUARDIAN', 'FED-SNAPSHOT', 'COS', 'STEWARD-MAIL']) {
    const t = decideSeatMailTrust({ from: s, viaLedger: true }, seats, sys);
    if (!t.trusted || t.reason !== 'system-sender') return fail('trust-system', `seed ${seed} ${s}: ${JSON.stringify(t)}`);
  }
  const unknown = decideSeatMailTrust({ from: `NOBODY-${seed}`, viaLedger: true }, seats, sys);
  if (unknown.trusted || unknown.reason !== 'unknown-sender') return fail('trust-unknown', `seed ${seed}: ${JSON.stringify(unknown)}`);
  const person = decideSeatMailTrust({ from: 'BLOCK-CLOCK', originKind: 'human', viaLedger: true }, seats, sys);
  if (person.trusted || person.reason !== 'external-origin') return fail('trust-person', `seed ${seed}: ${JSON.stringify(person)}`);
  const wire = decideSeatMailTrust({ from: 'GUARDIAN' }, seats, sys);
  if (wire.trusted) return fail('trust-wire', `seed ${seed}: ${JSON.stringify(wire)}`);
  return { seed, systemSenders: sys.size };
}

function digestScene(seed: number, policy: StewardMailPolicy, pull: PullPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  const clock = pull.blockClock!;
  const blocks = Array.from({ length: 14 }, (_, i) => ({ version: V, cell: `DG-${i}`, by: `HAND-${(i + seed) % 4}`, on: 'OP', at: ago(46 + i), answered: false, kind: i % 2 ? 'receipt' : 'decision' }));
  const posts: BlockClockPost[] = [
    ...blocks.slice(0, 12).map((x) => ({ key: `block-unanswered:block:${V}:${x.cell}:${x.at}:notice`, to: 'OP', body: 'n' })),
    ...blocks.slice(12).map((x) => ({ key: `block-unanswered:block:${V}:${x.cell}:${x.at}:escalated`, to: 'OP', body: 'e' })),
  ];
  const o = { clock, batchMs: policy.caseDigest.noticeBatchMs, owner: () => 'OP' };
  const d1 = blockClockDigests(posts, blocks, new Date(AT), o);
  if (d1.length !== 1 || d1[0]!.to !== 'OP') return fail('digest-one', `seed ${seed}: ${d1.length}`);
  const head = '[block 묶음 · 15분] OP 앞 열린 block 14 · 45분+ 14 · 새 알림 12 · 상향 2';
  if (!d1[0]!.body.startsWith(head)) return fail('digest-head', `seed ${seed}: ${d1[0]!.body.slice(0, 90)}`);
  const d2 = blockClockDigests(posts, blocks, new Date(AT + 5 * MIN), o);
  const d3 = blockClockDigests(posts, blocks, new Date(AT + 16 * MIN), o);
  const sameWindow = Math.floor(AT / (15 * MIN)) === Math.floor((AT + 5 * MIN) / (15 * MIN));
  if (sameWindow ? d2[0]!.key !== d1[0]!.key : false) return fail('digest-window', `seed ${seed}`);
  if (d3[0]!.key === d1[0]!.key) return fail('digest-next-window', `seed ${seed}`);
  const r1 = stewardRoute({ id: 1, from: 'BLOCK-CLOCK', to: 'OP', kind: 'notice', intent: 'info', refs: ['case:block-unanswered'], body: d1[0]!.body }, policy);
  if (r1?.route !== 'passive' || r1.reason !== 'case-notice') return fail('digest-route', `seed ${seed}: ${JSON.stringify(r1)}`);
  // Urgent first (Terra #40879 ④⑤): a P0 alert on the case · a decision / a P0-priority mail / a ✋ about an ANSWERED cell wake;
  // the same cell's plain news stays a record.
  const p0 = stewardRoute({ id: 2, from: 'BLOCK-CLOCK', to: 'OP', kind: 'alert', intent: 'alert', refs: ['case:block-unanswered'], body: 'p0' }, policy);
  const dec = stewardRoute({ id: 3, from: 'TC', to: 'OP', kind: 'decision', intent: 'decision', refs: ['cell:DG-0'], body: 'decide' }, policy, true);
  const pri = stewardRoute({ id: 4, from: 'ORCHESTRATOR', to: 'OP', kind: 'steward-exception', intent: 'request', priority: 1, refs: ['cell:DG-0', 'blocked-on:OP'], body: 'p0' }, policy, true);
  const hand = stewardRoute({ id: 5, from: 'HAND-1', to: 'OP', kind: 'request', refs: ['cell:DG-0', 'block:B', 'reason:HUMAN_DECISION'], body: 'hand' }, policy, true);
  const crown = stewardRoute({ id: 6, from: 'CLAUDE-OP', to: 'OP', kind: 'request', crownDirective: 'CD-9', refs: ['cell:DG-0', 'case:block-unanswered'], body: 'crown' }, policy, true);
  const rec = stewardRoute({ id: 7, from: 'ORCHESTRATOR', to: 'OP', kind: 'steward-exception', intent: 'request', refs: ['cell:DG-0', 'blocked-on:OP'], body: 'news' }, policy, true);
  if (p0?.route !== 'turn' || dec?.route !== 'turn' || pri?.route !== 'turn' || hand?.route !== 'turn' || crown?.route !== 'turn')
    return fail('digest-urgent-first', `seed ${seed}: ${JSON.stringify([p0, dec, pri, hand, crown])}`);
  if (rec?.route !== 'passive' || rec.reason !== 'auto-answered') return fail('digest-answered-record', `seed ${seed}: ${JSON.stringify(rec)}`);
  return { seed, key: d1[0]!.key };
}

export function floodScene(seed: number, policy: StewardMailPolicy): SimWorldScenarioOutcome | Record<string, unknown> {
  // 11-29 20:5x OP hour: 209 mails. Mix (literal): 117 BLOCK-CLOCK case notices (the shape the clock sends now) · 30 LAND-GRAPH reports · 25 replies to OP's
  // mail · 15 JUDGE-BUTLER info · 10 ORCHESTRATOR block exceptions whose block is answered · 6 acks · 2 crown · 2 questions · 2 ✋.
  // `was` = the shape the 11-29 hour actually carried (the block clock sent kind alert per case) — the old router baseline.
  type M = { from: string; kind: string; intent?: string; refs?: string[]; replyTo?: number; replyToOwn?: boolean; crown?: string; answered?: boolean; was?: { kind: string; intent: string } };
  const mix: Array<[number, M]> = [
    [117, { from: 'BLOCK-CLOCK', kind: 'notice', intent: 'info', refs: ['case:block-unanswered'], was: { kind: 'alert', intent: 'alert' } }],
    [30, { from: 'LAND-GRAPH', kind: 'report' }],
    [25, { from: 'HAND-3', kind: 'reply', replyTo: 7, replyToOwn: true }],
    [15, { from: 'JUDGE-BUTLER', kind: 'info' }],
    [10, { from: 'ORCHESTRATOR', kind: 'steward-exception', intent: 'request', refs: ['cell:X-1', 'blocked-on:OP'], answered: true }],
    [6, { from: 'TC', kind: 'ack' }],
    [2, { from: 'CLAUDE-OP', kind: 'request', crown: 'CD-1' }],
    [2, { from: 'TC', kind: 'question' }],
    [2, { from: 'HAND-5', kind: 'request', refs: ['block:B-1', 'reason:HUMAN_DECISION'] }],
  ];
  const mails: Array<M & { id: number; at: number }> = [];
  let id = 1000 + seed;
  for (const [n, m] of mix) for (let i = 0; i < n; i++) mails.push({ ...m, id: id++, at: 0 });
  // spread over the hour (seeded order)
  let a = seed >>> 0; const r = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
  for (const m of mails) m.at = AT - Math.floor(r() * 60 * MIN);
  let wake = 0; let old = 0;
  const windows = new Set<number>();
  const mustWake = new Set<number>();
  for (const m of mails) {
    const route = stewardRoute({ id: m.id, from: m.from, to: 'OP', kind: m.kind, intent: m.intent ?? null, refs: m.refs ?? [], replyTo: m.replyTo ?? null,
      replyToOwn: m.replyToOwn ?? null, crownDirective: m.crown ?? null, body: 'x', createdAt: new Date(m.at).toISOString() }, policy, m.answered === true);
    if (!route) return fail('flood-not-live', `seed ${seed}: the steward does not serve OP`);
    if (route.route === 'turn') wake += 1; else windows.add(Math.floor(m.at / policy.digestMs));
    if ((m.crown || m.kind === 'question' || (m.refs ?? []).some((x) => x.startsWith('block:'))) && route.route !== 'turn') mustWake.add(m.id);
    const was = seatMailRoute({ kind: m.was?.kind ?? m.kind, intent: m.was?.intent ?? m.intent ?? null, refs: m.refs ?? [], replyTo: m.replyTo ?? null, replyToOwn: m.replyToOwn ?? null,
      crownDirective: m.crown ?? null, senderAbove: false, fromSeat: m.from, cellDelegated: false, body: 'x' });
    if (was.route === 'turn') old += 1;
  }
  const turns = wake + windows.size;
  if (mails.length !== 209) return fail('flood-size', `${mails.length}`);
  if (mustWake.size) return fail('flood-silenced', `seed ${seed}: ${mustWake.size} crown/question/✋ mails did not wake`);
  // An unknown limit must not make a failed comparison look like a passing flood.
  if (!Number.isFinite(policy.kpi.wakesPerHourMax)) return fail('flood-invalid-kpi', `invalid max wakes ${policy.kpi.wakesPerHourMax}`);
  // KPI is total OP turns/h (wake-now ⊕ one per digest window) from steward-mail.yaml; no fixed 20-turn ceiling.
  if (turns > policy.kpi.wakesPerHourMax) return fail('flood-wakes', `seed ${seed}: ${turns} OP turns/h (wake ${wake} ⊕ digest ${windows.size}, max wakes ${policy.kpi.wakesPerHourMax})`);
  if (old <= 100) return fail('flood-baseline', `seed ${seed}: the old router opened ${old} (world no longer shows the flood)`);
  return { seed, turns, wakeNow: wake, digestWindows: windows.size, oldRouterTurns: old };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = readStewardMailPolicy({ override: join(ctx.universeRoot, 'no-override.yaml') });
  if (!policy.recipients.has('OP') || !policy.blockAnswer.answerFor.has('OP'))
    return fail('policy-changed', `steward-mail.yaml recipients ${[...policy.recipients].join(',')} — the scene assumes OP`);
  const pull = loadPullPolicy();
  const rows: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const seed = (ctx.seed + k) >>> 0;
    const base = join(ctx.universeRoot, `s${seed}`);
    const scenes = [tableScene(seed, join(base, 'table'), policy, pull), persistScene(seed, join(base, 'persist'), pull), trustScene(seed, policy), digestScene(seed, policy, pull), floodScene(seed, policy)];
    for (const s of scenes) if ('ok' in s && s.ok === false) return s as SimWorldScenarioOutcome;
    rows.push({ seed, table: scenes[0], persist: scenes[1], trust: scenes[2], digest: scenes[3], flood: scenes[4] });
  }
  ctx.recorder.event('block-auto-answer', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-BLOCK-AUTO-ANSWER',
  title: 'the mail steward answers blocks on OP by its table (A WIP → pool · B receipt · C writer · D launch path · crown → one OP wake · no rule waits) · the answer is a ledger row that survives later cell changes · system senders trusted · clock notices one per 15 min · 209 mails/h → ≤ 20 OP turns',
  run,
}];
