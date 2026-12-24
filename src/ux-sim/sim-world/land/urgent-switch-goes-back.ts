import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { judgeUrgentSwitch, URGENT_ON } from '../../../land-graph/train/urgent-switch.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resolveOpsValues } from '../../../kit/ops-values/reader.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'URGENT-SWITCH-GOES-BACK', title: 'A slower urgent trial switches itself off', async run(ctx) {
  const minute = 60_000, start = Date.parse('2026-12-25T00:00:00Z'); // not-policy: synthetic clock
  const one = async (name: string, after: number | null) => {
    let events = 0, messages = 0, calls = 0;
    const root = join(ctx.universeRoot, name);
    const opened = await setOpsValue({ key: URGENT_ON, value: 1, by: 'OP', why: 'sim' }, { stateRoot: root, now: new Date(start) }); if (!opened.ok) throw Error(opened.error);
    const row = () => resolveOpsValues(root).rows.find(row => row.key === URGENT_ON);
    const pass = (now: number) => judgeUrgentSwitch({ root, now, row: row(), compareMin: 30,
      count: (from) => { calls++; return from < start ? 12 : after; },
      stop: async (rev, why) => { const r = await setOpsValue({ key: URGENT_ON, value: 0, by: 'TRAIN-MANAGER', why }, { stateRoot: root, now: new Date(now), expectedKeyRev: rev }); if (!r.ok) throw Error(r.error); return true; },
      event: () => { events++; }, told: () => { messages++; },
    });
    const before = await pass(start), restart = await pass(start + 29 * minute), judged = await pass(start + 30 * minute), final = await pass(start + 60 * minute);
    await pass(start + 61 * minute);
    return { before: before?.before, since: restart?.since, due: restart?.judgeAt, atJudge: judged?.result ?? '', result: final?.result ?? '', value: row()?.value, events, messages, calls };
  };
  const fewer = await one('fewer', 11), equal = await one('equal', 12), more = await one('more', 13), unread = await one('unread', null);
  const got = { fewer, equal, more, unread }; ctx.recorder.event('land.urgent-switch', got);
  const stopped = (x: typeof fewer) => x.value === 0 && x.events === 1 && x.messages === 1 && x.result === 'rollback';
  return stopped(fewer) && fewer.atJudge === 'rollback' && stopped(unread) && unread.atJudge === ''
    && [equal, more].every(x => x.value === 1 && x.result === 'pass' && !x.events && !x.messages)
    && fewer.before === 12 && fewer.since === start && fewer.due === start + 30 * minute
    ? { ok: true } : { ok: false, reason: 'the urgent trial did not settle as expected', diff: JSON.stringify(got) };
} }];
