// COUNCIL-TERRAIN-MEETING-PROOF — COORD-COUNCIL-TERRAIN-SIM C3 · E3: the COS council meeting replayed at the level of what each
// coordinator brain says. The agenda is the terrain's red stages ⊕ the first short stage ⊕ the overdue Rx; every utterance is an
// utterance@1 row with numeric evidence (a sentence with no number is refused); every decision is an Rx row (owner · door · due);
// the scene and its utterances are ledger rows that read back to the same meeting.
//   E3 · 12-15 22:08 KST an Rx was opened and every hourly review read its signal «unmeasured» — reviewRx re-dued it 23 times and
//   never stepped up (OLD, replayed through the shipped reviewRx). NEW: summonOverdue counts the windows since its last step and
//   the meeting summons COS at 2 h and OP past 4 h — the 23 h Rx is on OP's desk as a card.
// REAL path: the shipped policies (loadTerrainInputs · pipeline-council.yaml meeting/ladder) · buildTerrain · computePressure ·
// prescribe · reviewRx · summonOverdue · runMeeting · ruleBrain. Fakes: the doctor observation and minutes rows, the stage facts,
// one «chatty» brain that speaks without a number (seeds 1..3 shuffle metric order, facts order and attendee order).
// Literal expectations · no ssh · no LLM · No shadow mode.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { buildTerrain, loadTerrainInputs, ownersOf, REPO, type LiveRows } from '../../../coordination/terrain-live.js';
import { computePressure, resolveTarget, type StageFacts } from '../../../coordination/pressure.js';
import { ATTENDEES, runMeeting, ruleBrain, replayMeeting, sceneRows, summonOverdue, utteranceRefusal, type Brain, type CouncilScene } from '../../../coordination/council-meeting.js';
import { prescribe, reviewRx, type CouncilState, type SignalVerdict, type StageRow } from '../../../kit/pipeline-council/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const OPENED = new Date('2026-12-15T13:08:00Z');   // 12-15 22:08 KST
const NOW = new Date('2026-12-16T12:08:00Z');      // 23 h later
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
function mulberry(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffle<T>(xs: readonly T[], rnd: () => number): T[] { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; }

const row = (id: string, label: string, owner: string | null, state: StageRow['state'], red: string[] = []): StageRow => ({ id, label, owner, state, red, unmeasured: [], prescription: null });
function liveRows(rnd: () => number): LiveRows {
  const metrics: Record<string, number> = { ready_to_claim_per_hour: 40, lands_per_hour: 9, 'target:lands_per_hour': 30, greens_per_hour: 2, pregate_waiting: 1, pregate_desk_room: 3 };
  const table = [row('ready', '준비칸', 'BRD', 'green'), row('claim', 'claim', 'DSP', 'green'), row('impl', '구현', 'RUN-DOCTOR', 'green'), row('pr', 'PR', null, 'none'),
    row('review', '리뷰', 'REVIEW-LOOP', 'green'), row('pregate', 'pregate', 'GATE-DESK', 'green'), row('judge', '판정', 'JUDGE-BUTLER', 'red', ['greens_per_hour']),
    row('land', '착지', 'TRAIN-MANAGER', 'red', ['lands_per_hour'])];
  return { doctor: { at: NOW.toISOString(), metrics: Object.fromEntries(shuffle(Object.entries(metrics), rnd)) }, minutes: { at: NOW.toISOString(), table, unreadable: [] } };
}

/** A brain that talks without numbers — the meeting must refuse it, not record it. */
const chatty: Brain = (seat, item) => (item.kind === 'first-short' ? { act: 'object', to: 'COS', text: `${seat}: 느낌상 괜찮다`, evidence: [] } : null);

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of [1, 2, 3]) {
    const rnd = mulberry(seed);
    const inp = loadTerrainInputs(REPO, liveRows(rnd));
    const p = inp.council;
    const terrain = buildTerrain(inp, NOW);

    // ── E3 OLD: open the 22:08 Rx through the shipped prescribe, then 23 hourly reviews read it «unmeasured» ──────────────────
    const land = row('land', '착지', 'TRAIN-MANAGER', 'red', ['lands_per_hour']);
    const red: SignalVerdict = { id: 'lands_per_hour', stage: 'land', domain: '착지', red: true, values: [9], depth: 21 };
    let state: CouncilState = { rx: [], notices: {} };
    const opened = prescribe(state, p, land, 'lands_per_hour', [red], [], OPENED.getTime());
    if (!opened.opened) return fail(`seed ${seed}: the 22:08 Rx must open`, opened);
    state = opened.state;
    const unmeasured: SignalVerdict = { ...red, red: null, values: [null], depth: null };
    for (let h = 1; h <= 23; h++) state = reviewRx(state, p, [unmeasured], OPENED.getTime() + h * p.meeting.due_min * 60_000).state;
    const old = state.rx[0]!;
    if (old.step !== 0 || old.holder !== 'TRAIN-MANAGER' || old.history.filter(x => x.event === 'unmeasured').length !== 23)
      return fail(`seed ${seed}: OLD must reproduce the 23 h fold (step 0 · 23 unmeasured re-dues)`, { step: old.step, holder: old.holder, history: old.history.length });
    // the fold: the next meeting cannot open a second Rx on the stage while this one sits open
    if (prescribe(state, p, land, 'lands_per_hour', [red], [], NOW.getTime()).folded !== `council:${old.id}`) return fail(`seed ${seed}: OLD fold`, null);

    // ── E3 NEW: windows since the last step → the next ladder holder is summoned ─────────────────────────────────────────────
    const lp = { ladder: p.ladder, dueMin: p.meeting.due_min, holdWhenImproving: p.meeting.hold_when_improving };
    const windowMin = (1 + lp.holdWhenImproving) * lp.dueMin;
    const at = (min: number) => summonOverdue(state.rx, lp, new Date(OPENED.getTime() + min * 60_000));
    if (at(windowMin - 1).length) return fail(`seed ${seed}: inside one window nobody is summoned`, at(windowMin - 1));
    if (at(windowMin)[0]?.to !== 'COS') return fail(`seed ${seed}: one window → COS`, at(windowMin));
    const summons = summonOverdue(state.rx, lp, NOW);
    if (summons.length !== 1 || summons[0]!.to !== 'OP' || summons[0]!.step !== p.ladder.length - 1) return fail(`seed ${seed}: 23 h → OP (last ladder seat)`, summons);

    // ── C3 the meeting ─────────────────────────────────────────────────────────────────────────────────────────────────────
    const facts: StageFacts[] = shuffle([
      { stage: 'ready', ratePerH: 40, rateSignal: 'ready_to_claim_per_hour' }, { stage: 'claim', ratePerH: null, unanswered: 0 },
      { stage: 'impl', ratePerH: null, unanswered: 0 },
      { stage: 'pregate', ratePerH: null, unanswered: 5, waitSignal: 'pregate_waiting', resource: { name: 'pregate_desk_room', have: 0, perItemMin: null, room: 0, demanded: 5 } },
      { stage: 'judge', ratePerH: null, unanswered: 0 }, { stage: 'land', ratePerH: 9, rateSignal: 'lands_per_hour' },
    ], rnd);
    const pressure = computePressure({ target: resolveTarget(30, 50), order: terrain.stages.map(s => s.id), facts, owners: ownersOf(terrain),
      dueMin: p.meeting.due_min, now: NOW, supplier: 'GUARDIAN' });
    const attendees = shuffle(ATTENDEES, rnd);
    const meet = runMeeting({ terrain, pressure, summons, now: NOW, dueMin: p.meeting.due_min, attendees, brains: { BRD: chatty } });

    // agenda: the overdue Rx first, then the first short stage, then the terrain reds in pipeline order
    const kinds = meet.agenda.map(a => `${a.kind}:${a.stage}`);
    if (kinds[0] !== 'overdue-rx:land' || kinds[1] !== 'first-short:pregate') return fail(`seed ${seed}: agenda order`, kinds);
    for (const s of terrain.stages.filter(x => x.state === 'red' && x.id !== 'pregate'))
      if (!meet.agenda.some(a => a.stage === s.id && a.kind === 'terrain-red')) return fail(`seed ${seed}: terrain red ${s.id} must be an agenda item`, kinds);
    // utterances: every one is utterance@1 from an attendee with a measured number · the chatty brain is refused, not recorded
    for (const u of meet.utterances) {
      if (u.schema !== 'utterance@1' || !ATTENDEES.includes(u.speaker as typeof ATTENDEES[number])) return fail(`seed ${seed}: utterance shape/speaker`, u);
      if (utteranceRefusal(u)) return fail(`seed ${seed}: a recorded utterance must carry a number`, u);
    }
    if (meet.refused.length !== 1 || meet.refused[0]!.speaker !== 'BRD' || meet.refused[0]!.why !== 'no evidence') return fail(`seed ${seed}: the numberless sentence is refused`, meet.refused);
    const short = meet.utterances.filter(u => u.item === 'short:pregate').map(u => `${u.speaker}:${u.act}`).sort();
    if (short.join(',') !== 'COS:decide,COS:open,GUARDIAN:supply') return fail(`seed ${seed}: pregate item voices (GATE-DESK is not seated · GUARDIAN supplies)`, short);
    const rxItem = meet.utterances.filter(u => u.item.startsWith('rx:')).map(u => `${u.speaker}:${u.act}`).sort();
    if (rxItem.join(',') !== 'COS:decide,COS:open,OP:escalate') return fail(`seed ${seed}: overdue Rx voices`, rxItem);
    // decisions = Rx rows
    const dPre = meet.decisions.find(d => d.item === 'short:pregate');
    if (!dPre || dPre.kind !== 'prescribe' || dPre.owner !== 'GATE-DESK' || dPre.door !== pressure.first?.door || dPre.supplier !== 'GUARDIAN' || dPre.due !== pressure.first?.due)
      return fail(`seed ${seed}: the first short stage is prescribed at its owner's door`, { dPre, first: pressure.first });
    const dRx = meet.decisions.find(d => d.kind === 'summon');
    if (!dRx || dRx.owner !== 'OP' || dRx.door !== 'op-card' || dRx.rx !== old.id) return fail(`seed ${seed}: the 23 h Rx is an OP card`, dRx);
    const dPr = meet.decisions.find(d => d.stage === 'pr');
    if (!dPr || dPr.kind !== 'note' || dPr.owner !== null) return fail(`seed ${seed}: PR (no owner) is noted, not prescribed to nobody`, dPr);

    const input = { terrain, summons: [], now: NOW, dueMin: lp.dueMin };
    const noNumber = 'Everything looks fine';
    const objection = runMeeting({ ...input, pressure, attendees: ['BRD'], brains: {
      BRD: (_, item) => item.kind === 'first-short' ? { act: 'object', text: noNumber, evidence: item.evidence } : null,
    } });
    if (!objection.refused.some(r => r.text === noNumber && r.why === 'no number in text') ||
        objection.utterances.some(u => u.text === noNumber))
      return fail(`seed ${seed}: numeric evidence cannot rescue numberless speech`, objection.refused);
    if (!pressure.first) return fail('missing pregate pressure', pressure);
    const invalid = runMeeting({ ...input, attendees: [], pressure: { ...pressure, first: { ...pressure.first, evidence: [] } } });
    if (!invalid.refused.some(r => r.speaker === 'COS' && r.item === 'short:pregate' && r.why === 'no evidence') ||
        invalid.utterances.some(u => u.item === 'short:pregate'))
      return fail(`seed ${seed}: chair decision must pass lint`, invalid.refused);
    if (invalid.decisions.some(d => d.item === 'short:pregate') || invalid.minutes.includes('prescribe:pregate'))
      return fail(`seed ${seed}: rejected chair decision leaked into prescriptions or minutes`, invalid.decisions);

    const undated = runMeeting({ ...input, attendees: [], pressure: {
      ...pressure, first: { ...pressure.first, door: null, due: 'pending' },
    } });
    if (!undated.refused.some(r => r.speaker === 'COS' && r.item === 'short:pregate' && r.why === 'no number in text') ||
        undated.utterances.some(u => u.item === 'short:pregate'))
      return fail(`seed ${seed}: numberless chair speech with measured evidence`, undated.refused);
    if (undated.decisions.some(d => d.item === 'short:pregate') || undated.minutes.includes('prescribe:pregate'))
      return fail(`seed ${seed}: rejected chair decision leaked into prescriptions or minutes`, undated.decisions);

    const prPressure = computePressure({ target: pressure.target, order: terrain.stages.map(s => s.id),
      facts: [...facts, { stage: 'pr', ratePerH: null, unanswered: 1 }], owners: ownersOf(terrain),
      dueMin: lp.dueMin, now: NOW, supplier: 'GUARDIAN' });
    const prMeeting = runMeeting({ ...input, pressure: prPressure });
    if (prMeeting.agenda[0]?.id !== 'short:pr' ||
        !prMeeting.decisions.some(d => d.item === 'short:pr' && d.kind === 'note' && d.owner === null) ||
        prMeeting.decisions.some(d => d.kind === 'prescribe' && !d.owner))
      return fail(`seed ${seed}: ownerless first shortage must be noted`, prMeeting.decisions);

    // Two meetings share a timestamp and stage IDs. Only the ledger key identifies their voices.
    const home = join(ctx.universeRoot, `seed-${seed}`, 'cos', 'council');
    mkdirSync(home, { recursive: true });
    for (const rows of [sceneRows(meet, 'original'), sceneRows(prMeeting, 'pr')]) {
      appendFileSync(join(home, 'scenes.jsonl'), `${JSON.stringify(rows.scene)}\n`);
      for (const u of rows.utterances) appendFileSync(join(home, 'utterances.jsonl'), `${JSON.stringify(u)}\n`);
    }
    const read = <T>(name: string): T[] => readFileSync(join(home, name), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    type Rows = ReturnType<typeof sceneRows>;
    const scenes = read<Rows['scene']>('scenes.jsonl');
    const voices = read<Rows['utterances'][number]>('utterances.jsonl').reverse();
    for (const [id, original] of [['original', meet], ['pr', prMeeting]] as const) {
      const row = scenes.find(row => row.meetingId === id);
      if (!row) return fail(`seed ${seed}: missing scene`, id);
      const restored: CouncilScene = replayMeeting(row, voices);
      if (!isDeepStrictEqual(restored, original)) return fail(`seed ${seed}: full meeting replay ${id}`, restored);
      ctx.recorder.event('council-replay', { seed, id, agenda: restored.agenda, utterances: restored.utterances, decisions: restored.decisions });
    }
    // determinism: the same inputs (attendee order aside) give the same decisions
    const again = runMeeting({ terrain, pressure, summons, now: NOW, dueMin: p.meeting.due_min, brains: { BRD: ruleBrain } });
    if (again.minutes !== meet.minutes) return fail(`seed ${seed}: decisions do not depend on seat order`, { a: meet.minutes, b: again.minutes });
    ctx.recorder.event(`council-meeting-seed-${seed}`, { minutes: meet.minutes, utterances: meet.utterances.length, refused: meet.refused.length });
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COUNCIL-TERRAIN-MEETING-PROOF',
    title: 'COS 회의 대화 재생 — 지형도 빨강·첫 부족·기한 초과 Rx 가 안건 · 숫자 없는 발언 거부 · 결정 = 처방 행 · 23h 접힘 → 상위 소집',
    run: scene,
  },
];
