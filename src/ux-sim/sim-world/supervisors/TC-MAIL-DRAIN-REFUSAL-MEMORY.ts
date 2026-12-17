// TC-MAIL-DRAIN-REFUSAL-MEMORY (12-17 13:1x OP P0 «같은 거절 무한 재시도»). 12-17 02:10–04:10Z the TC organ's mail-drain door ran
// 2,798 acts — every one «door refused» with no reason, 1,673 cells, the same cells 48 times — TC acted 0 while looking busy.
// Scene (the shipped door from coordinator-authority.yaml · a refusing cell port that says why): tick 1 → refusals carry the door's
// own line · tick 2 (5 min later) → the refused cells are remembered (no child spawn) · a door that refused its hourly cap stops
// (breaker) · the next hour → tried again.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadActDoors, runActDoor, type ActItem } from '../../../kit/elan-organ/act-doors.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-DRAIN-REFUSAL-MEMORY',
  title: 'A refused act-door item is remembered for the hour, the refusal names its reason, and a door refusing its cap stops',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'tc-drain'); mkdirSync(root, { recursive: true });
    const fail = (reason: string, diff: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(diff) });
    const shipped = loadActDoors('tc').find(d => d.id === 'mail-drain');
    if (!shipped) return fail('the shipped tc mail-drain door is missing', loadActDoors('tc'));
    const door = { ...shipped, perHourMax: 4 };   // a small cap so the breaker is reached in the scene (the shipped one is 100/h)
    const t0 = new Date('2026-12-17T02:10:00Z');
    const items: ActItem[] = [1, 2, 3].map(n => ({ id: `TC-MAIL-37192${n}`, why: 'machine mail', version: '0.4.16' }));
    let spawns = 0;
    const port = { run: () => { spawns += 1; return { ok: false, detail: 'rc=1 ❌ published board' }; } };
    const a = runActDoor({ stateRoot: root, organ: 'tc', door, items, port, now: t0 });
    ctx.recorder.event('drain.tick1', a);
    if (a.acted.length !== 3 || !a.acted.every(r => !r.ok && r.why.endsWith('door refused: rc=1 ❌ published board'))) return fail('tick 1: 3 refusals with the reason', a.acted);
    const b = runActDoor({ stateRoot: root, organ: 'tc', door, items: [...items, { id: 'TC-MAIL-400001', why: 'machine mail', version: '0.4.18' }], port, now: new Date(t0.getTime() + 5 * 60_000) });
    ctx.recorder.event('drain.tick2', b);
    if (b.remembered !== 3 || b.acted.length !== 1 || spawns !== 4) return fail('tick 2: the 3 refused cells remembered · only the new one tried', { b, spawns });
    const c = runActDoor({ stateRoot: root, organ: 'tc', door, items: [{ id: 'TC-MAIL-400002', why: 'machine mail', version: '0.4.18' }], port, now: new Date(t0.getTime() + 10 * 60_000) });
    if (c.breaker !== true || spawns !== 4) return fail('tick 3: the door refused its hourly cap → breaker (no spawn)', { c, spawns });
    const d = runActDoor({ stateRoot: root, organ: 'tc', door, items, port: { run: () => true }, now: new Date(t0.getTime() + 61 * 60_000) });
    if (d.acted.filter(r => r.ok).length !== 3) return fail('next hour: tried again and closed', d.acted);
    return { ok: true };
  },
}];
