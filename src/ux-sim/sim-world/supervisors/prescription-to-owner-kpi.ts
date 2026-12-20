// SIM-WORLD supervisors · PRESCRIPTION-TO-OWNER-KPI (0.4.12 P0 · 주인 OP · RCA seat-state/OP/COORDINATOR-ELAN-RCA-1211.md S2).
//
// Three scenes on the shipped policies (graphs/policies/pipeline-check.yaml · prescription-mail.yaml · liaison-map.yaml) and the
// shipped doors (kit/elan-resident withElanOrgans · msg/post-gate gatePost · own-inbox answerOwnInbox · mail-queue live deps):
//   S1 DSP contract breach — pipeline-check last.json supply idle_hosts 4 (≤0) → DSP's contract KPI row `contract:supply.idle_hosts`
//      breached → the brain's input carries «contract-breach: 계약 위반» (a breach turn, never «periodic: 위반 없이 추세를 본다»).
//      Old path (no stage contract port) on the same world → the periodic «위반 없이» turn (12-11 03:20Z receipt).
//   S2 OP request → deadline → «미회신» row — OP coord to DSP with no deadline is stored needsAck ⊕ intent request ⊕ a default deadline;
//      past it with no reply the real COS tick (steward-mail card ⊕ mail-queue.observe) writes one «미회신» row in OP's box (once);
//      a long deadline past the lookback is still watched; a replied ask yields none. Old gate (no policy) stores it needsAck false.
//   S3 COS multi-owner ask → owner rows — OP → COS «→ TRAIN-MANAGER·GATE-DESK·BRD: …» (#358025's shape) → one row in each owner's
//      box (from OP · fanout-by:COS · needsAck · deadline) ⊕ one COS reply to OP · the voice is not asked. Old door (none) → the voice
//      answers and the owners' boxes stay empty.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withElanOrgans, type ElanResidentSpec, type ElanContractFile } from '../../../kit/elan-resident/index.js';
import { loadPipelineCheckPolicy, PIPELINE_CHECK_POLICY } from '../../../kit/pipeline-check/index.js';
import { ownerContract, readPipelineReading } from '../../../kit/pipeline-check/owner-contract.js';
import { fanoutDoor, liveKnownAddresses, readPrescriptionMailPolicy, FANOUT_BY_REF, UNANSWERED_REF } from '../../../kit/mail-door/prescription-mail.js';
import { gatePost, type PostGateDeps } from '../../../msg/post-gate.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { answerOwnInbox } from '../../../loop-agent/own-inbox.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { loadCard } from '../../../loop-agent/card.js';
import type { AgentBody, AgentPorts, BodyCtx } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const T0 = Date.parse('2026-12-11T03:00:00.000Z');
const min = (n: number): Date => new Date(T0 + n * 60_000);

