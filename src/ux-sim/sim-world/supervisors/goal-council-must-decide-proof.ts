// GOAL-COUNCIL-MUST-DECIDE-PROOF — COUNCIL-MUST-DECIDE (0.4.21 P0 · 대표 12-19 06:0x «카운슬은 하나»).
// S: COS council minutes 22:08–05:08, eight meetings, every prescribed="" and the same red line repeated. The chair
//    never named an owner, an action, and a due, so the meeting could not see whether the real bottleneck was supply.
// Q: when the same front red repeats for the policy number of meetings, does the chair write one line (owner · action ·
//    due) — or, when no owner can be named, one «cannot decide» reason and one OP card — and does the next meeting open
//    with whether the previous line closed?
// REAL path: runCouncilNode (the graph's cmd node) over synthetic source readings in ctx.universeRoot. The mutation is
//    the same code with same_red_decide pushed past the streak, which must NOT decide. Literal expectations.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chairDecision, evalSignal, foldTable, type CouncilPolicy, type Readings } from '../../../kit/pipeline-council/index.js';
import { councilHome, loadCouncil, runCouncilNode, type Io } from '../../../kit/pipeline-council/node.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-19T06:08:00.000Z');
const HOUR = 3_600_000;
const DUE = '2026-12-19T08:08:00.000Z';
const ACTION = 'Read why eln work next hands out nothing (claim filter · lease · WIP) and assign ready cells to the asking hands';
const CHAIR_LINE = `TC: DSP | ${ACTION} | due ${DUE}`;
const BLOCKED_LINE = 'cannot decide: no owner for stage claim (claim:assign_starvation x2) — card OP';

/** The 12-19 shape: claim is red (hands ask, nothing is assigned) and every other stage is quiet. */
function readings(now: number, claims: number): Readings {
  return {
    doctor: { ok: true, value: { metrics: { ready_to_claim_per_hour: 60, 'target:lands_per_hour': 50, review_tick_health: 0,
      pregate_waiting: 0, greens_per_hour: 12, 'target:greens_per_hour': 10, lands_per_hour: 55 } } },
    doctor_state: { ok: true, value: { episodes: [] } },
    fed_kpi: { ok: true, value: { aux: { workNext: 500, claims }, idleWithWorkHands: 0, stalledHolders: [] } },
    job_capacity: { ok: true, value: { last: { lanes: [{ lane: 'pregate', oldestAgeMin: 2 }] } } },
    judge: { ok: true, value: { door: {} } },
    train: { ok: true, rows: [{ at: new Date(now).toISOString(), event: 'train.done', landed: [1] }] },
    hq_receipts: { ok: true, ageMin: 5 },
  };
}

interface Minute { readonly red: string; readonly prescribed: string; readonly decision: string; readonly decision_kind: string; readonly line: string; readonly prior: string }

async function meetings(root: string, policy: CouncilPolicy, owners: Record<string, string>, claims: number, hours: number): Promise<{ rows: Minute[]; cards: string[] }> {
  const cards: string[] = [];
  let clock = T0;
  const io: Io = {
    readSources: async () => readings(clock, claims),
    post: (_root, key, to, body, intent) => { if (intent === 'decision') cards.push(`${to}|${key}|${body}`); },
    capacity: () => [],
    now: () => clock,
  };
  for (let h = 0; h < hours; h++) {
    clock = T0 + h * HOUR;
    const outputs: Record<string, Record<string, unknown>> = {};
    for (const operation of ['gather', 'minutes']) {
      outputs[operation] = await runCouncilNode(
        { nodeInput: { operation }, input: { vars: { stateRoot: root } }, outputs }, io, { policy, owners },
      ) as Record<string, unknown>;
    }
  }
  const rows = readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Minute);
  return { rows, cards };
}

