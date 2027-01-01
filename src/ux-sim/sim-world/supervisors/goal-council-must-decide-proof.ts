// GOAL-COUNCIL-MUST-DECIDE-PROOF — COUNCIL-MUST-DECIDE (0.4.21 P0 · 대표 12-19 06:0x «카운슬은 하나»).
// S: COS council minutes 22:08–05:08, eight meetings, every prescribed="" and the same red line repeated. The chair
//    never named an owner, an action, and a due, so the meeting could not see whether the real bottleneck was supply.
// Q: when the same front red repeats for the policy number of meetings, does the chair write one line (owner · action ·
//    due) — or, when no owner can be named, one «cannot decide» reason and one OP card — and does the next meeting open
//    with whether the previous line closed?
// REAL path: runGraph over graphs/triggers/pipeline-council.yaml with synthetic readings and mocked external I/O in
//    ctx.universeRoot. Verifies minutes.jsonl and state.json (Rx state) across consecutive meetings.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { chairDecision, evalSignal, foldTable, type CouncilPolicy, type CouncilState, type Readings } from '../../../kit/pipeline-council/index.js';
import { councilHome, loadCouncil, runCouncilNode, type Io } from '../../../kit/pipeline-council/node.js';
import { resolveLiveOwnerBody } from '../../../kit/elan-ledger/owner-liveness.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const GRAPH = resolve(import.meta.dir, '../../../../graphs/triggers/pipeline-council.yaml');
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

async function meetings(root: string, policy: CouncilPolicy, owners: Record<string, string>, claimsByHour: readonly number[]): Promise<{ rows: Minute[]; state: CouncilState; cards: string[] }> {
  const cards: string[] = [];
  mkdirSync(root, { recursive: true });
  const file = join(root, 'readings.json');
  for (let h = 0; h < claimsByHour.length; h++) {
    const clock = T0 + h * HOUR;
    const r = readings(clock, claimsByHour[h]!);
    writeFileSync(file, JSON.stringify(r));
    const io: Io = {
      readSources: async () => r,
      post: (_root, key, to, body, intent) => { if (intent === 'decision') cards.push(`${to}|${key}|${body}`); },
      capacity: () => [],
      now: () => clock,
    };
    const res = await runGraph(GRAPH, {
      input: { vars: { stateRoot: root, readingsFile: file } },
      deps: {
        root,
        runBash: async (_cmd, opts) => {
          const ctxNode = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
          return { exitCode: 0, stdout: JSON.stringify(await runCouncilNode(ctxNode, io, { policy, owners })), stderr: '' };
        },
      },
      pinChildUniverse: true,
      quiet: true,
    });
    if (res.status !== 'done') throw new Error(`graph ended with ${res.status}`);
  }
  const rows = readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Minute);
  const state = JSON.parse(readFileSync(join(councilHome(root), 'state.json'), 'utf8')) as CouncilState;
  return { rows, state, cards };
}

// Use the live-source entry path so the product invokes the owner-body resolver; only external I/O is faked.
async function liveMeetings(root: string, policy: CouncilPolicy, owners: Record<string, string>, changedFront: boolean, noBody: boolean) {
  const cards: string[] = [];
  mkdirSync(root, { recursive: true });
  for (let h = 0; h < 2; h++) {
    const clock = T0 + h * HOUR;
    const r = readings(clock, 4);
    if (changedFront && h === 1) {
      const doctor = r.doctor.value as { metrics: Record<string, number> };
      doctor.metrics.gate_checks_front = 1;
    }
    const io: Io = {
      readSources: async () => r,
      post: (_root, key, to, body, intent) => { if (intent === 'decision') cards.push(`${to}|${key}|${body}`); },
      capacity: () => [], now: () => clock,
      ...(noBody ? { actingBody: (_root: string, _now: Date, seats: readonly string[]) => (owner: string) => {
        const { resolved } = resolveLiveOwnerBody(owner, { live: () => false, deputy: () => null, up: () => null }, { exclude: seats });
        return { body: resolved.resolved_body, proxy: resolved.proxy === true, why: resolved.why };
      } } : {}),
    };
    const res = await runGraph(GRAPH, {
      input: { vars: { stateRoot: root } },
      deps: { root, runBash: async (_cmd, opts) => {
        const ctxNode = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
        return { exitCode: 0, stdout: JSON.stringify(await runCouncilNode(ctxNode, io, { policy, owners })), stderr: '' };
      } }, pinChildUniverse: true, quiet: true,
    });
    if (res.status !== 'done') throw new Error(`graph ended with ${res.status}`);
  }
  const rows = readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Minute);
  const state = JSON.parse(readFileSync(join(councilHome(root), 'state.json'), 'utf8')) as CouncilState;
  return { rows, state, cards };
}

