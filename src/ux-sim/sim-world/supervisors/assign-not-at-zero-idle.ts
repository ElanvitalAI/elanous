import { liveStewardAssign } from '../../../resource-opt/steward-live.js';
import { createSteward, type StewardAssignResult } from '../../../resource-opt/steward.js';
import { buildMatchingTable, type MatchingTable } from '../../../resource-opt/matching-table.js';
import { createResourceOptScheduler } from '../../../resource-opt/scheduler.js';
import { createAssignmentGate } from '../../../resource-opt/assignment-gate.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { OWNER_IDLE_WAKE_MS } from '../../../seat/hand-pool.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASSIGN-NOT-AT-ZERO-IDLE', title: 'Fresh owner idle check at the resource steward',
  async run(ctx) {
    const legacyFailures: string[] = [];
    const row = { id: 'RO-1', kind: 'assign' as const, seat: 'HAND', idleMin: 20, cell: 'C', title: 'c', priority: 'P0', why: 'owner-idle' as const };
    let sent = 0;
    let panes: { seat: string; status: { state: string; since: number } }[] | null = [];
    const assign = liveStewardAssign('DSP', { now: () => 1_000_000, panes: async () => panes, send: async () => { sent++; return { ok: true }; } });
    panes = [{ seat: 'HAND', status: { state: 'IDLE', since: 999_000 } }];
    const short = await assign(row, '1');
    if (short.ok || !short.reason?.trim()) legacyFailures.push(`C1 short idle expected a nonempty refusal reason, observed ${short.ok ? 'success' : JSON.stringify(short.reason)}`);
    panes = null;
    const unknown = await assign(row, '1');
    panes = [{ seat: 'HAND', status: { state: 'IDLE', since: 400_000 } }];
    const idle = await assign(row, '1');
    ctx.recorder.event('owner-idle-check', { short, unknown, idle, sent });
    // The live pre-send guard wraps the shipped SeatAssign entry point, with only its external devices replaced.
    const now = 2_000_000;
    const mails: { to: string; body: string }[] = [];
    let entryCalls = 0;
    let snapshots: { seat: string; status: { state: string; since: number } }[] | null = [];
    const deps: SeatAssignDeps = {
      now: () => new Date(now), coordinators: () => ({ hq: 'DSP', spaces: [] }),
      federationSeats: () => new Set(['DSP', 'HAND', 'WORKING', 'FRESH', 'UNKNOWN']),
      findCell: () => ({ version: '1', item: { id: 'C', title: 'c', status: 'yellow', priority: 'P0', updatedAt: new Date(now).toISOString(), updatedBy: 'DSP' } as ChecklistItem }),
      writers: () => [], assign: () => ({ from: null, outcome: 'assigned' }),
      post: mail => { mails.push({ to: mail.to, body: mail.body }); return { id: mails.length }; },
      wake: async () => ({ result: 'skipped' }), pool: () => ({ hosts: ['sim'], scope: 'test', source: 'code-default' }),
    };
    const realAssign = liveStewardAssign('DSP', {
      now: () => now, panes: async () => snapshots,
      send: async (r, version) => {
        entryCalls++;
        const result = await seatAssign({ seat: r.seat, cellId: r.cell, actor: 'DSP', version, caller: 'resource-steward', why: `[steward ${r.id}] ${r.priority} ${r.why}` }, deps);
        return result.ok ? { ok: true } : { ok: false, code: result.code, reason: result.reason };
      },
    });
    // C1: observe each delivery count independently, including a recorded reason for an unmeasurable hand.
    snapshots = [{ seat: 'HAND', status: { state: 'IDLE', since: now - OWNER_IDLE_WAKE_MS + 1 } }];
    const cShort = await realAssign(row, '1');
    if (cShort.ok || cShort.code !== 'owner-idle-too-short' || mails.length !== 0) legacyFailures.push(`C1 below minimum expected refusal and 0 mails, observed ${mails.length} mails and result ${JSON.stringify(cShort)}`);
    snapshots = null;
    const cUnknown = await realAssign(row, '1');
    if (cUnknown.ok || cUnknown.code !== 'owner-idle-unmeasured' || !cUnknown.reason || mails.length !== 0) legacyFailures.push(`C1 unmeasured expected refusal with reason and 0 mails, observed ${mails.length} mails and result ${JSON.stringify(cUnknown)}`);
    snapshots = [{ seat: 'HAND', status: { state: 'IDLE', since: now - OWNER_IDLE_WAKE_MS - 60_000 } }];
    const cIdle = await realAssign(row, '1');
    if (!cIdle.ok || Number(mails.length) !== 1 || mails[0]?.to !== 'HAND' || entryCalls !== 1) legacyFailures.push(`C1 genuinely idle expected 1 SeatAssign mail to HAND, observed ${JSON.stringify({ cIdle, mails, entryCalls })}`);
    // E1: the exact boundary is accepted, not merely a comfortably idle hand.
    mails.length = 0; entryCalls = 0;
    snapshots = [{ seat: 'HAND', status: { state: 'IDLE', since: now - OWNER_IDLE_WAKE_MS } }];
    const edge = await realAssign(row, '1');
    if (!edge.ok || mails.length !== 1 || mails[0]?.to !== 'HAND' || !mails[0]?.body.includes('P0 owner-idle') || entryCalls !== 1) legacyFailures.push(`E1 minimum idle expected 1 P0 owner-idle SeatAssign mail to HAND, observed ${mails.length} mails and ${entryCalls} SeatAssign calls with result ${JSON.stringify(edge)}`);
    // U1: one event considers three candidate hands; fresh pane state, not the stale row idleMin, decides each.
    mails.length = 0; entryCalls = 0;
    snapshots = [{ seat: 'WORKING', status: { state: 'WORKING', since: now } }, { seat: 'FRESH', status: { state: 'IDLE', since: now - 60_000 } }];
    const candidateRows = ['WORKING', 'FRESH', 'UNKNOWN'].map(seat => ({ ...row, seat }));
    const results = new Map<string, StewardAssignResult>();
    const steward = createSteward({
      now: () => now,
      build: async refused => ({ at: now, version: '1', hqSeat: 'DSP', rows: candidateRows.filter(r => !refused.some(x => x.cell === r.cell && (!x.seat || x.seat === r.seat))), summary: {} as MatchingTable['summary'], unmeasured: [] }),
      assign: async (r, version) => { const result = await realAssign(r, version); results.set(r.seat, result); return result; },
    });
    const outcome = await steward.run('P0 owner-idle');
    const working = results.get('WORKING');
    const fresh = results.get('FRESH');
    const unmeasured = results.get('UNKNOWN');
    ctx.recorder.event('owner-idle-real-seat-assign', { working, fresh, unmeasured, mails, entryCalls });
    if (!working || working.ok || working.code !== 'owner-idle-too-short' || mails.some(m => m.to === 'WORKING')) legacyFailures.push(`U1 working 0 minutes expected 0 mails and too-short refusal, observed ${mails.filter(m => m.to === 'WORKING').length} mails and result ${JSON.stringify(working)}`);
    if (!fresh || fresh.ok || fresh.code !== 'owner-idle-too-short' || mails.some(m => m.to === 'FRESH')) legacyFailures.push(`U1 fresh 1 minute expected 0 mails and too-short refusal, observed ${mails.filter(m => m.to === 'FRESH').length} mails and result ${JSON.stringify(fresh)}`);
    if (!unmeasured || unmeasured.ok || unmeasured.code !== 'owner-idle-unmeasured' || !unmeasured.reason || mails.some(m => m.to === 'UNKNOWN') || mails.length !== 0 || entryCalls !== 0) legacyFailures.push(`U1 unmeasured expected 0 mails with reason and no SeatAssign invocation, observed ${mails.length} mails and ${entryCalls} SeatAssign calls with result ${JSON.stringify(unmeasured)}`);
    if (results.size !== 3 || outcome.assigned.length !== 0) legacyFailures.push(`U1 expected 3 candidates evaluated and 0 assigned, observed ${results.size} evaluated and ${outcome.assigned.length} assigned`);
    // The exported scheduler tick is the same entry used by the TUI. The old matching snapshot is
    // deliberately stale; the live pane device supplies the new observation at assignment time.
    async function tick(live: typeof snapshots) {
      const tickNow = 20_000_000;
      const tickMails: string[] = [];
      const events: { event: string; data: Record<string, unknown> }[] = [];
      const prompts: string[] = [];
      const startTurn = (text: string) => { prompts.push(text); return { opened: true as const, turnId: 'sim-turn' }; };
      const gate = createAssignmentGate({ now: () => tickNow, startTurnIfIdle: startTurn, write: () => {} });
      const liveAssign = liveStewardAssign('DSP', {
        now: () => tickNow, panes: async () => live,
        send: async (r, version) => {
          const result = await seatAssign({ seat: r.seat, cellId: r.cell, actor: 'DSP', version, caller: 'resource-steward', why: `[steward ${r.id}] ${r.priority} ${r.why}` }, {
            ...deps, now: () => new Date(tickNow), post: mail => { tickMails.push(mail.to); return { id: tickMails.length }; },
          });
          return result.ok ? { ok: true } : { ok: false, code: result.code, reason: result.reason };
        },
      });
      const build = async (refused: ReadonlyArray<{ cell: string; seat?: string }>) => buildMatchingTable({
        now: tickNow, version: '1', hqSeat: 'DSP', refused,
        panes: [{ seat: 'HAND', state: 'IDLE', since: tickNow - 20 * 60_000 }],
        cells: [{ id: 'C', title: 'c', status: 'yellow', priority: 'P0', owner: 'HAND', updatedAt: new Date(tickNow - 3 * 60 * 60_000).toISOString() }],
        prs: [], greenLanes: [], judgeQueue: [],
      });
      const tickSteward = createSteward({ now: () => tickNow, build, assign: liveAssign, log: (event, data) => events.push({ event, data }) });
      const scheduler = createResourceOptScheduler({ now: () => tickNow, gate, steward: tickSteward, gather: () => build([]), startTurnIfIdle: startTurn, log: (event, data) => events.push({ event, data }) });
      await scheduler.runNow('synthetic owner idle event');
      scheduler.dispose();
      return { tickMails, events, prompts, gate: gate.active() };
    }
    const eventNow = 20_000_000;
    const eShort = await tick([{ seat: 'HAND', status: { state: 'IDLE', since: eventNow - OWNER_IDLE_WAKE_MS + 1 } }]);
    const eRefusal = eShort.events.find(e => e.event === 'steward-refused');
    if (eShort.tickMails.length !== 0 || eRefusal?.data.code !== 'owner-idle-too-short' || typeof eRefusal.data.reason !== 'string' || !eRefusal.data.reason.trim() || !eShort.prompts[0]?.includes(eRefusal.data.reason) || !eShort.gate) legacyFailures.push(`E1 below minimum expected 0 mails and a reason in the scheduler prompt, observed ${eShort.tickMails.length} mails and reason-in-prompt ${!!(typeof eRefusal?.data.reason === 'string' && eRefusal.data.reason.trim() && eShort.prompts[0]?.includes(eRefusal.data.reason))} with code ${String(eRefusal?.data.code)} and gate ${!!eShort.gate}`);
    const uShort = await tick([{ seat: 'HAND', status: { state: 'IDLE', since: eventNow - OWNER_IDLE_WAKE_MS + 1 } }]);
    const uRefusal = uShort.events.find(e => e.event === 'steward-refused');
    if (uShort.tickMails.length !== 0 || uRefusal?.data.code !== 'owner-idle-too-short' || typeof uRefusal.data.reason !== 'string' || !uRefusal.data.reason.trim() || !uShort.events.some(e => e.event === 'turn-opened') || !uShort.prompts[0]?.includes(uRefusal.data.reason)) legacyFailures.push(`U1 short idle tick expected 0 mails and a scheduler refusal with reason, observed ${uShort.tickMails.length} mails, code ${String(uRefusal?.data.code)}, reason-in-prompt ${!!(typeof uRefusal?.data.reason === 'string' && uRefusal.data.reason.trim() && uShort.prompts[0]?.includes(uRefusal.data.reason))}, turn-opened ${uShort.events.some(e => e.event === 'turn-opened')}`);
    const uUnknown = await tick(null);
    const uUnknownRefusal = uUnknown.events.find(e => e.event === 'steward-refused');
    if (uUnknown.tickMails.length !== 0 || uUnknownRefusal?.data.code !== 'owner-idle-unmeasured' || typeof uUnknownRefusal.data.reason !== 'string' || !uUnknownRefusal.data.reason.trim() || !uUnknown.events.some(e => e.event === 'turn-opened') || !uUnknown.prompts[0]?.includes(uUnknownRefusal.data.reason)) legacyFailures.push(`U1 unmeasured tick expected 0 mails and a scheduler refusal with reason, observed ${uUnknown.tickMails.length} mails, code ${String(uUnknownRefusal?.data.code)}, reason-in-prompt ${!!(typeof uUnknownRefusal?.data.reason === 'string' && uUnknownRefusal.data.reason.trim() && uUnknown.prompts[0]?.includes(uUnknownRefusal.data.reason))}, turn-opened ${uUnknown.events.some(e => e.event === 'turn-opened')}`);
    const uIdle = await tick([{ seat: 'HAND', status: { state: 'IDLE', since: eventNow - OWNER_IDLE_WAKE_MS } }]);
    if (uIdle.tickMails.length !== 1 || uIdle.tickMails[0] !== 'HAND' || !uIdle.events.some(e => e.event === 'steward-assigned') || !uIdle.events.some(e => e.event === 'steward-resolved') || uIdle.prompts.length !== 0) legacyFailures.push(`U1 minimum idle tick expected 1 mail to HAND and scheduler resolution without a turn, observed ${uIdle.tickMails.length} mails to ${uIdle.tickMails.join(',') || 'nobody'}, assigned ${uIdle.events.some(e => e.event === 'steward-assigned')}, resolved ${uIdle.events.some(e => e.event === 'steward-resolved')}, turns ${uIdle.prompts.length}`);
    if (short.ok || short.code !== 'owner-idle-too-short' || unknown.ok || unknown.code !== 'owner-idle-unmeasured' || !unknown.reason || !idle.ok || sent !== 1)
      legacyFailures.push(`Original guard expected short/unknown refusals and 1 send, observed ${JSON.stringify({ short, unknown, idle, sent })}`);
    // Each sealed part drives its own event through the exported scheduler tick. The stale
    // matching snapshot makes the pre-send pane read, rather than the table, decisive.
    const pane = (state: string, elapsed: number) => [{ seat: 'HAND', status: { state, since: eventNow - elapsed } }];
    const cases = [
      { part: 'C1.1 short idle delivery', event: pane('IDLE', OWNER_IDLE_WAKE_MS - 1), expect: '0 mails', kind: 'count' },
      { part: 'C1.2 short idle reason', event: pane('IDLE', OWNER_IDLE_WAKE_MS - 1), expect: 'recorded reason', kind: 'reason' },
      { part: 'C1.3 unmeasured delivery', event: null, expect: '0 mails', kind: 'count' },
      { part: 'C1.4 unmeasured reason', event: null, expect: 'recorded reason', kind: 'reason' },
      { part: 'C1.5 idle delivery', event: pane('IDLE', OWNER_IDLE_WAKE_MS + 60_000), expect: '1 mail to HAND', kind: 'count' },
      { part: 'E1.1 boundary delivery', event: pane('IDLE', OWNER_IDLE_WAKE_MS), expect: '1 mail to HAND', kind: 'count' },
      { part: 'E1.2 above minimum delivery', event: pane('IDLE', OWNER_IDLE_WAKE_MS + 60_000), expect: '1 mail to HAND', kind: 'count' },
      { part: 'U1.1 working delivery', event: pane('WORKING', 0), expect: '0 mails', kind: 'count' },
      { part: 'U1.2 freshly idle delivery', event: pane('IDLE', 60_000), expect: '0 mails', kind: 'count' },
      { part: 'U1.3 unmeasured delivery', event: null, expect: '0 mails', kind: 'count' },
      { part: 'U1.4 unmeasured reason', event: null, expect: 'recorded reason', kind: 'reason' },
    ] as const;
    const failures: string[] = [];
    for (const item of cases) {
      try {
        const result = await tick(item.event);
        const refusal = result.events.find(e => e.event === 'steward-refused');
        const reason = refusal?.data.reason;
        const recorded = typeof reason === 'string' && !!reason.trim() && result.prompts.some(prompt => prompt.includes(reason));
        const count = result.tickMails.length;
        const passed = item.kind === 'reason' ? recorded : item.expect === '0 mails'
          ? count === 0 : count === 1 && result.tickMails[0] === 'HAND';
        if (!passed) failures.push(`${item.part}: expected ${item.expect}, observed ${item.kind === 'reason' ? JSON.stringify(reason ?? null) : `${count} mails to ${result.tickMails.join(',') || 'nobody'}`}`);
      } catch (error) {
        failures.push(`${item.part}: expected ${item.expect}, observed error ${String(error)}`);
      }
    }
    if (failures.length || legacyFailures.length) return simWorldFailure([...failures, ...legacyFailures].join('\u2028'));
    return { ok: true };
  },
}];
