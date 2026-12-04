import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { planStageCap, stageSignals, stageSlotsTick, type StageSlotsSnapshot, type StageSlotsSnapshotLand } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy, readStageSignals, recordAllocatorSignals, recordStageSignal, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { stageSlotsNodeTick } from '../../../kit/stage-slots/node.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ALLOC-SIGNAL-GAP-CARRY',
  title: 'Keeps backlog verdict throughout a 30-minute landing tick',
  async run(ctx) {
    const policy = liveStageSlotsPolicy();
    const land = policy.stages.land!;
    const root = ctx.universeRoot;
    const path = stageSignalsPath(root);
    let clock = Date.parse('2026-12-03T07:23:00.000Z');
    let finishList!: (prs: PrInfo[]) => void;
    const pendingList = new Promise<PrInfo[]>((resolve) => { finishList = resolve; });
    const deps: LandDeps = {
      stateRoot: root, now: () => new Date(clock), mode: 'shadow', slots: 4, synthetic: true,
      listPrs: () => pendingList, prNow: async () => null, receipt: () => null, olderReceiptHead: () => null,
      focused: () => { throw new Error('no PRs'); }, security: () => [], land: async () => { throw new Error('no PRs'); },
      post: () => {}, record: () => {},
    };
    const tick = tickLand(deps);
    recordStageSignal({ at: '2026-12-03T07:23:00.000Z', stage: 'land', waiting: 40, cap: 4, done: 0, refused: {} }, { path });
    const times = ['2026-12-03T07:28:00.000Z', '2026-12-03T07:33:00.000Z', '2026-12-03T07:38:00.000Z', '2026-12-03T07:43:00.000Z', '2026-12-03T07:48:00.000Z', '2026-12-03T07:53:00.000Z'];
    const verdicts: string[] = [];
    const signalAges: number[] = [];
    let snapshot: StageSlotsSnapshot | null = null;
    const RealDate = globalThis.Date;
    const oldState = process.env.ELANOUS_STATE_DIR;
    const oldConfig = getElanousConfigDirOverride();
    const oldConfigSource = getElanousConfigDirOverrideSource();
    try {
      process.env.ELANOUS_STATE_DIR = root;
      setElanousConfigDir(root, 'flag');
      globalThis.Date = class extends RealDate {
        constructor(value?: string | number | Date) {
          super(value === undefined ? clock : value instanceof RealDate ? value.valueOf() : value);
        }
        static now() { return clock; }
      } as DateConstructor;
      for (const time of times) {
        const now = RealDate.parse(time);
        clock = now;
        stageSlotsNodeTick('live');
        const signalRows = readStageSignals(path);
        if (time === '2026-12-03T07:38:00.000Z' || time === '2026-12-03T07:53:00.000Z') {
          const original = (signalRows as Record<string, unknown>[]).find((row) => row.stage === 'land' && !row.carried);
          const age = (now - RealDate.parse(String(original?.at))) / 60_000;
          signalAges.push(age);
          ctx.recorder.event('original-signal-age', { time, ageMinutes: age });
        }
        snapshot = stageSlotsTick({ now, policy, signalRows, prev: snapshot, hosts: [{ host: 'fake', ok: true, why: 'fake', capacity: 100, active: 0, ncpu: 100, load1: 0 }], ghShareLeft: null }).snapshot;
        const verdict = (snapshot.stages.land as StageSlotsSnapshotLand).why;
        verdicts.push(verdict);
        ctx.recorder.event('allocator-verdict', { time, verdict });
      }
    } finally {
      globalThis.Date = RealDate;
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(oldConfig, oldConfigSource);
    }
    finishList([]);
    const tickResult = await tick;
    ctx.recorder.event('landing-tick', { locked: tickResult.locked, error: tickResult.error ?? null });
    const rows = readStageSignals(path) as Record<string, unknown>[];
    const carried = rows.filter((row) => row.stage === 'land' && row.carried).map((row) => ({ at: row.at, carried: row.carried }));
    ctx.recorder.event('carried-rows', { carried });
    const cases = [
      { at: '2026-12-03T07:23:00.000Z', now: '2026-12-03T07:38:00.000Z', busy: true },
      { at: '2026-12-03T07:23:00.000Z', now: '2026-12-03T07:38:00.000Z', busy: false },
      { at: '2026-12-03T07:33:00.000Z', now: '2026-12-03T07:38:00.000Z', busy: false },
      { at: '2026-12-03T07:23:00.000Z', now: '2026-12-03T07:53:00.000Z', busy: true },
      { at: '2026-12-03T07:23:00.000Z', now: '2026-12-03T07:53:00.000Z', busy: false },
    ];
    const freshness = cases.map((item, i) => {
      const stateRoot = join(root, `case-${i}`);
      const signalPath = stageSignalsPath(stateRoot);
      recordStageSignal({ at: item.at, stage: 'land', waiting: 40, cap: 4, done: 0, refused: {} }, { path: signalPath });
      recordAllocatorSignals({ stateRoot, busy: item.busy, now: new Date(item.now) });
      const result = planStageCap({ now: Date.parse(item.now), stage: 'land', policy: land, signals: stageSignals(readStageSignals(signalPath), 'land'), current: 4, lastChangeAt: null, laneRoom: 100, ghShareLeft: null });
      return result.blocked === 'no-signal' ? 'expired' : 'valid';
    });
    ctx.recorder.event('freshness', { cases, freshness });
    const expectedRows = [
      { at: '2026-12-03T07:28:00.000Z', carried: 'land tick holds the lock' },
      { at: '2026-12-03T07:33:00.000Z', carried: 'land tick holds the lock' },
      { at: '2026-12-03T07:38:00.000Z', carried: 'land tick holds the lock' },
      { at: '2026-12-03T07:43:00.000Z', carried: 'land tick holds the lock' },
      { at: '2026-12-03T07:48:00.000Z', carried: 'land tick holds the lock' },
      { at: '2026-12-03T07:53:00.000Z', carried: 'land tick holds the lock' },
    ];
    ctx.recorder.event('carried-rows-check', { pass: JSON.stringify(carried) === JSON.stringify(expectedRows), expected: expectedRows, observed: carried });
    if (verdicts.length !== 6 || !verdicts.every((verdict) => verdict.startsWith('대기 40 ÷ 슬롯 4 = 10') && verdict.includes('5분 지속 → 슬롯 +'))) return { ok: false, reason: 'backlog pressure is not sustained throughout the landing tick', diff: JSON.stringify({ expected: 'six sustained backlog pressure verdicts for 40 waiting and 4 slots', observed: verdicts }) };
    if (JSON.stringify(carried) !== JSON.stringify(expectedRows)) return { ok: false, reason: 'missing five-minute carried land rows during the landing tick', diff: JSON.stringify({ expected: expectedRows, observed: carried }) };
    if (JSON.stringify(signalAges) !== JSON.stringify([15, 30]) || JSON.stringify(freshness) !== JSON.stringify(['valid', 'expired', 'valid', 'valid', 'expired'])) return { ok: false, reason: 'signal freshness does not distinguish a busy landing tick', diff: JSON.stringify({ expected: { signalAges: [15, 30], freshness: ['valid', 'expired', 'valid', 'valid', 'expired'] }, observed: { signalAges, freshness } }) };
    return { ok: true };
  },
}];