const openStore = (path: string, clock: () => Date): MsgStore =>
  new MsgStore(path, { now: clock, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
/** The gate's load probes on an empty world (nothing folds) ⊕ the given prescription policy. */
const gateDeps = (clock: () => Date, prescription: PostGateDeps['prescription']): PostGateDeps => ({
  pendingPassive: () => 0, turnsLastHour: () => 0, now: clock, log: () => {}, ...(prescription === undefined ? {} : { prescription }) });

// ── S1 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function sceneContractBreachToBrain(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `rx-s1-${ctx.seed}`);
  const policy = loadPipelineCheckPolicy(PIPELINE_CHECK_POLICY, d => d);
  const idle = 3 + (ctx.seed % 5);   // any idle host > 0 breaks the supply line (≤0)
  mkdirSync(join(stateRoot, policy.run.stateDir), { recursive: true });
  writeFileSync(join(stateRoot, policy.run.stateDir, 'last.json'), JSON.stringify({ row: { at: min(-5).toISOString() }, facts: { at: min(-5).toISOString(), measures: { conductor_queue: 7, idle_hosts: idle } } }));
  const contractOf = (now: Date) => { const r = readPipelineReading(stateRoot, policy); return ownerContract(policy, r.reading, 'DSP', now.getTime(), r.why); };

  const kpiRow = contractOf(min(0))?.rows.find(r => r.kpi.name === 'contract:supply.idle_hosts');
  if (!kpiRow || kpiRow.breached !== true || kpiRow.kpi.reading?.kind !== 'value' || kpiRow.kpi.reading.value !== idle) return fail('contract-kpi-row', JSON.stringify(kpiRow ?? null));

  // the DSP body reports its own KPI met (hand switch 0 · demand 0) — exactly the 12-11 «no breach» picture
  const inner: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: ['쉬는 손 1 · 준비 747'], elan: { demand: 0, demandLine: '수요 0', choices: [{ action: 'assign', target: 'CELL-A@HAND-1', why: 'idle hand' }] } }), plan: () => [], actions: {} };
  const spec: ElanResidentSpec = { selfCheck: { afterMin: 10 }, brain: { model: 'brain-high', perHourMax: 4, timeoutSec: 20, picksMax: 2, periodicEveryMin: 30 },
    contract: { organs: {}, silenceBusEveryMin: 60, activationGraceMin: 30, repairTo: 'RUN-DOCTOR' } } as ElanResidentSpec;
  const run = async (withStage: boolean) => {
    const prompts: string[] = []; const receipts: Array<{ causes?: string[]; periodic?: boolean }> = []; const files: ElanContractFile[] = [];
    const body = withElanOrgans(inner, spec, {
      agentId: 'dsp', existence: 'DSP — 배정 · 노는 손 0',
      brain: () => ({ complete: async (_s: string, user: string) => { prompts.push(user); return { text: '{"picks":[],"missing":[{"organ":"conductor-queue-refill","why":"supply"}]}', model: 'sim/brain', runtime: 'sim' }; } }),
      receipt: row => { receipts.push(row as { causes?: string[]; periodic?: boolean }); },
      contract: { write: f => { files.push(f); } },
      ...(withStage ? { stageContract: (now: Date) => contractOf(now) } : {}),
    });
    const state = { acted: {} };
    const at = (d: Date) => ({ now: d, card: loadCard('dsp'), state, recall: null, level: 'live' }) as unknown as BodyCtx;
    const obs0 = await body.observe(at(min(0)));
    await body.observe(at(min(31)));
    return { prompts, receipts, files, facts: obs0.facts };
  };

  const now = await run(true);
  const first = now.receipts[0];
  if (!first || first.periodic || !(first.causes ?? []).some(c => c.startsWith('contract-breach: 계약 위반') && c.includes(`idle_hosts ${idle}`)))
    return fail('brain-cause-not-contract-breach', JSON.stringify(now.receipts.slice(0, 2)));
  if (!now.prompts[0]?.includes('계약 위반') || now.prompts[0].includes('위반 없이')) return fail('brain-prompt', (now.prompts[0] ?? '(no prompt)').slice(0, 400));
  const rec = now.files[0]?.records.find(r => r.kpi === 'contract:supply.idle_hosts');
  if (!rec || rec.kind !== 'missing-organ') return fail('contract-file-row', JSON.stringify(now.files[0]?.records ?? null));
  if (!now.facts.some(f => f.startsWith('계약 KPI(pipeline-check · 주인 DSP)'))) return fail('fact-line', JSON.stringify(now.facts));

  const old = await run(false);
  if (!old.receipts.length || !old.receipts.every(r => r.periodic && (r.causes ?? []).some(c => c.includes('위반 없이'))))
    return fail('old-path-not-periodic', JSON.stringify(old.receipts));

  ctx.recorder.event('rx:s1', { idle, cause: (first.causes ?? [])[0], oldCause: (old.receipts[0]?.causes ?? [])[0], record: rec.kind });
  return { ok: true };
}

