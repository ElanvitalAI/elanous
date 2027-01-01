import assert from 'node:assert/strict';
import { join } from 'node:path';
import { run } from '../fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';
import type { SimWorldScenario } from '../types.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { nodeHarvest } from '../../../kit/fleet-conductor/graph-nodes.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-8F82DC19-5343-1-REST-W2',
  title: 'Machine failure reasons stay safe and bounded',
  async run(ctx) {
    const secret = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let realHarvests = 0;
    const result = await run(join(ctx.universeRoot, 'unsafe'), [
      { dead: `disk controller failed token=${secret}\u001b[31m ${'x'.repeat(1000)}` },
      'incomplete blocked · tool budget spent · turns 40',
      'incomplete blocked · tool budget spent · turns 40',
    ], 'capsule', 'capsule', {}, 0, (deps) => { realHarvests++; return nodeHarvest(deps); });
    const cut = result.goal.cuts?.[0]?.cut;
    if (!cut) throw new Error('expected saved cut');
    assert.ok(cut?.startsWith('body died: disk controller failed'), 'saved cut retains the machine reason');
    assert.ok(cut.length <= 200, 'saved cut is bounded');
    assert.ok(!cut.includes(secret) && !cut.includes('\u001b'), 'saved cut is sanitized');
    assert.ok(result.goal.why.includes(cut), 'repair report retains the safe machine reason');
    assert.ok(!result.goal.why.includes(secret) && !result.goal.why.includes('\u001b'), 'repair report is sanitized');
    const repair = JSON.stringify(failures(join(ctx.universeRoot, 'unsafe')).filter(row => row.ref === 'CUT-CELL'));
    assert.ok(repair.includes(cut), 'failure inbox repair contains the safe machine reason');
    assert.ok(!repair.includes(secret) && !repair.includes('\\u001b'), 'failure inbox repair is sanitized');
    assert.deepEqual([cut.length <= 200, !cut.includes(secret), !cut.includes('\u001b'), result.goal.why.includes(cut), !result.goal.why.includes(secret), !result.goal.why.includes('\u001b'), repair.includes(cut), !repair.includes(secret), !repair.includes('\\u001b')], [true, true, true, true, true, true, true, true, true], 'bounded safe reason is saved and reported');
    assert.deepEqual([result.bodies.length, result.goal.status, result.repairs], [3, 'carded', 1], 'three cuts still produce one repair');
    assert.match(result.goal.why, /tool limit .* · tool limit/, 'other observed cuts remain in the report');
    assert.equal(result.goal.cuts?.[1]?.reason, 'incomplete blocked · tool budget spent · turns 40', 'main retains the observed reason alongside the safe machine cut');
    assert.ok(result.goal.why.includes('incomplete blocked · tool budget spent · turns 40'), 'repair report retains the observed reason');
    assert.deepEqual([realHarvests, cut.startsWith('body died: disk controller failed'), cut.length <= 200, !cut.includes(secret), !cut.includes('\u001b'), result.goal.why.includes(cut), repair.includes(cut), !repair.includes(secret), !repair.includes('\\u001b')], [3, true, true, true, true, true, true, true, true], 'synthetic unsafe failure enters real harvest and reaches safe saved cut and repair');
    const prior = await run(join(ctx.universeRoot, 'prior'), [{ dead: '' }, 'incomplete blocked · blocked on access: gh said 403']);
    assert.deepEqual([prior.bodies.length, prior.files, prior.bodies[1]?.brain !== prior.bodies[0]?.brain, prior.goal.status, prior.events, prior.repairs], [2, ['part-0.ts', 'part-1.ts'], true, 'carded', 1, 0], 'prior death takeover retains files, changes brain, and stops on refusal');
    ctx.recorder.event('bounded-machine-reason', { cut, why: result.goal.why });
    {
    const root = join(ctx.universeRoot, 'repeated');
    const secret = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789';
    const r = await run(root, ['agent exited: max turns', `stopped: wallclock-cap ${secret} ${'x'.repeat(5000)}\u001b[31m`, 'stopped: goal timeout']);
    const report = JSON.stringify(failures(root).filter(row => row.ref !== 'fleet:outcome'));
    assert.deepEqual(r.goal.cuts?.map(c => c.reason), ['agent exited: max turns', 'wallclock-cap', 'stopped: goal timeout'], 'saved reasons must be safe and short');
    assert.match(r.goal.cuts![0]!.head, /^[a-f0-9]{40}$/);
    assert.match(r.goal.cuts![1]!.head, /^[a-f0-9]{40}$/);
    assert.deepEqual([report.includes(`turn or time limit: agent exited: max turns (${r.goal.cuts![0]!.brain ?? 'brain unknown'} on ${r.goal.cuts![0]!.host}, saved ${r.goal.cuts![0]!.head.slice(0, 12)}`), report.includes(`turn or time limit: wallclock-cap (${r.goal.cuts![1]!.brain ?? 'brain unknown'} on ${r.goal.cuts![1]!.host}, saved ${r.goal.cuts![1]!.head.slice(0, 12)}`)], [true, true], 'failure inbox pairs max turns and wallclock-cap with each saved checkpoint and category');
    assert.ok((r.goal.cuts![1]!.reason?.length ?? Infinity) <= 80, 'saved machine reason must be bounded');
    for (const [i, reason] of ['agent exited: max turns', 'wallclock-cap', 'stopped: goal timeout'].entries()) {
      const c = r.goal.cuts![i]!;
      assert.ok(report.includes(`turn or time limit: ${reason} (${c.brain ?? 'brain unknown'} on ${c.host}, saved ${c.head.slice(0, 12)}`), `report must pair ${reason} with its checkpoint`);
    }
    assert.ok(!JSON.stringify(r.goal.cuts).includes(secret) && !report.includes(secret), 'unsafe machine text must not be saved or reported');
    assert.ok(!JSON.stringify(r.goal.cuts).includes('x'.repeat(5000)) && !report.includes('x'.repeat(5000)), 'long machine text must not be saved or reported');
    assert.ok(!JSON.stringify(r.goal.cuts).includes('\\u001b') && !report.includes('\\u001b'), 'terminal controls must not be saved or reported');
    const oldRoot = join(ctx.universeRoot, 'old');
    const old = await run(oldRoot, [{ unreadThen: 'stopped: goal timeout' }], 'capsule', 'capsule', { cuts: [
      { cut: 'turn or time limit', host: 'old-host', head: 'aaaaaaaaaaaa0000000000000000000000000000', brain: null },
      { cut: 'turn or time limit', host: 'old-host', head: 'bbbbbbbbbbbb0000000000000000000000000000', brain: null },
    ] });
    assert.equal(old.unreadReads.length, 1, 'the end-record read must actually fail');
    assert.equal(old.unreadReads[0]!.portReads, 1, 'harvest must call the failed end-record read port');
    assert.equal(old.unreadReads[0]!.silentTicks, 1, 'the conductor must record the unreachable read');
    assert.equal(old.unreadReads[0]!.status, 'placed', 'an unread end must remain pending');
    assert.deepEqual(old.unreadReads[0]!.cuts?.map(c => c.reason), [undefined, undefined], 'an unread end must not invent a cut reason');
    assert.equal(old.unreadReads[0]!.reports, 0, 'an unread end must not produce a repair report');
    const oldReport = JSON.stringify(failures(oldRoot).filter(row => row.ref !== 'fleet:outcome'));
    assert.equal(old.goal.cuts?.[0]?.reason, undefined, 'an unavailable end must remain unknown');
    assert.ok(oldReport.includes('turn or time limit (brain unknown on old-host, saved aaaaaaaaaaaa)'), 'old reasonless cut must not acquire a guessed cause');
    assert.ok(!/turn or time limit: [^·]*\(brain unknown on old-host, saved aaaaaaaaaaaa\)/.test(oldReport), 'repair report must not invent a reason for the old cut');
    ctx.recorder.event('cut.repair.reasons', { cuts: r.goal.cuts?.length, oldReasonUnknown: true });
    }
    return { ok: true };
  },
}];
