import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deskRoot } from '../../../kit/gate-desk/live.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resolveOpsValues } from '../../../kit/ops-values/reader.js';
import { reconcileOrganValues } from '../../../kit/stage-slots/organ-tune.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const key = 'stage-slots.yaml#stages.cheap-check.ceiling';
const now = Date.parse('2026-12-26T04:00:00Z');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TUNER-KEEPS-A-VALUE-A-PERSON-SET', title: 'A person’s ceiling stays while its time runs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'tuner');
    const guardian = join(root, 'loop-agents', 'guardian');
    mkdirSync(guardian, { recursive: true });
    mkdirSync(deskRoot(root), { recursive: true });
    writeFileSync(join(guardian, 'last-pulse.json'), JSON.stringify({ at: new Date(now).toISOString(), hqLoad: { at: now, ratio: 100, anywhereProcesses: 0 } }));
    const set = await setOpsValue({ key, value: 20, by: 'OP', why: 'Director ordered this', untilMs: now + 60000 }, { stateRoot: root, now: new Date(now) });
    const actions = await reconcileOrganValues({ stateRoot: root, now });
    const row = resolveOpsValues(root).rows.find(r => r.key === key);
    let lines: string[] = [];
    try { lines = readFileSync(join(guardian, 'organ-tune-observations.jsonl'), 'utf8').trim().split('\n'); } catch { /* absent is a failure */ }
    const ok = set.ok && row?.value === 20 && row.by === 'OP' && lines.length === 1 && JSON.parse(lines[0]!).line === 'organ-tune GATE-DESK stage-slots.yaml#stages.cheap-check.ceiling: would have changed 20→19; OP value remains in force' && actions.includes(JSON.parse(lines[0]!).line);
    ctx.recorder.event('person-ceiling', { ok, row, actions, lines });
    return ok ? { ok: true } : simWorldFailure(`person ceiling or observation wrong: ${JSON.stringify({ set, row, actions, lines })}`);
  },
}];
