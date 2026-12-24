// Missing evidence commands must reach the dispatcher, not only the board and cell owner.
import { join } from 'node:path';
import { runTick } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-RED-CAUSE-JUDGE', title: 'Return missing evidence commands to DSP',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot, 'programmatic');
    try {
    const requests: { to: string; body: string }[] = [];
    const cell = { id: 'MISSING-PROOF-E4', status: 'yellow', owner: 'TC', title: 'Missing evidence', doneCriterion: 'Confirm the result' };
    const memory = fileMemory(join(ctx.universeRoot, 'butler'));
    const tick = (at: Date) => runTick({ now: at, version: '0.4.27', cells: [cell], prFacts: new Map(), holds: [], blocks: [], hands: [] }, {
      memory, merged: new Set(), readCell: () => cell, freshFacts: () => new Map(),
      sign: () => { throw new Error('unexpected sign'); }, expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
      post: (_key: string, to: string, body: string) => { requests.push({ to, body }); return requests.length; },
    } as unknown as Parameters<typeof runTick>[1]);
    await tick(new Date('2026-12-24T00:00:00Z'));
    await tick(new Date('2026-12-24T00:01:00Z'));
    const missing = requests.filter(r => r.body.startsWith('Evidence command missing for MISSING-PROOF-E4.'));
    const recipients = missing.map(r => r.to).sort();
    if (JSON.stringify(recipients) !== '["BRD","DSP","TC"]') return { ok: false, diff: `missing evidence recipients: ${JSON.stringify(recipients)}; expected ["BRD","DSP","TC"]` };
    ctx.recorder.event('missing-evidence-return', { recipients });
    return { ok: true };
    } finally {
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  },
}];
