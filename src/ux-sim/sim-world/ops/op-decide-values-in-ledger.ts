// Replay the overloaded CEO tick with a private GUARDIAN ledger and fake host doors.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { groupLoadCauses, loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { appendKnob, knobPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { setOpKnob } from '../../../kit/op-decide/knobs.js';
import { postToDecideInbox, runOpDecide } from '../../../kit/op-decide/live.js';
import { buildLiveTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-DECIDE-VALUES-IN-LEDGER',
  title: 'Guardian ledger overrides OP tick limits, budgets and sweep enablement',
  async run(ctx) {
    const root = ctx.universeRoot;
    const nowMs = Date.parse('2026-12-18T06:00:00Z');
    const set = (key: string, value: number) => setOpKnob(root, key, value, 'CEO tick recovery', new Date(nowMs));
    let probes = 0, removes = 0;
    const tick = () => buildLiveTick({ root, hqRoot: root, nowMs, clock: () => 0, ps: () => null,
      start: () => { throw new Error('unexpected revival'); },
      spawn: argv => {
        if (argv.includes('remove')) removes++;
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    const mandate = loadMandate();
    const seed = (base: string) => {
      for (const file of mandate.inputs.guardian_diagnosis?.files ?? []) {
        const path = join(base, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, '{}');
      }
      for (const file of Object.values(mandate.inputs.elan_reports?.elans ?? {})) {
        const path = join(base, 'loop-agents', file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, '{}');
      }
    };
    seed(root);
    const sweep = async () => {
      const t = await tick();
      const row = await runCeoTick({ root, nowMs: Date.now(), version: '0.4.19', door: t.door,
        ports: { fedKpi: () => ({ landedPerHour: 1000, aux: { greens: 1000 } }), loadPerCpu: () => 3,
          hqCauses: () => [{ cause: 'worktrees', subject: 'OP', value: 164, costPerRun: 4.1, runsPerHour: 40 }] },
        decide: { ...t.decide, worktrees: () => {
          probes++;
          return { repo: root, list: ['a', 'b'].map(branch => ({ path: join(root, branch), branch, clean: true, lastUsedMs: 0, cwdInside: false, settled: true, primary: false })) };
        } } });
      return row.decide!;
    };
    const baseline = (await tick()).calls.remaining();
    await set('op-decide.per_tick_max', 1);
    await set('op-decide.tick.budget_sec', 45);
    await set('op-decide.worktree_sweep.read_budget_sec', 7);
    await set('op-decide.worktree_sweep.act_budget_sec', 25);
    await set('op-decide.worktree_sweep.per_tick_max', 1);
    await set('op-mandate.order_due_min', 12);
    const off = await set('op-decide.worktree_sweep.enabled', 0);
    const t = await tick();
    for (const seat of ['TC', 'UX']) postToDecideInbox(root, { from: 'OP', key: 'delegated:' + seat, body: 'help' });
    const inbox = runOpDecide({ root, nowMs, heal: null, door: t.door, ports: t.decide });
    const paused = await sweep();
    const stopped = { probes, removes, reason: paused.rows[0]?.reason };
    // A rollback restores the prior value. A raw out-of-range row must be clamped again on read.
    appendKnob(knobPath(root, 'GUARDIAN', loadElanLedgerPolicy()), [
      { ...off, status: 'reverted' },
      { ...off, id: 'over', knob: 'op-decide.tick.budget_sec', to: 999 },
    ]);
    await runCeoTick({ root, nowMs: Date.now(), version: '0.4.19', door: t.door,
      ports: { fedKpi: () => ({ landedPerHour: 1000, aux: { greens: 1000 } }), loadPerCpu: () => 0 } });
    await sweep();
    const observed = { baseline, deadline: t.calls.remaining(), due: t.mandate.order_due_min, deferred: inbox.deferred,
      read: t.decide.policy?.worktree_sweep.read_budget_sec, act: t.decide.policy?.worktree_sweep.act_budget_sec,
      stopped, probes, removes, clamped: (await tick()).calls.remaining() };
    const expected = { baseline: 150000, deadline: 45000, due: 12, deferred: 1, read: 7, act: 25,
      stopped: { probes: 0, removes: 0, reason: 'Worktree sweep disabled by GUARDIAN' }, probes: 1, removes: 1, clamped: 150000 };
    const proofRoot = join(root, 'ceo-proof');
    seed(proofRoot);
    const proofNow = Date.now();
    await setOpKnob(proofRoot, 'op-decide.per_tick_max', 1, 'proof', new Date(proofNow));
    await setOpKnob(proofRoot, 'op-mandate.order_due_min', 12, 'proof', new Date(proofNow));
    const sent: string[][] = [];
    const door = (argv: readonly string[]) => { sent.push([...argv]); return { rc: 0, out: 'ok' }; };
    const decide = { crownConflict: () => false, deputyOf: () => null, triggerOf: () => null,
      worktrees: (seat: string) => ({ repo: proofRoot, list: [{ path: join(proofRoot, seat), branch: seat, clean: true, lastUsedMs: 0, cwdInside: false, settled: true, primary: false }] }) };
    const facts = { fedKpi: () => ({ landedPerHour: 1000, aux: { greens: 1000 } }), loadPerCpu: () => 3,
      hqCauses: () => [{ cause: 'worktrees', subject: 'OP', value: 164, costPerRun: 4.1, runsPerHour: 40 }, { cause: 'worktrees', subject: 'TC', value: 140, costPerRun: 3.5, runsPerHour: 40 }, { cause: 'tests-gates', value: 3, costPerRun: 0.3, runsPerHour: 10 }] };
    const first = await runCeoTick({ root: proofRoot, nowMs: proofNow, version: '0.4.19', door, ports: facts, decide });
    const second = await runCeoTick({ root: proofRoot, nowMs: proofNow + 60_000, version: '0.4.19', door, ports: { ...facts, loadPerCpu: () => 0 }, decide });
    const firstDecide = first.decide;
    const secondDecide = second.decide;
    if (!firstDecide || !secondDecide) return { ok: false, diff: 'CEO decision step missing' };
    const proof = { symptom: first.heal?.symptom, order: sent.find(a => a[0] === 'msg' && a.includes('act:tests-gates-offload'))?.join(' '),
      first: firstDecide.rows.map(r => r.subject), deferred: firstDecide.deferred, second: secondDecide.rows.map(r => r.subject) };
    ctx.recorder.event('op.ceo-tick.ledger-proof', proof);
    if (proof.symptom !== 'hq-overload' || !proof.order?.includes('기한 12분') || JSON.stringify(proof.first) !== '["OP"]' || proof.deferred !== 1 || JSON.stringify(proof.second) !== '["TC"]' || secondDecide.deferred !== 0) return { ok: false, diff: JSON.stringify(proof) };
    ctx.recorder.event('simkit.metric', observed);
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify({ expected, observed }) };
  },
}];
