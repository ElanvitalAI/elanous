// COS-STAGE-BLIND-CLAIM-IMPL — COS claim/impl stages measure DSP idle_hands_with_ready_cells and hand-lease claim age.
// Drives the real loadCouncil / readSources / evalSignal / foldTable / runCouncilNode path against synthetic files in
// ctx.universeRoot with fed_kpi failing (the 12-18 22:2x condition) and checks every verdict against independent literals.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evalSignal, foldTable, type Readings } from '../../../kit/pipeline-council/index.js';
import { councilHome, loadCouncil, readSources, runCouncilNode, type Io } from '../../../kit/pipeline-council/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COS-STAGE-BLIND-CLAIM-IMPL',
    title: 'COS claim/impl stages measure DSP idle_hands_with_ready_cells and hand-lease claim age',
    async run(ctx) {
      try {
        const now = Date.parse('2026-12-18T13:25:00.000Z');
        const iso = (agoMin: number) => new Date(now - agoMin * 60_000).toISOString();
        const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
        mkdirSync(join(root, 'loop-agents', 'dsp'), { recursive: true });
        mkdirSync(join(root, 'nexus'), { recursive: true });

        const loaded = loadCouncil();
        const { policy, owners } = loaded;
        // Strip CLI sources so readSources reads only files/leases from root without spawning subprocesses.
        const filePolicy = {
          ...policy,
          sources: Object.fromEntries(Object.entries(policy.sources).filter(([, s]) => s.kind !== 'cli')),
        };

        // 1. Reproduce 12-18 22:2x: fed_kpi unreadable, but DSP last-tick has kpi=4 and hand-lease has 1 stale claim (>45m).
        // Also include a released lease and a fresh-receipt lease to pin E1 (foldLeases + lastReceiptAt).
        writeFileSync(join(root, 'loop-agents', 'dsp', 'last-tick.json'), JSON.stringify({ at: iso(5), kpi: 4 }));
        writeFileSync(join(root, 'nexus', 'cell-writer-leases.jsonl'), [
          JSON.stringify({ cell: 'CELL-STUCK', version: '0.4.24', seat: 'HAND-01', worktree: '/wt/1', head: 'abc', startedAt: iso(70), endedAt: null, lastReceiptAt: null, lastReceipt: null }),
          JSON.stringify({ cell: 'CELL-DONE', version: '0.4.24', seat: 'HAND-02', worktree: '/wt/2', head: 'def', startedAt: iso(120), endedAt: null, lastReceiptAt: null, lastReceipt: null }),
          JSON.stringify({ cell: 'CELL-DONE', version: '0.4.24', seat: 'HAND-02', worktree: '/wt/2', head: 'def', startedAt: iso(120), endedAt: iso(10), lastReceiptAt: null, lastReceipt: null }),
          JSON.stringify({ cell: 'CELL-ACTIVE', version: '0.4.24', seat: 'HAND-03', worktree: '/wt/3', head: 'ghi', startedAt: iso(90), endedAt: null, lastReceiptAt: iso(10), lastReceipt: 'ok' }),
        ].join('\n') + '\n');

        const readings = async (): Promise<Readings> => ({
          ...(await readSources(filePolicy, root, now)),
          fed_kpi: { ok: false, error: 'timeout' },
          job_capacity: { ok: true, value: { last: { at: iso(5), lanes: [{ lane: 'pregate', oldestAgeMin: 2, room: 10, empty: false }] } } },
        });

        const r1 = await readings();
        const v1 = policy.signals.map(s => evalSignal(s, r1, now));
        const idleV1 = v1.find(v => v.id === 'idle_with_work')!;
        const implV1 = v1.find(v => v.id === 'impl_freeze')!;
        assert.equal(idleV1.red, true);
        assert.deepEqual(idleV1.values, [4]);
        assert.equal(implV1.red, true);
        assert.deepEqual(implV1.values, [1]);

        const t1 = foldTable(policy, v1, owners);
        assert.ok(!t1.find(r => r.id === 'claim')!.unmeasured.includes('idle_with_work'));
        assert.ok(!t1.find(r => r.id === 'impl')!.unmeasured.includes('impl_freeze'));
        assert.equal(t1.find(r => r.id === 'impl')!.state, 'red');

        // 2. Drive runCouncilNode gather -> prescribe -> minutes to verify real minutes output.
        const io: Io = {
          readSources: readings,
          post: () => {},
          capacity: () => [],
          now: () => now,
        };
        const outputs: Record<string, Record<string, unknown>> = {};
        for (const operation of ['gather', 'prescribe', 'minutes']) {
          outputs[operation] = await runCouncilNode({ nodeInput: { operation }, input: { vars: { stateRoot: root } }, outputs }, io, loaded);
        }
        const minutes = JSON.parse(readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim()) as {
          table: Array<{ id: string; state: string; red: string[]; unmeasured: string[] }>;
        };
        const claimRow = minutes.table.find(r => r.id === 'claim')!;
        const implRow = minutes.table.find(r => r.id === 'impl')!;
        assert.ok(claimRow.red.includes('idle_with_work'));
        assert.ok(!claimRow.unmeasured.includes('idle_with_work'));
        assert.equal(implRow.state, 'red');
        assert.ok(implRow.red.includes('impl_freeze'));
        assert.ok(!implRow.unmeasured.includes('impl_freeze'));

        // 3. Green state: DSP kpi=0 and CELL-STUCK released -> both signals measured green (red: false).
        writeFileSync(join(root, 'loop-agents', 'dsp', 'last-tick.json'), JSON.stringify({ at: iso(2), kpi: 0 }));
        writeFileSync(join(root, 'nexus', 'cell-writer-leases.jsonl'), [
          JSON.stringify({ cell: 'CELL-STUCK', version: '0.4.24', seat: 'HAND-01', worktree: '/wt/1', head: 'abc', startedAt: iso(70), endedAt: iso(2), lastReceiptAt: null, lastReceipt: null }),
        ].join('\n') + '\n');
        const r2 = await readings();
        const v2 = policy.signals.map(s => evalSignal(s, r2, now));
        assert.equal(v2.find(v => v.id === 'idle_with_work')!.red, false);
        assert.equal(v2.find(v => v.id === 'impl_freeze')!.red, false);

        // 4. E1 boundary: stale DSP last-tick (>90m) and missing cell-writer-leases.jsonl -> unmeasured (never falsely green).
        writeFileSync(join(root, 'loop-agents', 'dsp', 'last-tick.json'), JSON.stringify({ at: iso(180), kpi: 0 }));
        rmSync(join(root, 'nexus', 'cell-writer-leases.jsonl'));
        const r3 = await readings();
        const v3 = policy.signals.map(s => evalSignal(s, r3, now));
        assert.equal(v3.find(v => v.id === 'idle_with_work')!.red, null);
        assert.equal(v3.find(v => v.id === 'impl_freeze')!.red, null);

        ctx.recorder.event('cos-stage-blind-claim-impl', { idle: idleV1.values[0], implFreeze: implV1.values[0] });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), 'COS claim/impl stages remained unmeasured');
      }
    },
  },
];
