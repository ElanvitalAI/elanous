// SIM — PREPARE-BY-BRAIN-DOOR: 12-22 13:19 three runs asked for grok and claude; codex (the reviewer's default) wrote all their goal cards.
import { expect, test } from 'bun:test';
import type { BrainChoice } from './door.js';
import { loadBrainDoorPolicy } from './policy.js';
import { prepareLlm, type PrepareDeps } from './prepare-llm.js';

function rig(o: { relay?: string; fail?: string[]; order?: string[] } = {}) {
  const asked: string[] = [], reports: string[] = [], relayed: string[] = [];
  const order = o.order ?? ['gemini-acp', 'claude-acp', 'terra-team'];
  const deps: Partial<PrepareDeps> = {
    relayRef: () => o.relay,
    relay: async (_p, ref) => { relayed.push(ref); if (o.fail?.includes(ref)) throw new Error('relay down'); return 'card'; },
    door: () => ({
      ask: ({ role, tried }: { role: string; tried?: readonly { id: string }[] }) => {
        asked.push(role);
        const id = order.find(x => !tried?.some(t => t.id === x));
        return (id ? { ok: true, id, provider: id.split('-')[0], account: null } : { ok: false, refused: 'all at cap' }) as BrainChoice;
      },
      report: (r: { candidate: { id: string }; result: { ok: boolean } }) => { reports.push(`${r.candidate.id}:${r.result.ok}`); },
    }) as never,
    run: async (_p, c) => { if (o.fail?.includes(c.id)) throw new Error('usage limit'); return { text: `by ${c.id}`, model: c.id }; },
  };
  return { call: prepareLlm(deps), asked, reports, relayed };
}

test('no pin → the door picks, role `prepare` · a failed brain is reported and the next one answers', async () => {
  const r = rig({ fail: ['gemini-acp'] });
  expect(await r.call('x')).toBe('by claude-acp');
  expect(new Set(r.asked)).toEqual(new Set(['prepare']));
  expect(r.reports).toEqual(['gemini-acp:false', 'claude-acp:true']);
});
test('a run pinned to HQ relay prepares on that brain only · its failure is not another vendor', async () => {
  const r = rig({ relay: 'hq:grok' });
  await r.call('x');
  expect([r.relayed, r.asked]).toEqual([['hq:grok'], []]);
  const down = rig({ relay: 'hq:grok', fail: ['hq:grok'] });
  await expect(down.call('x')).rejects.toThrow('relay down');
  expect(down.asked).toEqual([]);
});
test('every brain out → an error that says why, never a default', async () => {
  await expect(rig({ order: [] }).call('x')).rejects.toThrow('no brain for prepare: all at cap');
});
test('the shipped order: codex `default` and GLM are not in it', () => {
  const { policy, errors } = loadBrainDoorPolicy();
  expect(errors).toEqual([]);
  const order = policy!.roles.prepare!.order!;
  expect(order[0]).toBe('gemini-acp');
  expect(order).not.toContain('terra-default');
  expect(order).not.toContain('glm');
});
