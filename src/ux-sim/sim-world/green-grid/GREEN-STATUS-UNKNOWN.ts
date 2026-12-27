// What nobody wrote down is «모름», with its reason, and never a 0. A broken file hides itself and nothing else; an old round is called old.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GreenStatus } from '../../../kit/grid/green-status.js';
import type { SimWorldScenario } from '../types.js';
import { type } from './green-cli-hand.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-STATUS-UNKNOWN', title: 'A number nobody has is never a 0', async run(ctx) {
  try {
    const root = join(ctx.universeRoot, 'unknown'), now = Date.parse('2026-12-25T03:00:00Z'), put = (path: string, text: string): void => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
    const look = async (history: () => never[] = () => []) => { const deps = { stampRoot: join(root, 'nexus'), now: () => now, history }, text = (await type(root, ['status'], deps)).said; return { text, json: JSON.parse((await type(root, ['status', '--json'], deps)).said) as GreenStatus }; };
    const none = await look(); assert.deepEqual([none.json.step, none.json.yellow, none.json.captains, none.json.newGreen, none.json.stamps, none.json.staleCells, none.json.money], [null, null, null, null, null, null, null]); assert.doesNotMatch(none.text, /\b0\b/u, 'no 0 in an empty HQ');
    for (const name of ['총괄의 마지막 바퀴', '단계', '도는 캡틴', '새 초록', '도장', '칸당 돈']) assert.ok(none.json.unknown.some(u => u.startsWith(`${name}: `)), `${name} is named`);
    assert.match((await look(() => { throw new Error('locked'); })).text, /새 초록: 읽을 수 없음/u);
    // One broken file: the others are still shown.
    put('nexus/undo-records/records.jsonl', `${JSON.stringify({ without: 'red', time: '2026-12-25T02:00:00Z' })}\n`); put('loop-agents/grid/broken.json', '{"batch": "bro'); put('loop-agents/grid/green-command-plan.json', '{"at": 1');
    const broken = await look(); assert.deepEqual([broken.json.captains, broken.json.stamps, broken.json.step], [null, { made: 1, day: 1 }, null]); assert.match(broken.text, /도는 캡틴: 읽을 수 없음/u); assert.match(broken.text, /마지막 바퀴: 읽을 수 없음/u);
    // A round of an hour ago that could not read the board, and the step from the book.
    rmSync(join(root, 'loop-agents/grid/broken.json')); put('green-command-step/book.json', '{"step": 2}'); put('loop-agents/grid/green-command-plan.json', JSON.stringify({ at: now - 60 * 60_000, main: '', step: 0, chunks: [], why: 'cannot read: the board (closed)' }));
    const old = await look(); assert.deepEqual([old.json.step, old.json.planOld, old.json.yellow, old.json.captains], [2, true, null, []]); assert.match(old.text, /60분 전 \(낡음\)/u); assert.match(old.text, /막는 것: .*낡았습니다 \/ 자료를 읽을 수 없습니다\(the board \(closed\)\)/u); assert.match(old.text, /노랑 모름: 갈래별 칸 수 모름/u);
    // A judged chunk that made nothing green costs money, and nobody can say how much a green cell costs.
    put('loop-agents/grid/green-doors/a.json', JSON.stringify({ outcome: { stamped: [], money: 2 } })); const dear = await look(); assert.deepEqual(dear.json.money, { usd: 2, green: 0, each: null, unknown: 0 }); assert.match(dear.text, /초록 한 칸에 든 돈: 모름, 초록이 된 칸이 없음/u);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'a number was made up, or a source is not named', diff: saw(error) }; }
} }];
