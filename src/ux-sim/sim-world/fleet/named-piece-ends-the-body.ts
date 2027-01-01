// NAMED-PIECE-ENDS-THE-BODY: the real mission worker, its relay road, git and the scene command of a made-up checkout; HQ's answers are synthetic.
// S: a goal asks its body to finish one useful piece and to name each remaining one as `REST: <NAME> — …`. C: 2027-01-01 a body whose scene was green did
// so, and the judge of its rows sent it on for every new name: 4 more rounds and 43 scene runs in 80 minutes, then the cut, and nothing was shipped.
// Q: does the body end there, and does one end that keeps calling its own green row unfinished?
import { join } from 'node:path';
import { relayed } from './body-keeps-going-until-rows-green.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NAMED-PIECE-ENDS-THE-BODY', title: 'A body whose rows are green ends when it names what is left, and goes on only for a row of its goal',
  async run(ctx) {
    const at = (name: string) => join(ctx.universeRoot, name), rest = (name: string) => `REST: ${name} — another kind of line can be chosen`;
    // every further round would name another piece, as on 01-01
    const ends = await relayed(at('ends'), ['STYLES', 'LABELS', 'UNDO', 'KEYS', 'GROUPS'].map((name, i) => [`finished ${i}`, `Made.\n${rest(name)}`] as const));
    // a red scene is work left, whatever the answer names
    const red = await relayed(at('red'), [['half', rest('STYLES')], ['finished', 'Made.']]);
    // a row of the goal, named as unfinished, is asked for again
    const row = await relayed(at('row'), [['finished', 'REST: C1 — one side is missing'], ['finished too', 'Made.']]);
    // and one that is called unfinished for ever, in new words each time, does not go on for ever
    const ever = await relayed(at('ever'), Array.from({ length: 12 }, (_, i) => [`finished ${i}`, `REST: C1 — Error: side ${i} is missing`] as const));
    ctx.recorder.event('named-piece', { ends, red, row, ever });
    const got = { ends: [ends[0], ends[1], String(ends[2]).includes('REST: STYLES')], red: [red[0], red[1]], row: [row[0], row[1]], ever: [Number(ever[0]) <= 5, ever[1], /gave up with work left/u.test(String(ever[3]))] };
    const want = { ends: [1, 'completed', true], red: [2, 'completed'], row: [2, 'completed'], ever: [true, 'failed', true] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure(`got ${JSON.stringify(got)} rounds ever ${ever[0]}`);
  },
}];
