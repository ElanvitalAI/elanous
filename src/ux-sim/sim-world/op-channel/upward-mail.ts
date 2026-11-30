// SIM-WORLD op-channel · OP-UPWARD-MAIL (UPWARD-MAIL-SUBCOORD-FIRST · CEO 11-30 08:3x «서브 조율자들이 내부 처리를 많이 하고 연방으로
// 올라오는 메시지 케이던스가 줄게»). Live 08:0x: OP received 151 mails in 30 min — hands wrote to OP directly (HAND-04 7 · HAND-13 5 ·
// HAND-05/12 4 …) and the sub-coordinators sent progress (TC 5 · BRD 3).
// UPWARD-MAIL-CLASSIFY-NOT-COUNT (CEO 08:5x «시간당 2통 같은 애매한 수치는 빼라»): sub-coordinator mail is sorted by WHAT it is.
// Each seed sends 40 hand mails ⊕ 20 sub-coordinator mails (TC · BRD · the two measured) to OP over 30 minutes, with a seeded
// 1–3 of the 60 made urgent (priority 1), through the REAL sender entrance (kit/mail-route/entrance.ts ⊕ upward-mail.yaml) into a
// REAL MsgStore with the REAL COS door (cos-door.yaml · a live steward) and the REAL bus inside the universe, then runs the store's
// 30-min digest flush. Five seeds per run, `--engine both` for both engines, literal expectations from this file's model (rule 11):
//   every non-urgent hand mail → its coordinator (TC-H-* → TC · JUD-1 → JUD · a pool hand → its cell's owner · else DSP)
//   sub-coordinator (a) decision shape (kind decision · reason:CROSS_SCOPE · decision: · release: refs) → COS, door-tier:important
//   (b) the rest (question · request · coord · report · info) → the 30-min card only · (c) status / progress → the bus
//   OP non-urgent direct inbound = 0 (only the card) · exactly ONE card, none before the window · urgent → OP at its send time
import { join } from 'node:path';
import { MsgStore, type MessageEnvelope } from '../../../msg/msg-store.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { readBus } from '../../../op-context-bus/bus.js';
import { routeAtEntrance, type EntranceEnvelope } from '../../../kit/mail-route/entrance.js';
import { postUpwardStatus, readUpwardMailPolicy } from '../../../kit/mail-route/upward-mail.js';
import { readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const pick = <T>(rnd: () => number, xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

const POOL = ['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04', 'HAND-05', 'HAND-06', 'HAND-07', 'HAND-08', 'HAND-12', 'HAND-13'];
const SPACE_HANDS: Readonly<Record<string, string>> = { 'TC-H-1': 'TC', 'TC-H-2': 'TC', 'JUD-1': 'JUD' };
const SUBS = ['TC', 'BRD'];
const HAND_KINDS = ['info', 'request', 'status', 'report', 'coord'];
const SUB_KINDS = ['status', 'progress', 'request', 'info', 'report', 'coord', 'question', 'decision'];
const DECISION_REFS = ['reason:CROSS_SCOPE', 'decision:D-1', 'release:0.4.1'];
const busKinds = new Set(['status', 'progress']); // (c) a sub-coordinator's progress / status line → bus (literal model)

interface Sent { readonly i: number; readonly from: string; readonly kind: string; readonly urgent: boolean; readonly hand: boolean; readonly want: string; readonly ref: string | null }

async function upwardSeed(root: string, seed: number, rnd: () => number): Promise<SimWorldScenarioOutcome | Record<string, unknown>> {
  const policy = readUpwardMailPolicy();
  if (!policy) return fail('upward-policy', 'graphs/policies/upward-mail.yaml missing or refused');
  const base = Date.parse('2026-11-30T08:00:00Z') + seed * 86_400_000;
  let clock = base;
  const dir = join(root, `upward-s${seed}`);
  const cos = readCosDoorPolicy();
  if (!cos) return fail('upward-cos-policy', 'graphs/policies/cos-door.yaml missing or refused');
  const store = new MsgStore(join(dir, 'msg', 'messages.db'), { now: () => new Date(clock), cosDoor: { policy: cos, stewardAgeMs: () => 0 } });
  try {
    const fed = buildFederationLadder({ spaces: [
      { coordinator: 'TC', seats: ['TC', 'TC-H-1', 'TC-H-2'] }, { coordinator: 'JUD', seats: ['JUD', 'JUD-1'] }, { coordinator: 'BRD', seats: ['BRD'] },
      { coordinator: 'OP', seats: ['OP', ...POOL] },
    ] });
    // a seeded half of the pool holds a cell; the owner is seeded among the sub-coordinators (literal model of the board)
    const cellOf = new Map<string, string>(); const ownerOf = new Map<string, string>();
    for (const h of POOL) if (rnd() < 0.5) { const cell = `CELL-${h}`; cellOf.set(h, cell); ownerOf.set(cell, `${pick(rnd, ['TC', 'UX', 'MK'])}/seed`); }
    const opts = {
      classifyHand: null, parentOf: null, isLive: () => true, upwardPolicy: policy,
      upwardLadder: { parentOf: (s: string) => fed.parentOf(s), depthOf: (s: string) => fed.depthOf(s) },
      cells: { claimedCellOf: (s: string) => cellOf.get(s) ?? null, cellOwnerOf: (c: string) => ownerOf.get(c) ?? null },
    };
    const mails: Array<{ from: string; kind: string; hand: boolean; ref: string | null }> = [
      ...Array.from({ length: 40 }, () => { const from = pick(rnd, [...POOL, ...Object.keys(SPACE_HANDS)]); return { from, kind: pick(rnd, HAND_KINDS), hand: true, ref: null }; }),
      ...Array.from({ length: 20 }, () => ({ from: pick(rnd, SUBS), kind: pick(rnd, SUB_KINDS), hand: false, ref: rnd() < 0.2 ? pick(rnd, DECISION_REFS) : null })),
    ];
    for (let k = mails.length - 1; k > 0; k -= 1) { const j = Math.floor(rnd() * (k + 1)); [mails[k], mails[j]] = [mails[j]!, mails[k]!]; }
    const urgentAt = new Set<number>(); const urgentCount = 1 + Math.floor(rnd() * 3);
    while (urgentAt.size < urgentCount) urgentAt.add(Math.floor(rnd() * mails.length));
    const sent: Sent[] = [];
    const busBefore = new Map(SUBS.map((s) => [s, readBus(dir, s).length] as const));
    for (const [i, m] of mails.entries()) {
      clock = base + i * 30_000; // 60 mails over 30 minutes
      const urgent = urgentAt.has(i);
      const env = { from: m.from, to: 'OP', kind: m.kind, body: `${urgent ? 'URGENT ' : ''}${m.from} ${m.kind} #${i}`, ...(m.kind === 'request' ? { intent: 'decision' } : {}),
        ...(urgent ? { priority: 1 } : {}), ...(m.ref ? { refs: [m.ref] } : {}) } as EntranceEnvelope;
      const moves = await routeAtEntrance(env, opts);
      const bus = moves.find((x) => x.kind === 'upward-bus');
      if (bus?.busSpace) postUpwardStatus(dir, policy, env, bus.busSpace, clock);
      else store.post(env as MessageEnvelope);
      const want = urgent ? 'OP' : m.hand ? (SPACE_HANDS[m.from] ?? (cellOf.has(m.from) ? ownerOf.get(cellOf.get(m.from)!)!.split('/')[0]! : 'DSP'))
        : m.kind === 'decision' || m.ref ? 'COS' : busKinds.has(m.kind) ? 'bus' : 'card';
      sent.push({ i, from: m.from, kind: m.kind, urgent, hand: m.hand, want, ref: m.ref });
    }
    const rows = () => store.db.query('SELECT id, sender, recipient, body, refs_json AS refs, created_at AS at FROM msg_messages ORDER BY id').all() as Array<{ id: number; sender: string; recipient: string; body: string; refs: string | null; at: string }>;
    const cardsBefore = rows().filter((r) => r.sender === 'SIGNAL-DIGEST').length;
    if (cardsBefore !== 0) return fail('upward-card-early', `seed ${seed}: ${cardsBefore} card(s) inside the 30-min window`);
    const pending = store.db.query('SELECT MIN(created_at) AS first, COUNT(*) AS n FROM msg_op_digest_pending WHERE flushed_into IS NULL').get() as { first: string | null; n: number };
    if (pending.first) clock = Date.parse(pending.first) + 30 * 60_000;
    store.flushOpDigestIfDue();
    const all = rows();
    // ① hands: no non-urgent hand row at OP · each landed at the model's coordinator
    for (const s of sent.filter((x) => x.hand && !x.urgent)) {
      const row = all.find((r) => r.body === `${s.from} ${s.kind} #${s.i}`);
      if (!row || row.recipient !== s.want || !(row.refs ?? '').includes('"upward-routed-from:OP"')) return fail('upward-hand-route', `seed ${seed} #${s.i} ${s.from}: at ${row?.recipient ?? 'none'} want ${s.want}`);
    }
    // ② sub-coordinators, by WHAT the mail is: (c) bus · (a) COS important lane · (b) the card only — none direct to OP
    for (const sub of SUBS) {
      const status = sent.filter((x) => !x.hand && !x.urgent && x.from === sub && x.want === 'bus').length;
      const busLines = readBus(dir, sub).length - (busBefore.get(sub) ?? 0);
      if (busLines !== status) return fail('upward-sub-bus', `seed ${seed} ${sub}: bus ${busLines} want ${status}`);
    }
    for (const s of sent.filter((x) => !x.hand && !x.urgent && x.want === 'COS')) {
      const row = all.find((r) => r.body === `${s.from} ${s.kind} #${s.i}`);
      if (!row || row.recipient !== 'COS' || !(row.refs ?? '').includes('"door-tier:important"') || !(row.refs ?? '').includes('"upward:decision"'))
        return fail('upward-sub-decision', `seed ${seed} #${s.i} ${s.from}/${s.kind}${s.ref ? ` ${s.ref}` : ''}: at ${row?.recipient ?? 'none'} refs ${row?.refs ?? '-'}`);
    }
    const folded = sent.filter((x) => !x.hand && !x.urgent && x.want === 'card').length;
    const subDirect = all.filter((r) => SUBS.includes(r.sender) && r.recipient === 'OP' && !r.body.startsWith('URGENT ')).length;
    if (subDirect !== 0) return fail('upward-sub-direct', `seed ${seed}: ${subDirect} sub-coordinator mail(s) straight to OP`);
    const cards = all.filter((r) => r.sender === 'SIGNAL-DIGEST' && r.recipient === 'OP');
    if (cards.length !== (folded > 0 ? 1 : 0)) return fail('upward-card', `seed ${seed}: ${cards.length} card(s) for ${folded} folded`);
    if (folded > 0 && !cards[0]!.body.includes(`서브 조율자 묶음 (${folded}):`)) return fail('upward-card-lines', `seed ${seed}: ${cards[0]!.body.split('\n').find((l) => l.includes('서브 조율자')) ?? 'no upward section'}`);
    // urgent: at OP as its own row, at its send time
    for (const s of sent.filter((x) => x.urgent)) {
      const row = all.find((r) => r.body === `URGENT ${s.from} ${s.kind} #${s.i}`);
      if (!row || row.recipient !== 'OP' || Date.parse(row.at) !== base + s.i * 30_000) return fail('upward-urgent', `seed ${seed} #${s.i}: ${row ? `${row.recipient} at ${row.at}` : 'not stored'}`);
    }
    const opDirect = all.filter((r) => r.recipient === 'OP' && !r.body.startsWith('URGENT ') && r.sender !== 'SIGNAL-DIGEST').length;
    if (opDirect !== 0) return fail('upward-op-direct', `seed ${seed}: OP non-urgent direct inbound ${opDirect} (want 0 · only the card)`);
    const decisions = sent.filter((x) => !x.hand && !x.urgent && x.want === 'COS').length;
    return { seed, hands: 40, subs: 20, urgent: urgentCount, opDirect, cards: cards.length, folded, decisions, rerouted: all.filter((r) => (r.refs ?? '').includes('upward-routed-from:OP')).length };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-UPWARD-MAIL',
  title: 'upward mail (5 seeds): 40 hand ⊕ 20 sub-coordinator mails to OP → hands go to their coordinator · sub decisions via the COS important lane · the rest in one 30-min card · status on the bus · urgent at once · OP non-urgent direct 0',
  async run(ctx) {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 5; i += 1) {
      const out = await upwardSeed(ctx.universeRoot, ctx.seed + i, ctx.random);
      if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
      rows.push(out);
    }
    ctx.recorder.event('op-channel:upward-mail', { engine: ctx.engine, seeds: [ctx.seed, ctx.seed + 4], rows });
    return { ok: true };
  },
}];
