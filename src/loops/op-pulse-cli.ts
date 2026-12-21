// `eln pulse …` — the OP pulse control surface (OP-PULSE · CEO 11-25 20:0x–20:2x).
//   status                     phase now · its rhythm row · last pulse · active burst
//   verify --window <w>        goal check: beat mails `[pulse <w>]` from OP in the msg store → goal line
//   burst plan                 pressure → per-lane scale plan + forecast (what it would scale and why) — read only
//   burst start                --goal implement|land|green --until <ISO> --scope <spaces> (--preset 2h|4h|8h | --budget-usd N)
//                              [--ceo-msg <id> --crown <id>] — state only; actuators listed in the plan
//   burst launched             --lane <lane> --id <exact id> [--host h] [--cost-usd n] — record a launch (budget-guarded)
//   burst stop                 --reason <text> — clean exit: close every recorded launch by exact id, receipt
//   burst status
//   next [--json] [--snapshot f] [--save-snapshot f]   OP next-best-action plan from state — read only (the pulse does it)
//   throughput [--json] [--snapshot f] [--save-snapshot f] [--execute]   lands/h · greens/h → binding constraint → lever
//   fast [--for <dur>] [--stop] [--by s] [--why t]     THROUGHPUT-FAST-MODE window (kit/stage-slots/fast.ts) — status without flags
//   dismiss <msgId> --why <line>                       a directive mail needs no cell (the planner stops asking)
//   enforce --since <iso> [--promise] [--tui-progress] turn-end enforcement (called by the OP TUI)
import type { Command } from 'commander';
import { join } from 'node:path';
import { pulsePaths, readPulseState, rhythmLine, rhythmRow } from './op-pulse.js';
import { BURST_LANES, exitBurst, planScale, pressures, recordLaunch, startBurst, type BurstGoal, type BurstLane, type BurstLaunch } from './op-pulse-burst.js';
import { currentPhase, loadRhythmAndBurst, readActiveBurst, verifyBeats, writeBurst } from './op-pulse-run.js';

const RHYTHM = join(import.meta.dir, '../../graphs/triggers/op-pulse.rhythm.yaml');
const seatState = () => process.env.ELANOUS_SEAT_STATE ?? join(process.env.HOME ?? '', 'elanous-hq', 'seat-state');
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function stateRoot(): Promise<string> { return (await import('../instance/resolve.js')).effectiveInstanceRoot(); }
async function paths(now = new Date()) { return pulsePaths(seatState(), await stateRoot(), day(now)); }

