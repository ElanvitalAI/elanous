// GUARDIAN-REVIEWS-EVERY-MACHINE — the shipped review step (src/guardian/machine-review.ts runMachineReview) over a real world ledger
// in a temp state root: synthetic pulses every 10 min for six hours, synthetic conductor and gate desk event files, real tag writes.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { machineReviewPolicy, runMachineReview, type MachineReviewRow, type MachineReviewState } from '../../../guardian/machine-review.js';
import { reviewMachines, type MachineReviewInput, type MachineReviewState as HostPoolReviewState, type ReviewSample } from '../../../guardian/host-pools.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario as MainSimWorldScenario } from '../types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly (SimWorldScenario & MainSimWorldScenario)[] = [{
  id: 'GUARDIAN-REVIEWS-EVERY-MACHINE', title: 'The guardian reviews every machine, acts on the safe decisions and takes back what slowed checks',
  async run(ctx) {
    const root = mkdtempSync('/tmp/machine-review-scene-');
    try {
      const schema = loadHostTagSchema();
      const by = schema.guardianWriters[0]!;
      const ledgerPath = resourceLedgerPath(root);
      mkdirSync(dirname(ledgerPath), { recursive: true });
      const policy = machineReviewPolicy(root);
      const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
      check(policy.reviewEveryMin === 120 && policy.eventsTailMb > 0, `policy ${JSON.stringify(policy)}`);
      let now = new Date(Date.UTC(2026, 11, 27, 0, 0) + ctx.seed * 60_000);
      // Ten machines: local with a special role (two idle, one busy, two that leave), a local test machine, a laptop with no fleet role,
      // spots (idle, working), one fixed.
      const tags: Record<string, string[]> = {
        'local-slow': ['role:gate'], 'local-lend': ['role:gate'], 'local-busy': ['role:gate'], 'local-leaves': ['role:gate'], 'local-late': ['role:gate'],
        'local-test': ['role:test'], laptop: [],
        'spot-idle': ['role:hand', 'billing:spot'], 'spot-works': ['role:hand', 'billing:spot'], 'fixed-idle': ['role:hand', 'billing:ondemand'],
      };
      const names = Object.keys(tags);
      const load: Record<string, number> = Object.fromEntries(names.map(n => [n, n === 'local-busy' ? 30 : 3]));
      for (const host of names) {
        const r = writeHost({ op: 'add', host, by, reason: 'scene setup', addTags: tags[host], health: 'ready' }, { now, schema, ledgerPath });
        if (r.result !== 'applied') throw new Error(`${host}: ${r.why}`);
      }
      const row = (host: string) => hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, host);
      const has = (host: string, tag: string) => !!row(host)?.tags.includes(tag);
      let factReads = 0, leaveOnRead = 0, leaveOnWrite = '';
      const facts = (): HostFact[] => {
        factReads++;
        if (leaveOnRead && factReads === leaveOnRead) writeHost({ op: 'rm', host: 'local-leaves', by, reason: 'scene: the machine disappears during the review' }, { now, schema, ledgerPath });
        return names.flatMap(host => {
          const r = row(host); if (!r?.registered || r.state !== 'active') return [];
          const paid = r.tags.some(t => t === 'billing:spot' || t === 'billing:ondemand');
          return [{ host, tags: r.tags, roles: r.roles ?? r.tags.filter(t => t.startsWith('role:')).map(t => t.slice(5)), guardian: r.guardian, registryHealth: r.health, state: r.state,
            load1: load[host], ncpu: 32, paid, preemptible: r.tags.includes('billing:spot'), paidApproved: paid, hq: false, health: 'healthy', priority: 1, note: `scene role of ${host}`, source: 'ledger' } as HostFact];
        });
      };
      const reasons: string[] = [], cards: string[] = [], loans: unknown[] = [];
      const fleetEvents = join(root, 'loop-agents/fleet-conductor/events.jsonl'), deskEvents = join(root, 'gate-desk/events.jsonl');
      for (const f of [fleetEvents, deskEvents]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, ''); }
      mkdirSync(join(root, 'loop-agents/guardian'), { recursive: true });
      writeFileSync(join(root, 'loop-agents/guardian/stage-slots.json'), JSON.stringify({ stages: { 'fleet-impl': { queueDepth: 40, room: 0 }, test: { queueDepth: 3, room: 5 } } }));
      let n = 0;
      // One check on `host` that waited `waitMin` before it was launched, and one conductor batch on the working spot.
      const checkOn = (host: string, waitMin: number) => {
        const key = `pregate-${++n}`;
        appendFileSync(deskEvents, `${JSON.stringify({ at: new Date(+now - waitMin * 60_000).toISOString(), ev: 'submitted', key, kind: 'pregate' })}\n${JSON.stringify({ at: now.toISOString(), ev: 'launched', key, kind: 'pregate', host })}\n${JSON.stringify({ at: now.toISOString(), ev: 'done', key, kind: 'pregate' })}\n`);
      };
      let fleetGone = false;
      const batchOn = (host: string) => {
        if (fleetGone) return;
        const batch = `fc-${++n}`;
        appendFileSync(fleetEvents, `${JSON.stringify({ ts: now.toISOString(), kind: 'placed', host, batch })}\n${JSON.stringify({ ts: now.toISOString(), kind: 'batch-harvested', batch })}\n`);
      };
      let waitOnSlow = 1;
      const pulse = (minutes: number) => {
        now = new Date(+now + minutes * 60_000);
        checkOn('local-slow', waitOnSlow); checkOn('local-lend', 1); batchOn('spot-works');
        return runMachineReview(root, now, names.filter(h => row(h)?.state === 'active').map(host => ({ host, reachable: true, load1: load[host]!, ncpu: 32, memAvailGb: 200 })), {
          facts, schema, post: (_key, to, body) => { cards.push(`${to}: ${body}`); return 1; },
          write: (w, guard) => {
            if (leaveOnWrite && w.host === leaveOnWrite) writeHost({ op: 'rm', host: leaveOnWrite, by, reason: 'scene: the machine disappears before the write' }, { now, schema, ledgerPath });
            const r = writeHost(w, { now, schema, ledgerPath, guard: current => guard(current) });
            if (r.result === 'applied') reasons.push(`${w.host}: ${w.reason}`);
            if (r.result === 'applied' && (w as { poolLoans?: unknown }).poolLoans) loans.push((w as { poolLoans?: unknown }).poolLoans);
            return r;
          } });
      };
      const until = (minutes: number): MachineReviewState => { let last = pulse(0); for (let m = 10; m <= minutes; m += 10) last = pulse(10); return last.state; };
      const find = (state: MachineReviewState, host: string): MachineReviewRow => { const r = state.rows.find(x => x.host === host); if (!r) throw new Error(`no row for ${host}`); return r; };

      // Review 0 — the first pulse: one sample cannot say a machine stood idle for two hours. Nothing is changed.
      const zero = pulse(0);
      check(zero.ran && zero.state.rows.length === names.length && zero.state.rows.every(r => r.decision === 'unmeasured'), `review 0: ${JSON.stringify(zero.state.rows.map(r => [r.host, r.decision]))}`);
      check(!has('local-slow', 'role:hand') && reasons.length === 0, 'review 0 wrote');
      check(!pulse(10).ran, 'a second review started inside the window');

      // Review 1 — two hours later: idle because of the role → role added · a machine leaves during the review · one before its write.
      let state = until(100);                   // pulses up to +110 min: samples only
      check(state.at === zero.state.at, 'reviewed before the window ended');
      leaveOnRead = factReads + 2; leaveOnWrite = 'local-late';
      state = pulse(10).state;                  // +120 min
      leaveOnRead = 0; leaveOnWrite = '';
      check(state.rows.length === names.length, `review 1 rows ${state.rows.length}`);
      check(state.rows.map(r => r.cost).join(',') === [...state.rows.map(r => r.cost)].sort((a, b) => ['local', 'spot', 'fixed'].indexOf(a) - ['local', 'spot', 'fixed'].indexOf(b)).join(','), 'rows are not in the order local, spot, fixed');
      for (const host of ['local-slow', 'local-lend']) {
        const r = find(state, host);
        check(r.decision === 'add role' && r.result === 'applied' && r.undo === 'remove role:hand', `${host}: ${JSON.stringify(r)}`);
        check(has(host, 'role:hand') && has(host, 'role:gate'), `${host} did not receive the role next to its own`);
        check(reasons.some(x => x.startsWith(`${host}: machine-review: spare room for 120 min`) && x.includes('undo: remove role:hand')), `${host}: reason or undo missing on the write`);
      }
      check(find(state, 'local-slow').work.finished !== null && find(state, 'local-slow').checkWaitMin === 1, `work of local-slow ${JSON.stringify(find(state, 'local-slow'))}`);
      check(find(state, 'local-busy').decision === 'keep' && !has('local-busy', 'role:hand'), 'a busy machine was changed');
      check(find(state, 'local-leaves').decision === 'unmeasured' && find(state, 'local-leaves').reason.includes('left the registry'), `local-leaves ${JSON.stringify(find(state, 'local-leaves'))}`);
      check(find(state, 'local-late').decision === 'unmeasured' && find(state, 'local-late').result === 'refused' && row('local-late')?.state === 'removed' && !has('local-late', 'role:hand'), `local-late ${JSON.stringify(find(state, 'local-late'))}`);
      check(find(state, 'spot-idle').decision === 'give back' && find(state, 'spot-idle').result === 'left to the spot idle rule', `spot-idle ${JSON.stringify(find(state, 'spot-idle'))}`);
      check(find(state, 'spot-works').decision === 'keep' && (find(state, 'spot-works').work.finished ?? 0) > 0, `spot-works ${JSON.stringify(find(state, 'spot-works'))}`);
      check(find(state, 'fixed-idle').decision === 'replace' && find(state, 'fixed-idle').result === 'card sent' && row('fixed-idle')?.state === 'active', `fixed-idle ${JSON.stringify(find(state, 'fixed-idle'))}`);
      check(find(state, 'local-test').decision === 'add role' && find(state, 'local-test').result === 'card sent' && !has('local-test', 'role:hand'), `local-test ${JSON.stringify(find(state, 'local-test'))}`);
      check(find(state, 'laptop').decision === 'keep' && find(state, 'laptop').reason.includes('left alone') && (row('laptop')?.tags.length ?? 0) === 0, `laptop ${JSON.stringify(find(state, 'laptop'))}`);
      check(cards.length === 2 && cards.every(c => c.startsWith('OP: ')) && cards.some(c => c.includes('fixed-idle')) && cards.some(c => c.includes('local-test')), `cards after review 1: ${cards.join(' | ')}`);
      check(state.waiting['fleet-impl']?.queueDepth === 40 && state.waiting['fleet-impl']?.room === 0, 'what waited for lack of room is not in the record');
      check(state.pending.map(a => a.host).sort().join(',') === 'local-lend,local-slow', `pending ${JSON.stringify(state.pending)}`);

      // Review 2 — checks on one machine now wait 9 min instead of 1: that role is taken back; the other one helped and stays.
      waitOnSlow = 9;
      state = until(120);
      const slow = find(state, 'local-slow');
      check(slow.decision === 'remove role' && slow.result === 'applied' && slow.reason.includes('undone: checks slower') && slow.reason.includes('before=1 min') && slow.reason.includes('after=9 min'), `local-slow review 2 ${JSON.stringify(slow)}`);
      check(!has('local-slow', 'role:hand') && has('local-slow', 'role:gate'), 'the slower machine kept the added role or lost its own');
      check(find(state, 'local-lend').reason.startsWith('kept: the role added at') && has('local-lend', 'role:hand'), `local-lend review 2 ${JSON.stringify(find(state, 'local-lend'))}`);
      check(state.pending.length === 0 && Object.keys(state.holds).join() === 'local-slow:role:hand', `after review 2 ${JSON.stringify([state.pending, state.holds])}`);
      check(find(state, 'spot-idle').result?.startsWith('still idle since') && cards.some(c => c.includes('spot-idle')) && row('spot-idle')?.state === 'active', `spot-idle review 2 ${JSON.stringify(find(state, 'spot-idle'))}`);
      check(cards.length === 3 && find(state, 'fixed-idle').result?.startsWith('card already sent') && find(state, 'local-test').result?.startsWith('card already sent'), `a machine was carded twice in a day: ${cards.length}`);
      const hold = (loans[0] as Record<string, { waitMin?: number; removedAt?: string }> | undefined)?.['role:hand'];
      check(loans.length === 1 && hold?.waitMin === policy.holdAfterUndoMin && hold?.removedAt === now.toISOString(), `the undo left no hold on the row: ${JSON.stringify(loans)}`);
      check(state.rows.length === names.length - 2, 'machines that left still have rows');

      // Review 3 — the same act is not tried again inside the hold.
      waitOnSlow = 1;
      const writesBefore = reasons.length;
      state = until(120);
      const again = find(state, 'local-slow');
      check(again.decision === 'add role' && again.result?.startsWith('held after undo until') && !has('local-slow', 'role:hand') && reasons.length === writesBefore, `local-slow review 3 ${JSON.stringify(again)}`);
      // Review 4 — the conductor's event file is gone: whether a paid machine worked is unknown, so no give-back and no card on it.
      fleetGone = true; rmSync(fleetEvents);
      const cardsBefore = cards.length;
      state = until(120);
      check(find(state, 'spot-idle').decision === 'unmeasured' && find(state, 'spot-works').decision === 'unmeasured' && find(state, 'fixed-idle').decision === 'unmeasured' && cards.length === cardsBefore, `unreadable events: ${JSON.stringify(state.rows.filter(r => r.cost !== 'local').map(r => [r.host, r.decision]))}`);
      ctx.recorder.event('guardian.machine-review', { seed: ctx.seed, writes: reasons.length, cards: cards.length, result: 'passed' });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}, {
  id: 'GUARDIAN-REVIEWS-EVERY-MACHINE-HOST-POOLS', title: 'Review machine roles, undo and isolate unavailable hosts',
  async run(ctx) {
    type MachineReviewState = HostPoolReviewState;
    const now = new Date(Date.UTC(2026, 11, 27, 3, 37) + ctx.seed * 60_000);
    const policy = { reviewEveryMin: 120, maxGapMin: 30, idleRatio: 0.5, checkWaitRiseMaxMin: 5, holdAfterUndoMin: 360 };
    const host = (name: string, paid = false, preemptible = false): HostFact => ({ host: name, roles: ['gate'], tags: ['role:gate'], paid, paidApproved: paid, preemptible, hq: false, health: 'healthy', priority: 1, ncpu: 32, note: 'special duty', source: 'ledger', state: 'active', registryHealth: 'ready' });
    const machines = new Map(['local', 'gone', 'spot', 'fixed', 'unknown'].map(n => [n, host(n, n === 'spot' || n === 'fixed', n === 'spot')]));
    const samples = (at: Date): ReviewSample[] => [120, 90, 60, 30, 0].map(m => ({ at: new Date(+at - m * 60_000).toISOString(), load1: 1, ncpu: 32, memAvailGb: 40, reachable: true }));
    const inputs = (at: Date, wait: number): MachineReviewInput[] => [...machines.values()].map(h => ({ host: h, samples: samples(at), work: { placed: 0, finished: null }, registryReason: h.note, checkWaitMin: wait }));
    const audit: string[] = [], spots: string[] = [], cards: string[] = [];
    const ports = {
      current: (id: string) => id === 'gone' ? null : machines.get(id) ?? null,
      role: (h: HostFact, tag: string, add: boolean, reason: string) => { audit.push(`${h.host}:${add ? 'add' : 'remove'}:${tag}:${reason}`); machines.set(h.host, { ...h, roles: add ? [...h.roles, 'hand'] : h.roles.filter(r => r !== 'hand') }); return true; },
      spot: (h: HostFact) => { spots.push(h.host); return true; },
      card: (h: HostFact) => { cards.push(h.host); return true; },
    };
    const initial: MachineReviewState = { at: null, pending: [], holds: {}, rows: [] };
    const stage = { test: { queueDepth: 12, room: 0 } };
    const schema = loadHostTagSchema();
    const first = reviewMachines(now, initial, inputs(now, 2), schema, stage, policy, ports);
    const early = reviewMachines(new Date(+now + 60_000), first.state, inputs(now, 2), schema, stage, policy, ports);
    const later = new Date(+now + 120 * 60_000);
    const second = reviewMachines(later, early.state, inputs(later, 9), schema, stage, policy, ports);
    const next = new Date(+later + 120 * 60_000);
    const third = reviewMachines(next, second.state, inputs(next, 2), schema, stage, policy, ports);
    const find = (state: MachineReviewState, h: string) => state.rows.find(r => r.host === h)!;
    const actual = {
      localAdded: find(first.state, 'local').result, undoAudit: audit[0]?.includes('undo: remove role:hand'),
      lost: find(first.state, 'gone').decision, rowCount: first.state.rows.length,
      workUnknown: find(first.state, 'unknown').work.finished, spot: spots.includes('spot'), fixed: cards.includes('fixed'),
      early: early.ran, undone: find(second.state, 'local').reason.includes('undone: checks slower') && find(second.state, 'local').reason.includes('before=2') && find(second.state, 'local').reason.includes('after=9'),
      held: find(third.state, 'local').result, localWrites: audit.filter(x => x.startsWith('local:')).length,
    };
    const expected = { localAdded: 'applied', undoAudit: true, lost: 'unmeasured', rowCount: 5, workUnknown: null, spot: true, fixed: true, early: false, undone: true, held: 'held after undo', localWrites: 2 };
    ctx.recorder.event('guardian.machine-review', actual);
    return isDeepStrictEqual(actual, expected) ? { ok: true } : { ok: false, diff: JSON.stringify({ actual, expected }) };
  },
}];
