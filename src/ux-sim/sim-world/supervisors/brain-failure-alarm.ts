import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seatsOf } from '../../../kit/fleet-conductor/brain-alarm.js';
import { loadFleetConductorPolicy, nodeAutopsy, readLedger, type BatchRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const START = Date.parse('2026-12-25T02:00:00Z');

/** One conductor over an afternoon: `end(minute, brain, how)` ends a body, `look(minute)` is a round, `seats` is what the brain may use after it. */
export function afternoon(root: string, base = 20) {
  const dir = mkdtempSync(join(root, 'conductor-')), mails: { to: string; body: string }[] = [], policy = loadFleetConductorPolicy();
  const at = (minute: number): Date => new Date(START + minute * 60_000);
  const deps = (minute: number): ConductorDeps => ({ now: at(minute), dir, runId: 'sim', policy: { ...policy, yield: { ...policy.yield, subagentBrainMax: base } },
    ports: { mail: (_key: string, _from: string, to: string, body: string) => { mails.push({ to, body }); return true; } } as unknown as ConductorPorts });
  let n = 0;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  return {
    mails, policy,
    end(minute: number, brain: string, how: 'brain' | 'handed-over' | 'agent-fail', times = 1) {
      const path = join(dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8')) as { batches: Record<string, unknown> };
      for (let i = 0; i < times; i++) {
        const id = `b${++n}`;
        l.batches[id] = { id, host: 'spot-a', goals: [`g${n}`], at: at(minute - 5).toISOString(), finishedAt: at(minute).toISOString(), state: 'harvested', brain: { payer: brain }, outcomes: [{ goal: `g${n}`, class: how }] } as unknown as BatchRow;
      }
      writeFileSync(path, JSON.stringify(l));
    },
    look(minute: number, brain: string): number { nodeAutopsy(deps(minute)); return seatsOf(readLedger(deps(minute)), brain, base); },
    events: (): Record<string, unknown>[] => { try { return readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>).filter(e => e.kind === 'brain-alarm'); } catch { return []; } },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'brain-failure-alarm', title: 'A brain that stops answering is reported within one round, keeps half its seats, and gets them back when it answers',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    // 12-25 11:00: 40 of 59 Gemini bodies ended because it stopped answering, while codex went on.
    const day = afternoon(ctx.universeRoot), tell = day.policy.brainAlarm!.tell;
    day.end(10, 'agy', 'handed-over', 4); day.end(12, 'agy', 'brain', 8); day.end(12, 'openai-codex', 'handed-over', 9); day.end(12, 'openai-codex', 'brain', 1);
    assert.equal(day.look(15, 'agy'), 10);
    assert.deepEqual(day.mails.map(m => m.to), tell);
    assert.match(day.mails[0]!.body, /agy stopped answering in 8 of 12 bodies .* from 20 to 10/);
    assert.equal(day.look(15, 'openai-codex'), 20);
    assert.equal(day.look(15, 'agy:account-1'), 10);
    // The same endings are not said twice. Still failing half an hour later: half again.
    assert.equal(day.look(20, 'agy'), 10); assert.equal(day.mails.length, tell.length);
    day.end(40, 'agy', 'brain', 5); day.end(40, 'agy', 'handed-over', 5);
    assert.equal(day.look(46, 'agy'), 5);
    // It answers again: twice as many each half hour until all are back, and the last mail says so.
    day.end(70, 'agy', 'handed-over', 10); assert.equal(day.look(77, 'agy'), 10);
    day.end(100, 'agy', 'handed-over', 10); assert.equal(day.look(108, 'agy'), 20);
    assert.match(day.mails.at(-1)!.body, /answers again .* to 20, all of them/);
    assert.deepEqual(day.events().map(e => e.change), ['narrowed', 'narrowed', 'widened', 'over']);
    // Edge 1: goals that fail by themselves are no fault of the brain.
    const work = afternoon(ctx.universeRoot);
    work.end(10, 'agy', 'agent-fail', 20);
    assert.deepEqual([work.look(15, 'agy'), work.mails.length], [20, 0]);
    // Edge 2: a few endings say too little; after an alarm with hardly any work the seats still come back.
    const few = afternoon(ctx.universeRoot);
    few.end(10, 'agy', 'brain', 3); assert.equal(few.look(15, 'agy'), 20);
    few.end(16, 'agy', 'brain', 9); assert.equal(few.look(17, 'agy'), 10);
    assert.equal(few.look(50, 'agy'), 10); assert.equal(few.look(78, 'agy'), 20);
    ctx.recorder.event('brain-failure-alarm', { mails: day.mails.length, events: day.events() });
    return { ok: true };
  },
}];
