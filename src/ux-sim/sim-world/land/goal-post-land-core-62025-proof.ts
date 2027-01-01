import { selectHarnessSkill } from '../../../harness/skill-select.js';
import type { SkillIndexEntry } from '../../../skills/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-62025-PROOF',
  title: 'Google reply searches use real skill selection',
  async run(ctx) {
    const index: SkillIndexEntry[] = [{ name: 'google-workspace', description: 'Google mail', triggers: ['gmail', 'inbox'], extractedTriggers: [], triggerSource: 'explicit', composes: [], autoTrigger: true, category: 'mail', rootDir: ctx.universeRoot, skillDir: ctx.universeRoot, sideEffects: 'none', cost: 'light' }];
    const calls: string[] = [];
    const invoke = async (objective: string, skill: string) => { calls.push(`${skill}:${objective}`); return { ok: true, output: 'one reply' }; };
    for (const source of ['luna', 'substring'] as const) {
      const pickSkills = async () => source === 'luna' ? ['google-workspace'] : null;
      const read = await selectHarnessSkill('gmail inbox에서 답장 찾아줘', { index, pickSkills, invoke });
      if (read?.source !== source || read.skill !== 'google-workspace' || read.output !== 'one reply') return { ok: false, diff: `${source}: reply search did not reach Google read execution` };
      for (const objective of ['gmail inbox 안 읽은 메일 찾아줘', 'find the unread gmail inbox messages of today', 'gmail inbox 에서 예약 확인 메일 찾아 줘', 'gmail inbox: show my schedule and the shared files']) {
        const normal = await selectHarnessSkill(objective, { index, pickSkills, invoke });
        if (normal?.source !== source || normal.skill !== 'google-workspace' || normal.output !== 'one reply') return { ok: false, diff: `${source}: ordinary read changed: ${objective}` };
      }
      for (const write of ['gmail inbox 첫 메일에 답장해 줘', 'gmail inbox 답장 부탁해', 'gmail inbox 회신을 해줘', 'gmail inbox send a message', 'gmail inbox delete the message', 'gmail inbox 메일 삭제해 줘', 'gmail inbox 초대장 보고 schedule a meeting', 'gmail inbox에서 답장 찾아줘 그리고 메일 보내줘', 'gmail inbox에서 답장 찾아줘 그리고 답장해 줘']) {
        if (await selectHarnessSkill(write, { index, pickSkills, invoke }) !== null) return { ok: false, diff: `${source}: write was not held: ${write}` };
      }
    }
    if (JSON.stringify(calls) !== JSON.stringify([
      'google-workspace:gmail inbox에서 답장 찾아줘',
      'google-workspace:gmail inbox 안 읽은 메일 찾아줘',
      'google-workspace:find the unread gmail inbox messages of today',
      'google-workspace:gmail inbox 에서 예약 확인 메일 찾아 줘',
      'google-workspace:gmail inbox: show my schedule and the shared files',
      'google-workspace:gmail inbox에서 답장 찾아줘',
      'google-workspace:gmail inbox 안 읽은 메일 찾아줘',
      'google-workspace:find the unread gmail inbox messages of today',
      'google-workspace:gmail inbox 에서 예약 확인 메일 찾아 줘',
      'google-workspace:gmail inbox: show my schedule and the shared files',
    ])) return { ok: false, diff: 'unexpected Google invocation' };
    ctx.recorder.event('google.reply-search', { calls: calls.length });
    return { ok: true };
  },
}];