function fail(reason: string, diff: unknown): SimWorldScenarioOutcome {
  return simWorldFailure(typeof diff === 'string' ? diff : JSON.stringify(diff), reason);
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { policy, owners } = loadCouncil();
  // seed 1 = the reported claim red (4 claims) · seed 2 = the same red, measured deeper (0 claims) — one line either way
  for (const seed of [1, 2]) {
    const claims = seed === 1 ? 4 : 0;
    const { rows, cards } = await meetings(join(ctx.universeRoot, `seed-${seed}`), policy, owners, claims, 2);
    if (rows.length !== 2) return fail(`seed ${seed}: two meetings`, rows.length);
    const [first, second] = rows as [Minute, Minute];
    // meeting 1 is the observation: the red is named and nothing is prescribed yet (one sighting is not two)
    if (first.red !== 'claim:assign_starvation' || first.prescribed !== '' || first.decision !== '' || first.prior !== '')
      return fail(`seed ${seed}: the first sighting prescribes nothing`, { red: first.red, prescribed: first.prescribed, decision: first.decision, prior: first.prior });
    // meeting 2 is the fix: the same red forces one chair line — owner, action, due — and opens on the previous result
    if (second.red !== 'claim:assign_starvation' || second.prescribed !== 'chair:claim:assign_starvation'
      || second.decision_kind !== 'decided' || second.decision !== CHAIR_LINE || !second.line.includes(CHAIR_LINE))
      return fail(`seed ${seed}: the second same red is one chair line`, { prescribed: second.prescribed, kind: second.decision_kind, decision: second.decision });
    if (second.prior !== 'prior: none')
      return fail(`seed ${seed}: the meeting opens with the previous prescription's result`, second.prior);
    if (cards.length !== 0) return fail(`seed ${seed}: a named owner raises no OP card`, cards);
    // the mutation: the same two meetings with the rule pushed past the streak must NOT decide (a silent chair is red)
    const mutated = { ...policy, meeting: { ...policy.meeting, same_red_decide: 3 } };
    const mute = (await meetings(join(ctx.universeRoot, `mut-${seed}`), mutated, owners, claims, 2)).rows[1]!;
    if (mute.prescribed !== '' || mute.decision !== '' || mute.decision_kind !== '')
      return fail(`seed ${seed}: a chair that waits past two repeats is the defect`, { prescribed: mute.prescribed, decision: mute.decision });
    ctx.recorder.event('council-must-decide', { seed, red: second.red, prescribed: second.prescribed, owner: 'DSP' });
  }
  // the boundary the backlog names: the same red, but no owner can be named → one «cannot decide» line and one OP card
  const ownerless = { ...policy, signals: policy.signals.map(s => s.id === 'assign_starvation' ? { ...s, domain: 'no-such-domain' } : s) };
  const none = await meetings(join(ctx.universeRoot, 'no-owner'), ownerless, owners, 4, 2);
  const blocked = none.rows[1]!;
  if (blocked.decision_kind !== 'blocked' || blocked.decision !== BLOCKED_LINE || blocked.prescribed !== '')
    return fail('a red with no owner is one cannot-decide line, not a fake owner', { kind: blocked.decision_kind, decision: blocked.decision, prescribed: blocked.prescribed });
  if (none.cards.length !== 1 || none.cards[0] !== `OP|council:undecided:claim:assign_starvation:2026-12-19T07|[COS pipeline council · cannot decide] ${BLOCKED_LINE}`)
    return fail('a cannot-decide line raises one OP card', none.cards);
  // a different red between the two is not "the same red twice" — the streak resets
  const claim = foldTable(policy, policy.signals.map(s => evalSignal(s, readings(T0, 4), T0)), owners);
  const reset = chairDecision(policy, claim, [{ red: 'claim:assign_starvation' }, { red: 'land:empty_train' }], T0 + 2 * HOUR);
  if (reset !== null) return fail('a different red in between resets the streak', reset);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COUNCIL-MUST-DECIDE-PROOF',
  title: 'The same front red twice forces one chair line: owner, action, and due',
  async run(ctx) {
    try { return await scene(ctx); }
    catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error), 'council meeting threw'); }
  },
}];
