import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { liveOwnerLiveness, resolveLiveOwnerBody } from '../../../kit/elan-ledger/owner-liveness.js';
import { ELAN_LEDGER_POLICY_PATH, loadElanLedgerPolicy, parseElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/policy.js';
import { readRx, run as runLedger } from '../../../kit/elan-ledger/rx.js';
import { ownerBodyResolverFrom, readPrescriptionMailPolicy, unansweredRows } from '../../../kit/mail-door/prescription-mail.js';
import { loadOwnerBodyPolicy, type OwnerBodyFacts } from '../../../kit/owner-body/index.js';
import { foldTable, type CouncilRx, type SignalVerdict } from '../../../kit/pipeline-council/index.js';
import { councilHome, loadCouncil, runCouncilNode, type Io } from '../../../kit/pipeline-council/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-COS-BODY-RX-LIFECYCLE-PROOF',
  title: 'Overdue COS prescriptions reach an acting body, keep minutes prescribed non-empty, or close on recovery',
  async run(ctx) {
    const now = Date.parse('2026-12-18T13:25:00.000Z') + ctx.seed * 60_000;
    const loaded = loadCouncil();
    const sig = loaded.policy.signals.find(s => s.id === 'review_tick_health');
    if (!sig) return simWorldFailure('missing review signal', 'the shipped council policy must declare review_tick_health');
    const facts: OwnerBodyFacts = {
      act: a => a === 'REVIEW-LOOP' || a === 'RUN-DOCTOR' ? 'act' : a === 'COS' ? 'observe-only' : 'not-a-loop',
      ticking: a => a === 'RUN-DOCTOR',
      deputy: a => a === 'REVIEW-LOOP' ? 'RUN-DOCTOR' : null,
      up: () => null,
    };
    const resolver: NonNullable<Io['actingBody']> = (root, time, seats) => owner => {
      const live = liveOwnerLiveness(root, time, facts);
      const { resolved } = resolveLiveOwnerBody(owner, live, { exclude: seats });
      return { body: resolved.resolved_body, proxy: resolved.proxy === true, why: resolved.why };
    };
    const overdue = new Date(now - 26 * 3_600_000).toISOString();
    const initial: CouncilRx = { id: 'review_tick_health@legacy', stage: sig.stage, signal: sig.id, domain: sig.domain,
      owner: 'REVIEW-LOOP', action: sig.action, step: 0, holder: 'REVIEW-LOOP', holds: 0,
      opened: overdue, due: overdue, depth0: 30, depthLast: 30, status: 'open', history: [{ at: overdue, event: 'open' }] };
    const verdict = (red: boolean): SignalVerdict => ({ id: sig.id, stage: sig.stage, domain: sig.domain, red, values: [red ? 30 : 0], depth: red ? 30 : -1 });
    const table = (red: boolean) => foldTable(loaded.policy, [verdict(red)], loaded.owners);

    // 1. Council review -> prescribe -> minutes on 26h overdue review_tick_health Rx:
    //    hands off to acting RUN-DOCTOR (not observe-only COS), minutes keeps prescribed non-empty and owner=RUN-DOCTOR,
    //    replay does not duplicate handoff, and recovery verifies the Rx.
    async function exercise(label: string, mutate: boolean) {
      const root = join(ctx.universeRoot, `${label}-${ctx.seed}`);
      const home = councilHome(root); mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'state.json'), JSON.stringify({ rx: [initial], notices: {} }));
      const posts: Array<{ key: string; to: string }> = [];
      const io: Io = { now: () => now, readSources: async () => ({}), capacity: () => [],
        post: (_root, key, to) => posts.push({ key, to }), ...(mutate ? {} : { actingBody: resolver }) };
      const gatherOf = (clock: number, red: boolean) => ({ at: clock, verdicts: [verdict(red)], table: table(red), unreadable: [], pipeline: null });
      const invoke = (operation: string, clock: number, red: boolean, outputs: Record<string, Record<string, unknown>> = {}) =>
        runCouncilNode({ nodeInput: { operation }, input: { vars: { stateRoot: root } },
          outputs: { gather: gatherOf(clock, red), ...outputs } }, io, loaded);
      const rev = await invoke('review', now, true);
      const state = () => JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as { rx: CouncilRx[] };
      const handoff = state().rx[0]!;
      const rows = readFileSync(join(home, 'rx.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const valid = handoff.status === 'open' && handoff.holder === 'RUN-DOCTOR' && rows.at(-1)?.actor === 'RUN-DOCTOR'
        && posts.length === 1 && posts[0]?.to === 'RUN-DOCTOR';
      if (mutate) return { valid, holder: handoff.holder, prescribed: '', owner: '' };
      if (!valid) return { valid, holder: handoff.holder, prescribed: '', owner: '' };

      const pres = await invoke('prescribe', now, true, { review: rev });
      const mins: Record<string, unknown> = { ...await invoke('minutes', now, true, { review: rev, prescribe: pres }) };
      const minuteRow = JSON.parse(readFileSync(join(home, 'minutes.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { prescribed?: string; owner?: string };
      const lastTick = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as { prescribed?: string };
      if (!('prescribed' in mins) || mins.prescribed !== 'review_tick_health@legacy' || minuteRow.prescribed !== 'review_tick_health@legacy'
        || lastTick.prescribed !== 'review_tick_health@legacy' || minuteRow.owner !== 'RUN-DOCTOR') {
        return { valid: false, holder: handoff.holder, prescribed: String(minuteRow.prescribed ?? ''), owner: String(minuteRow.owner ?? '') };
      }

      await invoke('review', now, true); // replay before the renewed deadline must not duplicate the handoff
      if (posts.length !== 1 || state().rx[0]!.history.filter(x => x.event === 'handoff').length !== 1) {
        return { valid: false, holder: 'duplicate', prescribed: minuteRow.prescribed, owner: minuteRow.owner };
      }
      await invoke('review', Date.parse(handoff.due), false);
      if (state().rx[0]!.status !== 'verified') {
        return { valid: false, holder: 'not verified', prescribed: minuteRow.prescribed, owner: minuteRow.owner };
      }
      return { valid: true, holder: handoff.holder, prescribed: minuteRow.prescribed, owner: minuteRow.owner };
    }
    const good = await exercise('real', false);
    if (!good.valid) return simWorldFailure('overdue review Rx did not reach an acting body or keep minutes prescribed', JSON.stringify(good));
    const mutant = await exercise('mutation-no-body-resolution', true);
    if (mutant.valid || mutant.holder !== 'COS') return simWorldFailure('mutation escaped detection', JSON.stringify(mutant));

    // 2. Shared OP ledger (cos/prescriptions.jsonl): 26h overdue greens_per_hour Rx
    //    - at exact due boundary: 0 transitions
    //    - past due & still red: liveness skips observe-only COS -> acting RUN-DOCTOR (step 2), idempotent on replay
    //    - recovered (>= 10): closes as verified exactly once
    const root = join(ctx.universeRoot, `ledger-${ctx.seed}`), policy = loadElanLedgerPolicy();
    const liveness = liveOwnerLiveness(root, new Date(now), facts);
    const file = rxPath(root, 'op', {}, policy); mkdirSync(join(root, 'cos'), { recursive: true });
    writeFileSync(file, JSON.stringify({ kind: 'rx', id: 'greens_per_hour@legacy', elan: 'DOCTOR', kpi: 'greens_per_hour', symptom: 'slow greens',
      actor: 'REVIEW-LOOP', door: 'review.tick', due: overdue, verify: 'greens_per_hour >= 10', succession: ['COS', 'RUN-DOCTOR', 'OP'], step: 0, status: 'open', at: overdue }) + '\n');

    const atExactDue = await runLedger({ universeRoot: root, family: 'op', now: new Date(overdue), triage: [], read: k => k === 'greens_per_hour' ? 2 : null, policy, liveness });
    if (atExactDue.steps.length !== 0) return simWorldFailure('exact due boundary escalated early', JSON.stringify(atExactDue.steps));

    const redSweep = await runLedger({ universeRoot: root, family: 'op', now: new Date(now), triage: [], read: k => k === 'greens_per_hour' ? 2 : null, policy, liveness });
    const redReplay = await runLedger({ universeRoot: root, family: 'op', now: new Date(now), triage: [], read: k => k === 'greens_per_hour' ? 2 : null, policy, liveness });
    const handedRow = readRx(file)[0];
    if (redSweep.steps.length !== 1 || redSweep.steps[0]?.to !== 'handoff' || handedRow?.actor !== 'RUN-DOCTOR' || handedRow.step !== 2 || redReplay.steps.length !== 0) {
      return simWorldFailure('overdue greens_per_hour Rx did not skip COS to acting RUN-DOCTOR once', JSON.stringify({ first: redSweep.steps, replay: redReplay.steps, row: handedRow }));
    }

    const recoverArgs = { universeRoot: root, family: 'op', now: new Date(now + 60_000), triage: [], read: (k: string) => k === 'greens_per_hour' ? 12 : null, policy, liveness };
    const verifiedFirst = await runLedger(recoverArgs);
    const verifiedAgain = await runLedger(recoverArgs);
    if (verifiedFirst.steps.length !== 1 || verifiedFirst.steps[0]?.to !== 'verified' || verifiedAgain.steps.length !== 0 || readRx(file)[0]?.status !== 'verified') {
      return simWorldFailure('recovered throughput Rx did not close exactly once', JSON.stringify({ first: verifiedFirst.steps, again: verifiedAgain.steps }));
    }

    // 3. Policy rx.no_reader parsing & fail-closed validation + all-dead succession escalation boundary (E1)
    const rawPolicy = parseYaml(readFileSync(ELAN_LEDGER_POLICY_PATH, 'utf8')) as { rx: Record<string, unknown> };
    const noReaderPolicy = parseElanLedgerPolicy({ ...rawPolicy, rx: { ...rawPolicy.rx, no_reader: ['COS'] } });
    if (JSON.stringify(noReaderPolicy.rx.noReader) !== JSON.stringify(['COS'])) {
      return simWorldFailure('parseElanLedgerPolicy dropped rx.no_reader', JSON.stringify(noReaderPolicy.rx));
    }
    let badNoReaderThrew = false;
    try { parseElanLedgerPolicy({ ...rawPolicy, rx: { ...rawPolicy.rx, no_reader: [123] } }); } catch { badNoReaderThrew = true; }
    if (!badNoReaderThrew) return simWorldFailure('malformed rx.no_reader did not fail closed', 'expected parseElanLedgerPolicy to throw');

    const deadRoot = join(ctx.universeRoot, `dead-chain-${ctx.seed}`);
    const deadFile = rxPath(deadRoot, 'op', {}, noReaderPolicy); mkdirSync(join(deadRoot, 'cos'), { recursive: true });
    writeFileSync(deadFile, JSON.stringify({ kind: 'rx', id: 'greens_per_hour@dead-chain', elan: 'DOCTOR', kpi: 'greens_per_hour', symptom: 'slow greens',
      actor: 'REVIEW-LOOP', door: 'review.tick', due: overdue, verify: 'greens_per_hour >= 10', succession: ['COS', 'REVIEW-LOOP'], step: 0, status: 'open', at: overdue }) + '\n');
    const deadSweep = await runLedger({ universeRoot: deadRoot, family: 'op', now: new Date(now), triage: [], read: () => null, policy: noReaderPolicy, liveness });
    const deadRow = readRx(deadFile)[0];
    if (deadSweep.steps.length !== 1 || deadSweep.steps[0]?.to !== 'escalated' || deadRow?.status !== 'escalated') {
      return simWorldFailure('dead succession chain did not escalate', JSON.stringify({ steps: deadSweep.steps, row: deadRow }));
    }

    // 4. Prescription mail overdue reassignment boundary (E1): empty -> [], silent REVIEW-LOOP -> acting RUN-DOCTOR (not echoed to OP)
    const mailPolicy = readPrescriptionMailPolicy();
    if (!mailPolicy) return simWorldFailure('missing prescription-mail policy', 'expected shipped prescription-mail.yaml to parse');
    const mailResolver = ownerBodyResolverFrom(facts, loadOwnerBodyPolicy());
    if (unansweredRows([], mailPolicy, 'COS', new Date(now), undefined, mailResolver).length !== 0) {
      return simWorldFailure('empty asks produced rows', 'expected []');
    }
    const reassigned = unansweredRows([{
      id: 9001 + ctx.seed, from: 'OP', to: 'REVIEW-LOOP', deadlineAt: overdue, createdAt: overdue,
      body: 'Recover review_tick_health and greens_per_hour',
    }], mailPolicy, 'COS', new Date(now), undefined, mailResolver);
    if (reassigned.length !== 1 || reassigned[0]?.to !== 'RUN-DOCTOR' || reassigned[0]?.reassigned?.to !== 'RUN-DOCTOR') {
      return simWorldFailure('overdue prescription mail did not reassign to acting body', JSON.stringify(reassigned));
    }

    ctx.recorder.event('cos.body-rx.lifecycle', {
      seed: ctx.seed,
      handoff: good.holder,
      prescribed: good.prescribed,
      ledgerHandoff: handedRow.actor,
      recovered: readRx(file)[0]?.status,
      deadChain: deadRow.status,
      mailReassignedTo: reassigned[0].to,
      mutant: mutant.holder,
    });
    return { ok: true };
  },
}];
