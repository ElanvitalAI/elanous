import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { clashSolver } from './clash-line-takes-all.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MINE = 'const picked = await everyFaultThatStillHasARow(state, clock);', TABLE = 'use(TABLE);', LIST = 'const names = [red, stale, slow];';

/** Main replaced a list by a table; the branch rewrote the whole list line. The first answer keeps both. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-REMOVED-LINE-FAR-REWRITE', title: 'A line main took out stays out also when the branch rewrote it wholly, and a line added beside it stays',
  async run(ctx) {
    const state = join(ctx.universeRoot, `far-${ctx.seed}`), worlds: GitWorld[] = []; let heard = 0;
    const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) { // not-policy: any free port
      const raw = await req.text(), told = /keeps a rewritten form/u.test(raw); if (told) heard++;
      const text = /Reply with one line: KEPT, or LOST/u.test(raw) ? 'KEPT' : raw.includes('count(picked') ? `${TABLE}\ncount(picked, now);\n` : told ? `${TABLE}\n` : `${MINE}\n${TABLE}\n`;
      return new Response([{ admitted: {} }, { event: { type: 'text', delta: text } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    } });
    const solve = clashSolver(state, relay.port!, worlds);
    try {
      mkdirSync(state, { recursive: true });
      const far = await solve(1, { 'pick.txt': `${LIST}\n` }, { 'pick.txt': `${MINE}\n`, 'own.txt': 'mine\n' }, { 'pick.txt': `${TABLE}\n` });
      assert.ok(heard > 0, 'the brain hears which line main took out');
      assert.doesNotMatch(far.receipt?.mainPatch ?? '', /everyFaultThatStillHasARow/u, JSON.stringify(far.result));

      heard = 0;
      const beside = await solve(2, { 'pick.txt': `${LIST}\n` }, { 'pick.txt': `${LIST}\ncount(picked, now);\n` }, { 'pick.txt': `${TABLE}\n` });
      assert.equal(beside.result?.outcome, 'merged', JSON.stringify(beside.result)); assert.equal(heard, 0);
      assert.match(beside.receipt!.mainPatch, /^\+count\(picked, now\);$/mu);
      ctx.recorder.event('clash-removed-line-far-rewrite', { heard });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { relay.stop(true); for (const w of worlds) w.dispose(); }
  },
}];
