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
    const { refusalStop, ...hourly } = shipped;
    const door = { ...hourly, perHourMax: 4 };   // a small cap so the breaker is reached in the scene (the shipped one is 100/h)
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
    // REFUSED-THREE-TIMES-STOPS: the shipped rule, over the same day. Ten cells wait and all get one refusal that names its own cell.
    const day = join(ctx.universeRoot, 'tc-stop'); mkdirSync(day, { recursive: true });
    const ten: ActItem[] = Array.from({ length: 10 }, (_, n) => ({ id: `TC-MAIL-50000${n}`, why: 'machine mail', version: '0.4.25' }));
    let tries = 0;
    const run = (hour: number, port: { run(_: string, i: ActItem): { ok: boolean; detail?: string; transient?: boolean } }) =>
      runActDoor({ stateRoot: day, organ: 'tc', door: shipped, items: ten, port, now: new Date(t0.getTime() + hour * 3_600_000) });
    const refuse = { run: (_: string, i: ActItem) => { tries += 1; return { ok: false, detail: `rc=1 ${i.id}: use the judge door` }; } };
    const slow = run(0, { run: () => { tries += 1; return { ok: false, transient: true, detail: 'timeout' }; } });
    tries = 0;
    const first = run(1, refuse), later = run(5, refuse), after = tries, next = run(26, { run: () => ({ ok: true }) });
    const seen = { rule: refusalStop, slow: [slow.acted.length, slow.stopped === undefined], first: [first.acted.length, first.stopped?.count, first.stopped?.waiting, first.stopped?.to, first.stopped?.reason],
      later: [later.acted.length, later.stopped?.count], tries: after, next: next.acted.filter(r => r.ok).length };
    ctx.recorder.event('drain.stop', seen);
    const want = { rule: { after: 3, holdH: 24, to: 'JUDGE-BUTLER' }, slow: [10, true], first: [3, 3, 7, 'JUDGE-BUTLER', 'rc=# <cell>: use the judge door'], later: [0, 3], tries: 3, next: 10 };
    if (JSON.stringify(seen) !== JSON.stringify(want)) return fail('the same refusal three times stops the door, names the reason and the owner, and a day later it tries again', { seen, want });
    // A success clears what came before it, also when both are in one tick, and only refusals with the same words add up.
    const say = (name: string) => {
      const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true });
      return (hour: number, answers: readonly (string | null)[]) => {
        let n = 0;
        const r = runActDoor({ stateRoot: dir, organ: 'tc', door: shipped, items: answers.map((_, i) => ({ id: `TC-MAIL-6${hour}${i}`, why: 'machine mail', version: '0.4.25' })), now: new Date(t0.getTime() + hour * 3_600_000),
          port: { run: () => { const a = answers[n++]!; return a === null ? { ok: true } : { ok: false, detail: a }; } } });
        return [r.acted.length, r.stopped?.count ?? 0];
      };
    };
    const no = 'rc=1 not yours', mixed = say('tc-mixed'), codes = say('tc-codes');
    const order = [mixed(0, [no, no]), mixed(2, [null, no]), mixed(4, [no]), mixed(6, [no])];
    const numbers = say('tc-numbers')(0, ['rc=1 closed in 0.4.24', 'rc=1 closed in 0.4.25', 'rc=1 closed in 0.4.26']); // one refusal, another board each time
    const apart = codes(0, ['rc=1 PERMISSION-DENIED', 'rc=1 BOARD-PUBLISHED', 'rc=1 VERSION-PINNED', 'rc=2 PERMISSION-DENIED']);
    ctx.recorder.event('drain.count', { order, apart, numbers });
    // two old ones, then a success and one refusal in the same tick: only that one is left, and two more reach three
    if (JSON.stringify({ order, apart, numbers }) !== '{"order":[[2,0],[2,0],[1,0],[1,3]],"apart":[4,0],"numbers":[3,3]}') return fail('refusals are counted in ledger order after the last success, and different codes stay apart', { order, apart, numbers });
    return { ok: true };
  },
}];
