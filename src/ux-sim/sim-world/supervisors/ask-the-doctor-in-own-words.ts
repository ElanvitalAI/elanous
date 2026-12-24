// BLOCKED-IN-OWN-WORDS-ASKS: a subagent that ends with «BLOCKED: <reason>» asks RUN-DOCTOR too. Real: the body's loop, its judge and its count of
// asks. Played: the session, whose words are those of 12-24, the doctor's answer and the fleet's check of the delivery.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import type { RunCapsuleBody } from '../../../worker/residence-hands.js';
import type { SimWorldScenario } from '../types.js';

/** One body that says `words`, one per turn. `gap` is what the fleet still misses in its delivery. */
async function body(dir: string, words: string[], gap: (text: string) => string | null, continues = 3) {
  mkdirSync(dir, { recursive: true });
  const registry = new AgentRegistry(), asked: string[] = [], sent: string[] = [], task = registry.register({ name: 'sim', systemPrompt: '' }, 'goal');
  const say = () => { const text = words.length > 1 ? words.shift()! : words[0]!; task.state = 'done'; return { task, events: (async function* () { yield { type: 'done' as const, text }; })() }; };
  registry.spawn = say as typeof registry.spawn; registry.canResume = () => true;
  registry.resume = ((_id: string, text: string) => { sent.push(text); return say(); }) as typeof registry.resume;
  let run!: RunCapsuleBody;
  createSubagentCapsuleFleetDriver(registry, () => ({ definition: { name: 'sim', systemPrompt: '' }, tools: [], dispatchTool: async () => '' }), undefined, {},
    { askDoctor: async q => { asked.push(q.tail); return 'Read the red lines in this goal.'; } }, ((b: RunCapsuleBody) => { run = b; return {} as never; }) as never);
  const end = await run({ goal: 'goal', goalId: 'LAND-REPAIR-7', cwd: dir, signal: new AbortController().signal, continues, unfinished: gap,
    workdir: { workspace: { level: 'L0', tag: 'sim' }, body: { id: 'sim', artifactsDir: dir } } as never });
  return { asked: asked.length, state: end.state, turns: end.turns, sent };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BLOCKED-IN-OWN-WORDS-ASKS',
  title: 'A subagent that ends «BLOCKED: …» with its work undelivered asks RUN-DOCTOR once and goes on',
  async run({ universeRoot }) {
    const at = (name: string) => join(universeRoot, name), nothing = (text: string) => text.includes('head=') ? null : 'nothing to ship';
    // C1 the words of the night: alone, after a report, and after the result line. Each asks once, gets the step and delivers.
    const ends = ['BLOCKED: 봉인 영수증은 다른 호스트에 있어 접근할 수 없음 · 관련 테스트 195/0', 'DONE_CONDITION C1 not-done no repair was obtained.\n\nBLOCKED: The required fix is outside the permitted files\n\nCHILD_RESULT LAND-REPAIR-7 pr=none',
      'CHILD_RESULT LAND-REPAIR-7 pr=none tests=424/0 BLOCKED: 실패 영수증이 이 호스트에 없음'];
    for (const [i, said] of ends.entries()) {
      const r = await body(at(`says-${i}`), [said, 'CHILD_RESULT LAND-REPAIR-7 head=1'], nothing);
      assert.deepEqual([r.asked, r.state, r.turns, /Read the red lines/.test(r.sent[0] ?? '')], [1, 'done', 2, true], `${said}: ${JSON.stringify(r)}`);
    }
    // E1 it goes on saying it: one question in all, and the turns are counted as before.
    const same = await body(at('same'), [ends[0]!], nothing); assert.deepEqual([same.asked, same.turns], [1, 4]);
    // E2 the work is delivered and one check was out of reach: nothing is asked, and the end stays an end.
    const whole = await body(at('whole'), ['CHILD_RESULT LAND-REPAIR-7 head=1\nBLOCKED: the live reading needs HQ'], nothing); assert.deepEqual([whole.asked, whole.turns, whole.state], [0, 1, 'done']);
    // E3 no turn is left to use an answer: no question is spent.
    const last = await body(at('last'), [ends[0]!], nothing, 0); assert.deepEqual([last.asked, last.turns], [0, 1]);
    // E4 the word in a sentence or in a name is no end.
    const talk = await body(at('talk'), ['The test NETWORK_BLOCKED: passes, and I will go on.', 'CHILD_RESULT LAND-REPAIR-7 head=1'], nothing); assert.deepEqual([talk.asked, talk.turns], [0, 2]);
    return { ok: true };
  },
}];