export function registerPulseCommands(program: Command): void {
  const pulse = program.command('pulse').description('OP structural pulse — phase · rhythm · gaps · burst (replaces the pinned standing goal)');
  pulse.command('status').option('--json').action(async (o: { json?: boolean }) => {
    const now = new Date(); const p = await paths(now);
    const { rhythm } = loadRhythmAndBurst(RHYTHM);
    const { livePulseProbes } = await import('./op-pulse-live.js');
    const phase = currentPhase(livePulseProbes(), rhythm, p, now);
    const row = rhythmRow(rhythm, phase.phase); const state = readPulseState(p.state); const burst = readActiveBurst(p.burst);
    if (o.json) { console.log(JSON.stringify({ phase, row, state, burst })); return; }
    console.log(`국면 ${phase.phase} — ${phase.evidence}\n리듬 ${rhythmLine(row)} (출처 ${row.source})\n마지막 펄스 ${state.lastPulseAt ?? '없음'} (${state.lastPhase ?? '-'})\n버스트 ${burst ? `${burst.id} ${burst.trigger} until ${burst.until}` : '없음'}`);
  });
  pulse.command('verify').requiredOption('--window <w>').action(async (o: { window: string }) => {
    const now = new Date(); const p = await paths(now);
    const { MsgStore, defaultMsgStorePath } = await import('../msg/msg-store.js');
    const store = new MsgStore(defaultMsgStorePath());
    let mails;
    const windowTime = o.window.startsWith('SYN-') ? o.window.slice('SYN-'.length) : o.window;
    try { mails = store.listCreatedBetween(new Date(Date.parse(windowTime) - 60_000).toISOString(), new Date(now.getTime() + 1000).toISOString()); } finally { store.close(); }
    const r = verifyBeats({ ledger: p.ledger, window: o.window, mails, now });
    console.log(r.ok ? `pulse ${o.window}: beats ${r.beats.map(b => `#${b.id}→${b.to}`).join(' ')} — goal met` : `pulse ${o.window}: no beat mail with [pulse ${o.window}] yet`);
    process.exitCode = r.ok ? 0 : 3;
  });
  pulse.command('next').description('OP next-best-action — the rule ladder over live state (or a saved snapshot); read only, the pulse executes')
    .option('--json').option('--snapshot <file>', 'plan from a saved state snapshot (test universe) instead of live state')
    .option('--save-snapshot <file>', 'write the live state snapshot as JSON (read only)')
    .action(async (o: { json?: boolean; snapshot?: string; saveSnapshot?: string }) => {
      const { readFileSync, writeFileSync } = await import('node:fs');
      const { planNextActions, executeNextActions, renderNextActionBlock } = await import('./op-next-action.js');
      const now = new Date();
      // OP-TURN-STATE-FIRST: the saved snapshot's one ranked blocker leads (the same line as op world · fed snapshot/kpi/analyze).
      if (!o.json && !o.snapshot) { const top = (await import('../fed-observe/fed-observe-cli.js')).savedTopBlockerLines({ now }); if (top.length) console.log(`${top.join('\n')}\n`); }
      // THROUGHPUT-CONTROLLER: the hour's binding constraint first (read only here — the pulse pulls machine levers).
      if (!o.json && !o.snapshot) console.log(`${(await (await import('./throughput-controller-live.js')).runThroughputLive({ stateRoot: await stateRoot(), seatState: seatState() }, now, 'manual')).block}\n`);
      const state = o.snapshot ? JSON.parse(readFileSync(o.snapshot, 'utf8')) as import('./op-next-action.js').NextActionState
        : await (await import('./op-next-action-live.js')).liveNextActionState({ stateRoot: await stateRoot(), seatState: seatState() }, now);
      if (o.saveSnapshot) writeFileSync(o.saveSnapshot, `${JSON.stringify(state, null, 2)}\n`);
      const plan = planNextActions(state);
      const results = await executeNextActions(plan, {}, 'manual');
      if (o.json) { console.log(JSON.stringify({ at: state.now, version: state.version, unmeasured: plan.unmeasured, goals: plan.goals, actions: plan.actions })); return; }
      console.log(renderNextActionBlock(results, plan.goals, plan.mail));
      if (plan.unmeasured.length) console.log(`\nunmeasured: ${plan.unmeasured.join(', ')}`);
    });
  pulse.command('enforce').description('Turn-end enforcement (OP TUI calls it after a pulse/idle turn): a no-op turn → the engine runs pending machine actions, OP actions become FORCED next')
    .requiredOption('--since <iso>', 'turn start').option('--origin <o>', 'turn origin', 'pulse').option('--promise', 'the turn ended on «HH:MM에 확인»')
    .option('--tui-progress', 'the TUI saw progress rows in the turn').option('--json')
    .action(async (o: { since: string; origin: string; promise?: boolean; tuiProgress?: boolean; json?: boolean }) => {
      const since = new Date(o.since);
      if (!Number.isFinite(since.getTime())) { console.error('pulse enforce: --since must be an ISO time'); process.exitCode = 2; return; }
      const { runTurnEnforce } = await import('./op-turn-enforce-run.js');
      const row = await runTurnEnforce({ stateRoot: await stateRoot(), seatState: seatState() }, { since, origin: o.origin, promise: !!o.promise, tuiProgress: !!o.tuiProgress, now: new Date() });
      console.log(o.json ? JSON.stringify(row) : `enforce ${row.noop ? 'no-op turn' : 'turn acted'} · did ${(row.did as string[]).length} · forced ${(row.forced as string[]).length}`);
    });
  pulse.command('dismiss <msgId>').description('A directive/mission mail needs no cell — record why; the next-action planner stops listing it')
    .requiredOption('--why <line>').option('--by <seat>', 'who', 'OP')
    .action(async (msgId: string, o: { why: string; by: string }) => {
      const id = Number(msgId);
      if (!Number.isInteger(id) || id <= 0) { console.error('pulse dismiss: <msgId> must be a mail id'); process.exitCode = 2; return; }
      const { appendDismissed } = await import('./op-next-action-live.js');
      appendDismissed(await stateRoot(), { msgId: id, why: o.why, by: o.by.toUpperCase(), at: new Date().toISOString() });
      console.log(`dismissed #${id} (${o.why})`);
    });
  pulse.command('throughput').description('Throughput controller — lands/h · greens/h → ONE binding constraint → its lever (read only unless --execute)')
    .option('--json').option('--snapshot <file>', 'decide from a saved snapshot (test universe / sim seed)').option('--save-snapshot <file>', 'write the live snapshot as JSON')
    .option('--execute', 'send the machine levers now (cards · deduped 6 h) and write the board line — what the pulse does')
    .action(async (o: { json?: boolean; snapshot?: string; saveSnapshot?: string; execute?: boolean }) => {
      const { readFileSync, writeFileSync } = await import('node:fs');
      const tc = await import('./throughput-controller.js');
      const live = await import('./throughput-controller-live.js');
      const roots = { stateRoot: await stateRoot(), seatState: seatState() };
      if (!o.snapshot && !o.saveSnapshot && !o.json) {
        const { block } = await live.runThroughputLive(roots, new Date(), o.execute ? 'live' : 'manual');
        console.log(block.slice(block.indexOf('\n') + 1));
        return;
      }
      const snap = o.snapshot ? JSON.parse(readFileSync(o.snapshot, 'utf8')) as import('./throughput-controller.js').ThroughputSnapshot : await live.liveThroughputSnapshot(roots, new Date());
      if (o.saveSnapshot) writeFileSync(o.saveSnapshot, `${JSON.stringify(snap, null, 2)}\n`);
      const verdict = tc.decideThroughput(snap);
      const did = await tc.executeThroughput(verdict, o.execute && !o.snapshot ? live.liveThroughputActuators(roots) : null, o.execute && !o.snapshot ? 'live' : 'manual');
      console.log(o.json ? JSON.stringify({ verdict, did }) : tc.renderThroughputBlock(verdict, did).split('\n').slice(1).join('\n'));
    });
  // THROUGHPUT-FAST-MODE (대표 12-01 «사용자가 FAST 확장을 원하면 더 공격적으로»): a time-boxed window for the stage slot allocator.
  pulse.command('fast').description('FAST window — lane room at the overload line · queue jump · no shrink unless a loss surge · ends by itself (graphs/policies/throughput-targets.yaml fast)')
    .option('--for <dur>', 'window length (90m · 2h · 1h30m) — default fast.default_window_min · capped at fast.max_window_min')
    .option('--stop', 'close the open window now').option('--by <seat>', 'who opens / closes it', 'OP').option('--why <text>', 'one line for the ledger', '')
    .option('--json')
    .action(async (o: { for?: string; stop?: boolean; by: string; why: string; json?: boolean }) => {
      const f = await import('../kit/stage-slots/fast.js');
      const { liveFastPolicy } = await import('../kit/stage-slots/live.js');
      const { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const root = elanousStateRoot(); const now = new Date();
      if (o.stop) {
        const closed = f.closeFast(root, 'stop', o.by.toUpperCase(), now);
        const pl = await import('../kit/op-phase/live.js'); const ph = await import('../kit/op-phase/index.js');
        const pp = pl.livePhasePolicy();
        const cur = pl.liveActive(root, now.getTime()).active;
        if (cur.fast) { const r = ph.decideSet({ phase: pp.defaultPhase, budgets: {}, by: o.by.toUpperCase(), why: o.why || 'eln pulse fast --stop' }, pp, pl.standingTargets(), pl.liveCaps(pp), now, pl.liveDeciderTargets(root)); if (r.ok) pl.appendRow(root, r.row); }
        console.log(closed || cur.fast ? `FAST 닫음 (${o.by.toUpperCase()}) — 국면 ${pp.defaultPhase} · 보통 규칙으로 복귀` : 'FAST 창 없음');
        return;
      }
      if (o.for === undefined && !o.why) {
        const s = f.activeFast(f.readFastState(root), now.getTime()) ?? (await import('../kit/op-phase/live.js')).liveFastFromPhase(root, now.getTime());
        if (o.json) { console.log(JSON.stringify({ fast: s, ledger: f.fastLedgerPath(root) })); return; }
        console.log(s ? `FAST 열림 ~${s.until} (${s.by}${s.why ? ` · ${s.why}` : ''}) · 원장 ${f.fastLedgerPath(root)}` : `FAST 없음 · 열기: eln pulse fast --for 2h --why "<한 줄>"`);
        return;
      }
      const forMin = o.for === undefined ? null : f.parseWindowMin(o.for);
      if (o.for !== undefined && forMin === null) { console.error(`pulse fast: --for ${o.for} — use 90m · 2h · 1h30m`); process.exitCode = 2; return; }
      // OP-PHASE-LEDGER: FAST is absorbed into the phase — opening FAST = `eln phase set ACCEL` (one desired row · every subscriber converges)
      const ph = await import('../kit/op-phase/index.js');
      const pl = await import('../kit/op-phase/live.js');
      const policy = liveFastPolicy();
      const pp = pl.livePhasePolicy();
      const untilMs = now.getTime() + (forMin ?? policy.defaultWindowMin) * 60_000;
      const r = ph.decideSet({ phase: 'ACCEL', budgets: {}, untilMs, by: o.by.toUpperCase(), why: o.why || 'eln pulse fast' }, pp, pl.standingTargets(), pl.liveCaps(pp), now, pl.liveDeciderTargets(root)); // PHASE-TARGET-CARRY
      if (!r.ok) { console.error(`pulse fast → phase ACCEL 거부: ${r.error}`); if (r.row) pl.appendRow(root, r.row); process.exitCode = 1; return; }
      const committed = pl.appendRow(root, r.row, 'renew');
      const kept = committed.until !== r.row.until;
      const line = `${kept ? 'Shortening refused. ' : ''}FAST = Phase ACCEL ~${committed.until} (${committed.by})${r.clamped ? ' · clamped to phase limit' : ''} · supervisors update on the next tick · eln phase show`;
      console.log(o.json ? JSON.stringify({ kept, phase: committed, line }) : line);
    });
  const burst = pulse.command('burst').description('Pressure-driven elastic mode (local first · front-to-back · anticipate)');
  burst.command('plan').option('--json').action(async (o: { json?: boolean }) => {
    const now = new Date(); const p = await paths(now);
    const { rhythm, burst: cfg } = loadRhythmAndBurst(RHYTHM);
    const { livePulseProbes } = await import('./op-pulse-live.js');
    const probes = livePulseProbes();
    const { measure, extra } = await probes.measure(now);
    const active = readActiveBurst(p.burst);
    const row = rhythmRow(rhythm, active ? 'burst' : currentPhase(probes, rhythm, p, now).phase);
    const { liveBurstActuatorPolicy, executedLevels } = await import('./op-pulse-burst-actuate.js');
    const actPolicy = liveBurstActuatorPolicy(); const pt = actPolicy.pressureTargets;
    const press = pressures({ targetGapRatio: measure.landedPerH && row.targets.landedPerH ? row.targets.landedPerH / Math.max(0.1, measure.landedPerH) : null,
      readyBacklog: extra.readyBacklog, hands: measure.spaces.reduce((n, s) => n + (s.hands ?? 0), 0) || null, readyPerHand: row.targets.readyPerHand ?? pt.readyPerHandDefault,
      judgeWaitMin: measure.judgeWaitMedianMin, judgeWaitTargetMin: row.targets.judgeWaitMedianMin ?? pt.judgeWaitMinDefault, judgeQueue: measure.judgeQueue,
      gateWaitMin: extra.gateWaitMin, gateWaitTargetMin: pt.gateWaitMin, reviewWaitMin: extra.reviewWaitMin, reviewWaitTargetMin: pt.reviewWaitMin, landQueue: extra.landQueue, landQueueTarget: pt.landQueue, hoursToDeadline: null });
    const plan = planScale({ levels: active ? executedLevels(active) : {}, lastChangeAt: active?.lastChangeAt ?? {}, pressures: press, now, config: cfg, spentUsd: active?.spentUsd ?? 0,
      budgetUsd: active?.budgetUsd ?? Infinity, cloudApprovedUsd: active?.cloudApprovedUsd ?? 0, hoursLeft: active ? (Date.parse(active.until) - now.getTime()) / 3_600_000 : 4,
      forecastMisses: true, ...(active?.allIn ? { allIn: true } : {}), ...(extra.hosts ? { hosts: extra.hosts } : {}) });
    if (o.json) { console.log(JSON.stringify({ pressures: press, plan })); return; }
    for (const x of press) console.log(`압력 ${x.lane.padEnd(7)} ${x.pressure ?? '?'} · ${x.why}`);
    console.log(plan.length ? plan.map(d => `→ ${d.lane}: ${d.from} → ${d.to}${d.blocked ? ` (막힘 ${d.blocked})` : ''} · ${d.why}`).join('\n') : '→ 확장 없음 (압력 목표 안)');
    // The door table is the policy file — never a hand-written «wired» claim (11-28: this line said wired while nothing ran).
    console.log(`doors (graphs/policies/burst-actuators.yaml · the live pulse executes): ${BURST_LANES.map(l => `${l} = ${actPolicy.lanes[l].door === 'none' ? '미배선' : actPolicy.lanes[l].door}`).join(' · ')}`);
  });
  burst.command('start').requiredOption('--goal <g>', 'implement | land | green').requiredOption('--until <iso>').option('--scope <spaces>', 'comma list of spaces/cells', 'ALL')
    .option('--preset <p>', '2h | 4h | 8h').option('--budget-usd <n>').option('--by <seat>', 'who declares it', 'OP').option('--ceo-msg <id>').option('--crown <id>')
    .action(async (o: { goal: string; until: string; scope: string; preset?: string; budgetUsd?: string; by: string; ceoMsg?: string; crown?: string }) => {
      try {
        if (!['implement', 'land', 'green'].includes(o.goal)) throw new Error('--goal must be implement | land | green');
        const now = new Date(); const p = await paths(now);
        const { burst: cfg } = loadRhythmAndBurst(RHYTHM);
        const preset = o.preset ? cfg.presets.find(x => x.name === o.preset) ?? (() => { throw new Error(`unknown preset ${o.preset}`); })() : null;
        const state = startBurst({ goal: o.goal as BurstGoal, until: o.until, scope: o.scope.split(',').map(s => s.trim()).filter(Boolean), by: o.by, now, preset,
          ...(o.budgetUsd !== undefined ? { budgetUsd: Number(o.budgetUsd) } : {}), trigger: o.ceoMsg ? 'ceo-urgent' : `manual:${o.by}`,
          ...(o.ceoMsg ? { ceoLine: { msgId: Number(o.ceoMsg), crownDirective: o.crown ?? '?' } } : {}) }, readActiveBurst(p.burst));
        writeBurst(p.burst, state);
        console.log(`burst ${state.id} started · ${state.goal} · until ${state.until} · budget $${state.budgetUsd} · targets ${JSON.stringify(state.targets ?? {})} · running 0 — the next burst pulse launches through the lane doors (eln pulse burst plan); a hand-made launch: eln pulse burst launched --lane <lane> --id <exact id>`);
      } catch (e) { console.error(`pulse burst start: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 2; }
    });
  burst.command('launched').requiredOption('--lane <lane>').requiredOption('--id <id>').option('--host <h>').option('--cost-usd <n>', 'estimated cost', '0')
    .action(async (o: { lane: string; id: string; host?: string; costUsd: string }) => {
      try {
        if (!BURST_LANES.includes(o.lane as BurstLane)) throw new Error(`--lane must be one of ${BURST_LANES.join(', ')}`);
        const now = new Date(); const p = await paths(now);
        const active = readActiveBurst(p.burst); if (!active) throw new Error('no active burst');
        writeBurst(p.burst, recordLaunch(active, { lane: o.lane as BurstLane, id: o.id, ...(o.host ? { host: o.host } : {}) }, now, Number(o.costUsd)));
        console.log(`recorded ${o.lane} ${o.id}`);
      } catch (e) { console.error(`pulse burst launched: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 2; }
    });
  burst.command('stop').option('--reason <text>', 'why', 'manual').action(async (o: { reason: string }) => {
    const now = new Date(); const p = await paths(now);
    const active = readActiveBurst(p.burst);
    if (!active) { console.log('no active burst'); return; }
    const { appendPulseLedger } = await import('./op-pulse.js');
    const { state, receipt } = await exitBurst(active, { now, reason: o.reason, closer: (await import('./op-pulse-live.js')).liveBurstCloser, landedNow: null, greenNow: null });
    writeBurst(p.burst, state); appendPulseLedger(p.burstLedger, { ...receipt });
    console.log(`burst ${receipt.id} exited (${receipt.reason}) · launched ${receipt.launched} · closed ${receipt.closed}${receipt.closeFailed.length ? ` · close failed: ${receipt.closeFailed.map(f => `${f.lane} ${f.id}`).join(', ')}` : ''} · $${receipt.costUsd} · ${receipt.minutes}m${receipt.ceoLine ? ` · CEO #${receipt.ceoLine.msgId}` : ''}`);
  });
  burst.command('status').action(async () => {
    const p = await paths(); const b = readActiveBurst(p.burst);
    console.log(b ? JSON.stringify(b, null, 2) : 'no active burst');
  });
}
