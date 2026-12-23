// GUARDIAN-SPOTS-NEED-NO-ASK · test universe: the shipped facts, rights and voice turn of the guardian; a stand-in model that asks OP whenever it is told to.
// S: 12-23 10:21 to 10:53 the guardian asked OP seven times «유료 VM 판단 필요», each with about 2,180 ready cells. C: its facts said the decision
//    was OP's, its rights said it never starts a paid VM, and the number was the whole pile. The spot fleet was growing inside the approved budget all along.
// Q: is it told that the spot fleet decides by itself, with the work that can be taken now, and does it still ask for what needs a person?
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spotFleetLine } from '../../../cli/guardian-cli-voice.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, planGuardian, type GuardianView } from '../../../guardian-agent/body.js';
import { guardianVoiceTurn } from '../../../guardian-agent/voice.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const why = 'spot 11 → want 12 (floor 0 · demand 12: impl 8/75 · pregate 27/27)', at = '2026-12-23T01:40:39.401Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-SPOTS-NEED-NO-ASK-PROOF', title: 'The guardian leaves spot growth to the spot fleet and asks only for a new fixed machine',
  async run(ctx) {
    try {
      const seat = join(ctx.universeRoot, 'seat'), dir = join(seat, 'RES/graph-state/spot-workers'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'decision.json'), JSON.stringify({ ts: at, choice: 'launch', rule: { choice: 'launch', why } }));
      const memory = fileMemory(join(ctx.universeRoot, 'state'), { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      memory.setLevel('live', GUARDIAN_SUPERVISOR, 'scene fixture', new Date(at));
      // every local server is busy and no hand is free, with the pile of 12-23
      const view = (spotFleet?: string): GuardianView => ({ now: new Date(at), ready: { total: 2182, p0: 3 }, probes: [{ host: 'local-a', reachable: true, load1: 20, ncpu: 8 } as unknown as GuardianView['probes'][number]],
        procs: new Map(), registry: new Map(), hands: [], ...(spotFleet ? { spotFleet } : {}) });
      assert.ok(planGuardian(view()).paidEscalation, 'the old condition holds: no local room, no idle hand');
      const asked: string[] = [], told: string[] = [];
      // the stand-in model does what it is told: it asks OP when its facts name a decision for OP, or when the mail asks for a new fixed machine
      const llm = { complete: async (system: string, user: string) => { told.push(system + '\n' + user); const mail = user.slice(user.indexOf('## 받은 말'));
        const ask = /판단 필요\(OP\)/u.test(user) || mail.includes('고정 VM') && system.includes('OP 에 묻는 것은 고정 VM');
        return { model: 'scene', text: JSON.stringify({ reply: '확인', actions: ask ? [{ cmd: 'escalate', to: 'OP', why: '돈' }] : [{ cmd: 'route' }] }) }; } };
      const cmds = { reap: () => '', route: () => 'local-a', proposeHands: () => '', escalate: (to: string) => { asked.push(to); return `→ ${to}`; }, demote: () => '' };
      const soul = readFileSync(resolve(import.meta.dir, '../../../../graphs/loop-agents/guardian/soul.md'), 'utf8');
      const turn = (id: number, body: string, v: GuardianView) => guardianVoiceTurn({ id, from: 'GRAPH-TRIGGER', body, at, channel: 'mail' } as never, v, { memory, llm: llm as never, cmds, soulText: soul, goalText: 'kpi', budgetOk: true });
      // C1 a trigger's mail while everything is busy: no ask, and the facts carry the fleet's own decision instead
      const line = spotFleetLine(seat); await turn(1, '감독자 2건이 늦었다', view(line));
      const first = { asked: [...asked], fleet: told[0]!.includes(why) && told[0]!.includes(at) };
      // C2 a new fixed machine still goes to OP
      await turn(2, '고정 VM 한 대를 새로 사 달라', view(line));
      const second = [...asked];
      // E1 the fleet's decision cannot be read: still no ask, and nothing is made up
      asked.length = 0; writeFileSync(join(dir, 'decision.json'), '{'); const gone = spotFleetLine(seat); await turn(3, '감독자 3건이 늦었다', view(gone));
      const third = { asked: [...asked], line: gone, said: told[2]!.includes('스팟 함대(스스로') };
      // E2 no part of its standing text sends spot growth to OP any more
      const old = /유료 VM 은 켜지 않고 OP 에 묻는다|유료 VM 판단 필요/u.test(told[0]!);
      ctx.recorder.event('no-ask.turns', { first, second, third, old });
      assert.deepEqual([first, second, third, old], [{ asked: [], fleet: true }, ['OP'], { asked: [], line: undefined, said: false }, false]);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
