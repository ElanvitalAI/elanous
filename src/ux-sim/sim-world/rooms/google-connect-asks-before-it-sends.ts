// Partial evidence: automatic planning must not write to Google without a person; reading still starts by itself.
import { selectHarnessSkill } from '../../../harness/skill-select.js';
import type { SkillIndexEntry } from '../../../skills/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOOGLE-CONNECT-ASKS-BEFORE-IT-SENDS',
  title: 'A write to Google waits for a person and reading does not',
  async run(ctx) {
    const index: SkillIndexEntry[] = [{ name: 'google-workspace', description: 'Google mail', triggers: ['gmail', 'send'], extractedTriggers: [], triggerSource: 'explicit', composes: [], autoTrigger: true, category: 'mail', rootDir: ctx.universeRoot, skillDir: ctx.universeRoot, sideEffects: 'none', cost: 'light' }];
    const writes: string[] = [];
    const invoke = async (_objective: string, skill: string) => { writes.push(skill); return { ok: true, output: 'sent' }; };
    for (const objective of ['gmail send a message', 'gmail send an automated message']) {
      const result = await selectHarnessSkill(objective, { index, allowlist: new Set(['google-workspace']), pickSkills: async () => ['google-workspace'], invoke });
      if (result !== null || writes.length !== 0) return { ok: false, diff: 'automatic Google Workspace execution was invoked without card approval' };
    }
    const read = await selectHarnessSkill('find the unread gmail of today', { index, pickSkills: async () => ['google-workspace'], invoke: async () => ({ ok: true, output: '3 unread' }) });
    if (read?.output !== '3 unread') return { ok: false, diff: 'reading Google mail no longer starts by itself' };
    ctx.recorder.event('google.automatic-execution.refused', { writes: writes.length });
    return { ok: true };
  },
}];