// ── S2 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function sceneRequestOverdueRow(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `rx-s2-${ctx.seed}`, 'state');
  const storePath = join(ctx.universeRoot, `rx-s2-${ctx.seed}`, 'msg', 'messages.db');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(join(ctx.universeRoot, `rx-s2-${ctx.seed}`, 'msg'), { recursive: true });
  const policy = readPrescriptionMailPolicy();
  if (!policy) return fail('policy', 'graphs/policies/prescription-mail.yaml unreadable');
  let clock = min(0);
  const now = () => clock;
  const post = (from: string, to: string, body: string, kind: string, p: PostGateDeps['prescription'], deadlineAt?: string) => {
    const refs = to === 'DSP' ? ['act:dsp-reassign'] : ['act:rail-downgrade-guard'];
    const g = gatePost({ envelope: { from, to, body, kind, refs, ...(deadlineAt ? { deadlineAt } : {}) }, entrance: 'cli' }, gateDeps(now, p));
    if (g.action !== 'post') throw new Error(`gate ${g.action}`);
    const store = openStore(storePath, now);
    try { return store.post(g.envelope, { dedupe: false }); } finally { store.close(); }
  };
  // #354811's shape: OP → DSP · kind coord · «02:30 기한» only in the prose
  const ask = post('OP', 'DSP', `[OP 01:3x 공급 병목 · seed ${ctx.seed}] conductor_queue 0 · 노는 호스트 5 — 지휘자 큐 보충`, 'coord', policy);
  if (!ask.needsAck || ask.intent !== 'request' || !ask.deadlineAt) return fail('ask-not-obligation', JSON.stringify({ needsAck: ask.needsAck, intent: ask.intent, deadlineAt: ask.deadlineAt }));
  // a long deadline (past the lookback window from its creation) — watched by its deadline, never by its age
  const longDue = new Date(T0 + (policy.overdue.lookbackH + 6) * 3_600_000).toISOString();
  const longAsk = post('OP', 'GUARDIAN', `[OP] 골든 이미지 재생성 · seed ${ctx.seed}`, 'request', policy, longDue);
  if (longAsk.deadlineAt !== longDue) return fail('own-deadline-kept', JSON.stringify(longAsk.deadlineAt));
  // a second ask that DSP answers in time — never a «미회신» row
  const answered = post('OP', 'DSP', `[OP] 답 받은 요청 · seed ${ctx.seed}`, 'request', policy);
  clock = min(10);
  { const store = openStore(storePath, now); try { store.post({ from: 'DSP', to: 'OP', body: '받음 — 보충 중', kind: 'reply', replyTo: answered.id }); } finally { store.close(); } }
  // the old gate (no prescription policy) — the same coord is information, nobody owes a reply
  const legacy = post('OP', 'DSP', `[OP] 옛 길 · seed ${ctx.seed}`, 'coord', null);
  if (legacy.needsAck || legacy.intent !== 'info') return fail('old-gate-shape', JSON.stringify({ needsAck: legacy.needsAck, intent: legacy.intent }));

  // the real COS tick (steward-mail card ⊕ mail-queue.observe body on this world's ledger · heavy calls stubbed)
  const card = loadCard('steward-mail');
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'DSP', 'GUARDIAN'] }] });
  const live = liveMailQueueDeps({ stateRoot, card }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  const deps: MailQueueDeps = { ...live, jev: async () => null, stewardTick: async () => 'sorting tick (sim)', recommend: async () => null, crownItems: () => [] };
  const body = createMailQueueBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, 'steward-mail', card.supervisor), post: () => 1, beat: () => {} };
  const unansweredInOp = (): Array<{ id: number; refs: readonly string[]; body: string }> => {
    const store = openStore(storePath, now);
    try { return store.list('OP', 0, 200, { includeAcked: true }).filter(m => m.from === 'COS' && (m.refs ?? []).includes(UNANSWERED_REF)).map(m => ({ id: m.id, refs: m.refs ?? [], body: m.body })); } finally { store.close(); }
  };
  const tick = async (at: Date) => { clock = at; return (await supervisorTick(card, body, ports, at)).report; };

  await tick(min(30));
  if (unansweredInOp().length !== 0) return fail('row-before-deadline', JSON.stringify(unansweredInOp()));
  const r1 = await tick(new Date(Date.parse(ask.deadlineAt) + 5 * 60_000));
  const rows1 = unansweredInOp();
  if (rows1.length !== 1 || !rows1[0]!.refs.includes(`msg:${ask.id}`) || !rows1[0]!.body.includes('미회신'))
    return fail("tick-unanswered-row", JSON.stringify({ rows: rows1, r: r1 }).slice(0, 3000));
  await tick(new Date(Date.parse(ask.deadlineAt) + 20 * 60_000));
  if (unansweredInOp().length !== 1) return fail('row-once', JSON.stringify(unansweredInOp()));
  await tick(new Date(Date.parse(longDue) + 5 * 60_000));
  const rows2 = unansweredInOp();
  if (rows2.length !== 2 || !rows2.some(r => r.refs.includes(`msg:${longAsk.id}`)) || rows2.some(r => r.refs.includes(`msg:${answered.id}`) || r.refs.includes(`msg:${legacy.id}`)))
    return fail('long-deadline-row', JSON.stringify(rows2));
  ctx.recorder.event('rx:s2', { ask: ask.id, longAsk: longAsk.id, rows: rows2.map(r => r.id) });
  return { ok: true };
}

