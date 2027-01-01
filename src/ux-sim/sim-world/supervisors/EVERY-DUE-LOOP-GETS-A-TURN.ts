import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import type { TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { SEATS, world } from './SET-APART-GETS-ITS-TURN.js';

const every = (minutes: number) => ({ cron: `*/${minutes} * * * *`, timeZone: 'UTC' });

/** 01-01 11:11: more rows are due in every pass than it can start, and the rows put off go first, but not those of the fast lane. */
async function due(root: string, loops: number, bound: number) {
  const wide = { name: 'wide', max: 200, dedicated: true }; // not-policy: a played lane without a seat limit, so only the starts are short
  const plain = Array.from({ length: loops - 6 }, (_, i) => 'loop-' + i), fast = Array.from({ length: 6 }, (_, i) => 'fast-' + i);
  const w = world(root, new Map(plain.map(id => [id, wide] as const)) as TriggerTickDeps['tickStages']);
  try {
    for (const id of plain) w.add(id);
    for (const id of fast) w.add(id, { ...every(1), lane: 'reflex' });
    const starts = new Map([...plain, ...fast].map(id => [id, [] as number[]])), perPass: number[] = [], passes = 12;
    for (let n = 0; n < passes; n++) {
      const before = new Map(w.runs);
      await w.pass(n);
      const now = [...w.runs].filter(([id, pid]) => before.get(id) !== pid).map(([id]) => id);
      for (const id of now) starts.get(id)!.push(n);
      perPass.push(now.length); w.end(() => true);
    }
    assert.ok(Math.max(...perPass) < loops, 'one pass can start them all, so this scene proves nothing: ' + perPass.join(' '));
    const gap = ([id, at]: [string, number[]]) => ({ id, passes: Math.max(...[...at, passes].map((n, i) => n - (i ? at[i - 1]! : -1))) });
    const longest = [...starts].map(gap).sort((a, b) => b.passes - a.passes)[0]!;
    assert.ok(longest.passes <= bound, `${longest.id} had no start for ${longest.passes} passes · starts per pass ${perPass.join(' ')}`);
    const fastest = [...starts].filter(([id]) => fast.includes(id)).map(gap).sort((a, b) => b.passes - a.passes)[0]!;
    assert.ok(fastest.passes <= 2, `${fastest.id} of the fast lane was put off and did not go first in the next pass: ${fastest.passes} passes`);
    assert.deepEqual(w.cards, [], 'nobody waited long enough for a letter');
    return { perPass, longest: longest.passes };
  } finally { w.db.close(); }
}

export const fiftyDue = (root: string) => due(root, 50, 3); // not-policy: 50 rows, two passes of starts and one of slack
/** As that morning: what was put off alone fills the next pass, so the last in the order never came. */
export const ninetyDue = (root: string) => due(root, 96, 5); // not-policy: 96 rows, four passes of starts and one of slack

/** Every seat is taken for more than an hour: one letter names all rows that wait too long, and the next one comes an hour later. */
export async function oneLetter(root: string) {
  const w = world(root, new Map());
  try {
    for (let i = 0; i < SEATS; i++) { w.add('long-' + i, { ...every(1), goalDeadlineMin: 600 }); await w.only('long-' + i); }
    for (const id of ['each-minute', 'each-minute-too']) w.add(id, every(1));
    w.add('each-five', every(5)); w.add('each-hour', { cron: '30 * * * *', timeZone: 'UTC' });
    const at: number[] = [];
    for (let n = 1; n <= 42; n++) { const had = w.cards.length; await w.pass(n); if (w.cards.length > had) at.push(n * 2); }
    assert.equal(w.cards.length, 2, `letters after ${at.join(', ')} min: ${w.cards.join(' | ')}`);
    assert.match(w.cards[0]!, /2 loop\(s\) are due and got no turn: each-minute(-too)? \d+ min, each-minute(-too)? \d+ min\. Reason of the first: .*children/u);
    assert.match(w.cards[1]!, /1 loop\(s\) .*each-five/u);
    assert.ok(at[0]! <= 10 && at[1]! - at[0]! >= 60, 'the first one soon, the second an hour later: ' + at.join(', '));
    w.end(id => id.startsWith('long-'));
    const last = await w.pass(43), ran = ['each-minute', 'each-minute-too', 'each-five'].filter(id => w.runs.has(id));
    assert.equal(ran.length, 3, `free seats go to the rows that waited, here only to ${ran.join(', ')}: ${last.filter(e => e.window).map(e => `${e.graphId} ${e.event} ${e.detail ?? ''}`).join(' | ')}`);
    return { letters: at };
  } finally { w.db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EVERY-DUE-LOOP-GETS-A-TURN', title: 'More loops are due than a pass can start: each one starts within a few passes, and a long wait is told once',
  async run(ctx) {
    try {
      ctx.recorder.event('turns', await fiftyDue(join(ctx.universeRoot, 'fifty')));
      ctx.recorder.event('crowd', await ninetyDue(join(ctx.universeRoot, 'ninety')));
      ctx.recorder.event('letter', await oneLetter(join(ctx.universeRoot, 'letter')));
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