function fail(reason: string, diff: unknown): SimWorldScenarioOutcome {
  return simWorldFailure(typeof diff === 'string' ? diff : JSON.stringify(diff), reason);
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { policy, owners } = loadCouncil();
  // seed 1 = the reported claim red (4 claims) · seed 2 = the same red, measured deeper (0 claims) — one line either way
  for (const seed of [1, 2]) {
    const claims = seed === 1 ? 4 : 0;
    const { rows, state, cards } = await meetings(join(ctx.universeRoot, `seed-${seed}`), policy, owners, [claims, claims, 30]);
    if (rows.length !== 3) return fail(`seed ${seed}: three meetings`, rows.length);
    const [first, second, third] = rows as [Minute, Minute, Minute];
    // meeting 1 runs prescribe and opens a real Rx; no chair decision yet (one sighting is not two)
    if (first.red !== 'claim:assign_starvation' || !first.prescribed || first.prescribed.startsWith('chair:') || first.decision !== '' || first.prior !== 'prior: none') {
      return fail(`seed ${seed}: meeting 1 must open a real Rx with prior: none and no chair decision`, first);
    }
    const rx = state.rx.find(r => r.id === first.prescribed);
    if (!rx || rx.stage !== 'claim' || rx.signal !== 'assign_starvation' || rx.status !== 'verified') {
      return fail(`seed ${seed}: Rx state must record the first prescription and verify it by meeting 3`, { prescribed: first.prescribed, rx });
    }
    // meeting 2 is the fix: the same red forces one chair line — owner, action, due — and tracks the real Rx ID
    if (second.red !== 'claim:assign_starvation' || second.prescribed !== first.prescribed
      || second.decision_kind !== 'decided' || second.decision !== CHAIR_LINE || !second.line.includes(CHAIR_LINE))
      return fail(`seed ${seed}: the second same red is one chair line`, { prescribed: second.prescribed, kind: second.decision_kind, decision: second.decision });
    if (second.prior !== `prior: open ${first.prescribed}`)
      return fail(`seed ${seed}: meeting 2 opens with the previous prescription still open`, second.prior);
    if (third.prior !== `prior: closed ${first.prescribed}`)
      return fail(`seed ${seed}: meeting 3 opens with the verified prescription closed`, third.prior);
    if (cards.length !== 0) return fail(`seed ${seed}: a named owner raises no OP card`, cards);
    // the mutation: the same two meetings with the rule pushed past the streak must NOT decide (a silent chair is red)
    const mutated = { ...policy, meeting: { ...policy.meeting, same_red_decide: 3 } };
    const mute = (await meetings(join(ctx.universeRoot, `mut-${seed}`), mutated, owners, [claims, claims])).rows[1]!;
    if (mute.decision !== '' || mute.decision_kind !== '')
      return fail(`seed ${seed}: a chair that waits past two repeats is the defect`, { prescribed: mute.prescribed, decision: mute.decision });
    ctx.recorder.event('council-must-decide', { seed, red: second.red, prescribed: second.prescribed, owner: 'DSP' });
  }
  // the boundary the backlog names: the same red, but no owner can be named → one «cannot decide» line and one OP card
  const ownerless = { ...policy, signals: policy.signals.map(s => s.id === 'assign_starvation' ? { ...s, domain: 'no-such-domain' } : s) };
  const none = await meetings(join(ctx.universeRoot, 'no-owner'), ownerless, owners, [4, 4]);
  const blocked = none.rows[1]!;
  if (blocked.decision_kind !== 'blocked' || blocked.decision !== BLOCKED_LINE || blocked.prescribed !== '')
    return fail('a red with no owner is one cannot-decide line, not a fake owner', { kind: blocked.decision_kind, decision: blocked.decision, prescribed: blocked.prescribed });
  if (none.cards.length !== 1 || none.cards[0] !== `OP|council:undecided:claim:assign_starvation:2026-12-19T07|[COS pipeline council · cannot decide] ${BLOCKED_LINE}`)
    return fail('a cannot-decide line raises one OP card', none.cards);
  const changed = await liveMeetings(join(ctx.universeRoot, 'changed-front'), policy, owners, true, false);
  const [before, after] = changed.rows as [Minute, Minute];
  const outstanding = changed.state.rx.find(r => r.id === before.prescribed);
  if (before.red !== 'claim:assign_starvation' || !before.prescribed || after.red !== 'pregate:gate_checks_front' || outstanding?.status !== 'open')
    return fail('changed front must leave the first claim Rx open', { before, after, outstanding });
  if (after.prior !== `prior: open ${before.prescribed}` || !after.line.startsWith(`prior: open ${before.prescribed} |`))
    return fail('changed front: previous Rx must be open on the first line', { expected: `prior: open ${before.prescribed}`, observed: after.prior, line: after.line });
  const noBody = await liveMeetings(join(ctx.universeRoot, 'no-body'), policy, owners, false, true);
  const bodyBlocked = noBody.rows[1]!;
  const noBodyLine = bodyBlocked.decision;
  if (bodyBlocked.decision_kind !== 'blocked' || !/^cannot decide: no acting body for DSP \(.+\) \(claim:assign_starvation x2\) — card OP$/.test(noBodyLine))
    return fail('no acting body: expected blocked decision with reason for DSP', { expected: 'blocked: no acting body for DSP, with OP card', observed: { kind: bodyBlocked.decision_kind, decision: bodyBlocked.decision } });
  const decisionCards = noBody.cards.filter(card => card.includes('|council:undecided:'));
  if (decisionCards.length !== 1 || decisionCards[0] !== `OP|council:undecided:claim:assign_starvation:2026-12-19T07|[COS pipeline council · cannot decide] ${noBodyLine}`)
    return fail('no acting body: expected one cannot-decide OP card', decisionCards);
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