// ── S3 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function sceneCosFanout(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `rx-s3-${ctx.seed}`);
  mkdirSync(join(stateRoot, 'msg'), { recursive: true });
  const policy = readPrescriptionMailPolicy();
  if (!policy) return fail('policy', 'graphs/policies/prescription-mail.yaml unreadable');
  const known = liveKnownAddresses();
  const owners = ['TRAIN-MANAGER', 'GATE-DESK', 'BRD'];
  if (!owners.every(o => known.has(o))) return fail('liaison-actors', [...known].join(','));
  const clock = min(0); const now = () => clock;
  const run = async (withDoor: boolean, path: string) => {
    const store = openStore(path, now);
    try {
      const orig = store.post({ from: 'OP', to: 'COS', kind: 'request', intent: 'request',
        body: `OP(착지 감사 11:39) → ${owners.join('·')}: 착지 1h 7 · seed ${ctx.seed}\n① 1위 baseline-failing-focused 9 — 옛 PR 재시도 중단` });
      let voiced = 0;
      const report = await answerOwnInbox({ address: 'COS', store, l0: 'OP', now: clock,
        voice: async () => { voiced += 1; return { reply: '확인했습니다', refs: [], folded: false }; },
        ...(withDoor ? { door: async (m) => { const r = fanoutDoor(store, 'COS', { id: m.id, from: m.from, body: m.body, refs: m.refs ?? [], deadlineAt: m.deadlineAt ?? null }, known, policy, clock); return r ? { reply: r.reply, refs: r.refs } : null; } } : {}) });
      const boxes = Object.fromEntries(owners.map(o => [o, store.list(o, 0, 20)]));
      const reply = store.list('OP', 0, 20).find(m => m.replyTo === orig.id) ?? null;
      return { orig, voiced, report, boxes, reply };
    } finally { store.close(); }
  };
  const now3 = await run(true, join(stateRoot, 'msg', 'fanout.db'));
  for (const o of owners) {
    const rows = now3.boxes[o] ?? [];
    const r = rows[0];
    if (rows.length !== 1 || !r || r.from !== 'OP' || !(r.refs ?? []).includes(`${FANOUT_BY_REF}COS`) || !(r.refs ?? []).includes(`msg:${now3.orig.id}`) || !r.needsAck || !r.deadlineAt)
      return fail('owner-row', JSON.stringify({ owner: o, rows: rows.map(m => ({ from: m.from, refs: m.refs, needsAck: m.needsAck, deadlineAt: m.deadlineAt })) }));
  }
  if (now3.voiced !== 0 || !now3.reply || !now3.reply.body.includes('펼침') || !owners.every(o => now3.reply!.body.includes(o))) return fail('cos-reply', JSON.stringify({ voiced: now3.voiced, reply: now3.reply?.body ?? null }));

  const old = await run(false, join(stateRoot, 'msg', 'old.db'));
  if (old.voiced !== 1 || owners.some(o => (old.boxes[o] ?? []).length !== 0)) return fail('old-door', JSON.stringify({ voiced: old.voiced, boxes: Object.fromEntries(owners.map(o => [o, (old.boxes[o] ?? []).length])) }));
  ctx.recorder.event('rx:s3', { orig: now3.orig.id, owners, reply: now3.reply.id });
  return { ok: true };
}

async function sceneAll(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const scene of [sceneContractBreachToBrain, sceneRequestOverdueRow, sceneCosFanout]) {
    const r = await scene(ctx);
    if (!r.ok) return r;
  }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'PRESCRIPTION-TO-OWNER-KPI',
    title: 'PRESCRIPTION-TO-OWNER-KPI: S1 DSP stage contract breach → contract KPI row → brain cause «계약 위반» · S2 OP ask → deadline → one «미회신» row · S3 COS multi-owner ask → a row in each owner box',
    run: sceneAll,
  },
];
